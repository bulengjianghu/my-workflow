import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { spawn as spawnPty, type IPty } from 'node-pty';

const execute = promisify(execFile);
const CLAUDE_PTY_READY_MARKER = `${String.fromCharCode(27)}[?2026h`;
const CLAUDE_PTY_STDIN_END_MARKER = '~MY_WORKFLOW_STDIN_END~';
const CLAUDE_PTY_STDIN_CHUNK_SIZE = 1024;

interface LaunchSpec {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  readonly stdinTransport?: 'pipe' | 'ignore';
  readonly transport: 'pipe' | 'claude_pty';
  readonly timeoutMs: number;
}

const CLAUDE_PTY_WRAPPER_SOURCE = String.raw`
  import { spawn, spawnSync } from 'node:child_process';
  import { readFileSync, unlinkSync } from 'node:fs';
  import process from 'node:process';
  const executable = process.argv[1];
  const encodedArguments = process.argv[2];
  const stdinFile = process.argv[3];
  if (executable === undefined || encodedArguments === undefined) {
    throw new Error('Claude executable and JSON arguments are required');
  }
  const args = JSON.parse(encodedArguments);
  if (!Array.isArray(args) || !args.every((value) => typeof value === 'string')) {
    throw new Error('Claude arguments must be a JSON string array');
  }
  const noEcho = spawnSync(
    '/bin/stty',
    ['-echo', '-icanon', 'min', '1', 'time', '0'],
    { shell: false, stdio: 'inherit' },
  );
  if (noEcho.status !== 0) throw new Error('Unable to disable PTY echo');
  const child = spawn(executable, args, {
    env: process.env,
    shell: false,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (stdinFile !== undefined) {
    const stdin = readFileSync(stdinFile, 'utf8');
    unlinkSync(stdinFile);
    process.stdin.pause();
    child.stdin.end(stdin);
  }
  const stdinEndMarker = '~MY_WORKFLOW_STDIN_END~';
  let encodedStdin = '';
  let stdinDelivered = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (stdinFile !== undefined) return;
    if (stdinDelivered) return;
    encodedStdin += chunk;
    const markerIndex = encodedStdin.indexOf(stdinEndMarker);
    if (markerIndex < 0) return;
    const frame = encodedStdin.slice(0, markerIndex);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(frame)) {
      child.stdin.destroy(new Error('Claude stdin frame is invalid'));
      child.kill('SIGTERM');
      process.exitCode = 1;
      return;
    }
    const stdin = Buffer.from(frame, 'base64').toString('utf8');
    if (Buffer.from(stdin, 'utf8').toString('base64') !== frame) {
      child.stdin.destroy(new Error('Claude stdin frame is corrupted'));
      child.kill('SIGTERM');
      process.exitCode = 1;
      return;
    }
    stdinDelivered = true;
    process.stdin.pause();
    child.stdin.end(stdin);
  });
  process.stdin.once('end', () => {
    if (stdinFile !== undefined) return;
    if (stdinDelivered) return;
    child.stdin.destroy(new Error('Claude stdin frame ended before its marker'));
    child.kill('SIGTERM');
    process.exitCode = 1;
  });
  if (stdinFile !== undefined) process.stdin.pause();
  process.stdout.write('\u001b[?2026h');
  const forwardedSignals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const forwarders = new Map();
  let receivedSignal = null;
  for (const signal of forwardedSignals) {
    const forward = () => {
      receivedSignal = signal;
      child.kill(signal);
    };
    forwarders.set(signal, forward);
    process.on(signal, forward);
  }
  child.once('error', (error) => {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  });
  child.once('exit', (exitCode, signal) => {
    for (const [forwardedSignal, forward] of forwarders) {
      process.removeListener(forwardedSignal, forward);
    }
    spawnSync('/bin/stty', ['echo', 'icanon'], { shell: false, stdio: 'inherit' });
    const terminationSignal = signal ?? receivedSignal;
    if (terminationSignal !== null) {
      process.kill(process.pid, terminationSignal);
      return;
    }
    process.exit(exitCode ?? 1);
  });
`;

function writeClaudePtyStdin(terminal: IPty, stdin: string): void {
  const frame = Buffer.from(stdin, 'utf8').toString('base64')
    + CLAUDE_PTY_STDIN_END_MARKER;
  for (
    let offset = 0;
    offset < frame.length;
    offset += CLAUDE_PTY_STDIN_CHUNK_SIZE
  ) {
    terminal.write(frame.slice(offset, offset + CLAUDE_PTY_STDIN_CHUNK_SIZE));
  }
}

async function descendants(rootPid: number): Promise<number[]> {
  const { stdout } = await execute('ps', ['-Ao', 'pid=,ppid=']);
  const children = new Map<number, number[]>();
  for (const line of stdout.split(/\r?\n/u)) {
    const match = line.trim().match(/^(\d+)\s+(\d+)$/u);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const pid = Number(match[1]);
    const parent = Number(match[2]);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const result = [rootPid];
  for (let index = 0; index < result.length; index += 1) {
    result.push(...(children.get(result[index]!) ?? []));
  }
  return result;
}

async function living(processIds: readonly number[]): Promise<number[]> {
  if (processIds.length === 0) return [];
  try {
    const { stdout } = await execute('ps', [
      '-o',
      'pid=,stat=',
      '-p',
      processIds.join(','),
    ]);
    return stdout.split(/\r?\n/u)
      .map((line) => line.trim().match(/^(\d+)\s+(\S+)/u))
      .filter((match): match is RegExpMatchArray =>
        match !== null && !match[2]!.startsWith('Z'))
      .map((match) => Number(match[1]));
  } catch {
    return [];
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function terminateDetachedProcessTree(input: {
  readonly processGroupId: number;
  readonly killGraceMs?: number;
}): Promise<{
  readonly signals: readonly string[];
  readonly survivingProcessIds: readonly number[];
}> {
  let observedProcessIds = await descendants(input.processGroupId);
  const signals: string[] = [];
  try {
    process.kill(-input.processGroupId, 'SIGTERM');
    signals.push('SIGTERM');
  } catch {
    return {
      signals,
      survivingProcessIds: await living(observedProcessIds),
    };
  }
  await delay(input.killGraceMs ?? 1_000);
  try {
    observedProcessIds = [
      ...new Set([
        ...observedProcessIds,
        ...await descendants(input.processGroupId),
      ]),
    ];
  } catch {
    // The root may have exited before its final descendants were inspected.
  }
  try {
    process.kill(-input.processGroupId, 'SIGKILL');
    signals.push('SIGKILL');
  } catch {
    // The process group may already be gone.
  }
  for (const pid of await living(observedProcessIds)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It may exit between inspection and escalation.
    }
  }
  await delay(50);
  return {
    signals,
    survivingProcessIds: await living(observedProcessIds),
  };
}

function ptySignalName(signal: number | undefined): NodeJS.Signals | null {
  switch (signal) {
    case 1: return 'SIGHUP';
    case 2: return 'SIGINT';
    case 9: return 'SIGKILL';
    case 15: return 'SIGTERM';
    default: return null;
  }
}

async function superviseClaudePty(
  spec: LaunchSpec,
  options: {
    readonly signal?: AbortSignal;
    readonly killGraceMs?: number;
    readonly onSpawn?: (fact: {
      readonly processId: string;
      readonly processGroupId: number;
    }) => Promise<void> | void;
    readonly onEvent?: (event: {
      readonly type: 'stdout' | 'stderr';
      readonly sequence: number;
      readonly text: string;
    }) => Promise<void> | void;
    readonly limits?: {
      readonly maxEventBytes: number;
      readonly maxBufferedBytes: number;
    };
  },
): Promise<{
  readonly type?: 'spawn_failed';
  readonly errorCode?: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly observedProcessIds: readonly number[];
  readonly survivingProcessIds: readonly number[];
}> {
  let terminal: IPty;
  let nodeHostFromFrozenPath = false;
  let nodeHost: string | undefined;
  try {
    nodeHost = process.env.MY_WORKFLOW_NODE_EXECUTABLE;
    if (nodeHost === undefined) {
      for (const directory of (spec.env.PATH ?? '').split(delimiter)) {
        if (directory.length === 0) continue;
        const candidate = join(
          directory,
          process.platform === 'win32' ? 'node.exe' : 'node',
        );
        try {
          await access(candidate, constants.X_OK);
          nodeHost = candidate;
          nodeHostFromFrozenPath = true;
          break;
        } catch {
          // Continue through the frozen PATH until an executable Node host is found.
        }
      }
    }
    nodeHost ??= process.execPath;
    await access(nodeHost, constants.X_OK);
    await access(spec.cwd, constants.X_OK);
    terminal = spawnPty(nodeHost, [
      '--input-type=module',
      '--eval',
      CLAUDE_PTY_WRAPPER_SOURCE,
      spec.executable,
      JSON.stringify(spec.args),
    ], {
      cols: 120,
      rows: 40,
    cwd: spec.cwd,
    encoding: 'utf8',
    env: {
      ...spec.env,
    },
    name: 'xterm-256color',
    });
  } catch (error) {
    let spawnFailure: unknown = error;
    if (process.platform === 'darwin' && nodeHost !== undefined) {
      let ready = false;
      let pending = '';
      const handoffDirectory = await mkdtemp(join(tmpdir(), 'my-workflow-claude-stdin-'));
      const handoffPath = join(handoffDirectory, 'prompt');
      try {
        await writeFile(handoffPath, spec.stdin, { encoding: 'utf8', mode: 0o600 });
        return await superviseProcess({
          executable: '/usr/bin/script',
          args: [
            '-q',
            '/dev/null',
            nodeHost,
            '--input-type=module',
            '--eval',
            CLAUDE_PTY_WRAPPER_SOURCE,
            spec.executable,
            JSON.stringify(spec.args),
            handoffPath,
          ],
          cwd: spec.cwd,
          env: spec.env,
          stdin: '',
          stdinTransport: 'ignore',
          transport: 'pipe',
          timeoutMs: spec.timeoutMs,
        }, {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.killGraceMs === undefined
            ? {}
            : { killGraceMs: options.killGraceMs }),
          ...(options.onSpawn === undefined ? {} : { onSpawn: options.onSpawn }),
          ...(options.limits === undefined ? {} : { limits: options.limits }),
          onEvent: async (event) => {
            if (event.type === 'stderr') {
              await options.onEvent?.(event);
              return;
            }
            let text = event.text;
            if (!ready) {
              pending += text;
              const marker = pending.indexOf(CLAUDE_PTY_READY_MARKER);
              if (marker < 0) return;
              text = pending.slice(marker + CLAUDE_PTY_READY_MARKER.length);
              pending = '';
              ready = true;
            }
            if (text.length > 0) await options.onEvent?.({ ...event, text });
          },
        });
      } catch (fallbackError) {
        spawnFailure = fallbackError;
      } finally {
        await rm(handoffDirectory, { recursive: true, force: true });
      }
    }
    const code = spawnFailure instanceof Error && 'code' in spawnFailure
      ? String(spawnFailure.code)
      : spawnFailure instanceof Error
        ? `${spawnFailure.message}; nodeHostFromFrozenPath=${String(nodeHostFromFrozenPath)}`
        : 'UNKNOWN';
    return {
      type: 'spawn_failed',
      errorCode: code,
      exitCode: null,
      signal: null,
      timedOut: false,
      cancelled: false,
      observedProcessIds: [],
      survivingProcessIds: [],
    };
  }

  let sequence = 0;
  let timedOut = false;
  let cancelled = false;
  let bufferedBytes = 0;
  let observedProcessIds: number[] = [];
  let streamError: unknown;
  let termination: Promise<void> | undefined;
  let eventChain = Promise.resolve();
  let transportReady = false;
  let beforeReady = '';
  const terminate = async (): Promise<void> => {
    if (termination !== undefined) return termination;
    termination = (async () => {
      observedProcessIds = await descendants(terminal.pid);
      try {
        process.kill(-terminal.pid, 'SIGTERM');
      } catch {
        terminal.kill('SIGTERM');
      }
      await delay(options.killGraceMs ?? 1_000);
      try {
        observedProcessIds = [
          ...new Set([...observedProcessIds, ...await descendants(terminal.pid)]),
        ];
      } catch {
        // The PTY process may already have exited.
      }
      try {
        process.kill(-terminal.pid, 'SIGKILL');
      } catch {
        // The process group may already be gone.
      }
      for (const pid of await living(observedProcessIds)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // It may exit between inspection and escalation.
        }
      }
    })();
    return termination;
  };
  try {
    await options.onSpawn?.({
      processId: `process:${terminal.pid}`,
      processGroupId: terminal.pid,
    });
  } catch (error) {
    await terminate();
    throw error;
  }
  terminal.onData((chunk) => {
    if (streamError !== undefined) return;
    let text = chunk;
    if (!transportReady) {
      beforeReady += chunk;
      const markerIndex = beforeReady.indexOf(CLAUDE_PTY_READY_MARKER);
      if (markerIndex < 0) return;
      text = beforeReady.slice(0, markerIndex)
        + beforeReady.slice(markerIndex + CLAUDE_PTY_READY_MARKER.length);
      beforeReady = '';
      transportReady = true;
      writeClaudePtyStdin(terminal, spec.stdin);
    }
    if (text.length === 0) return;
    const bytes = Buffer.byteLength(text);
    if (
      options.limits !== undefined
      && (
        bytes > options.limits.maxEventBytes
        || bufferedBytes + bytes > options.limits.maxBufferedBytes
      )
    ) {
      streamError = new Error('process buffered byte limit exceeded');
      void terminate();
      return;
    }
    bufferedBytes += bytes;
    sequence += 1;
    const event = { type: 'stdout' as const, sequence, text };
    eventChain = eventChain
      .then(async () => await options.onEvent?.(event))
      .catch((error: unknown) => {
        streamError ??= error;
        void terminate();
      })
      .finally(() => {
        bufferedBytes -= bytes;
      });
  });

  const exit = new Promise<{ exitCode: number; signal?: number }>((resolve) => {
    terminal.onExit(({ exitCode, signal }) => resolve({
      exitCode,
      ...(signal === undefined ? {} : { signal }),
    }));
  });
  const timeout = setTimeout(() => {
    timedOut = true;
    void terminate();
  }, spec.timeoutMs);
  const abort = () => {
    cancelled = true;
    void terminate();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted === true) abort();

  const close = await exit;
  clearTimeout(timeout);
  options.signal?.removeEventListener('abort', abort);
  await termination;
  await eventChain;
  if (streamError !== undefined) throw streamError;
  await delay(50);
  return {
    exitCode: close.exitCode,
    signal: ptySignalName(close.signal),
    timedOut,
    cancelled,
    observedProcessIds,
    survivingProcessIds: await living(observedProcessIds),
  };
}

export async function superviseProcess(
  spec: LaunchSpec,
  options: {
    readonly signal?: AbortSignal;
    readonly killGraceMs?: number;
    readonly onSpawn?: (fact: {
      readonly processId: string;
      readonly processGroupId: number;
    }) => Promise<void> | void;
    readonly onEvent?: (event: {
      readonly type: 'stdout' | 'stderr';
      readonly sequence: number;
      readonly text: string;
    }) => Promise<void> | void;
    readonly limits?: {
      readonly maxEventBytes: number;
      readonly maxBufferedBytes: number;
    };
  } = {},
): Promise<{
  readonly type?: 'spawn_failed';
  readonly errorCode?: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly observedProcessIds: readonly number[];
  readonly survivingProcessIds: readonly number[];
}> {
  if (spec.transport === 'claude_pty') {
    return await superviseClaudePty(spec, options);
  }
  const child = spawn(spec.executable, [...spec.args], {
    cwd: spec.cwd,
    detached: true,
    env: { ...spec.env },
    shell: false,
    stdio: [
      spec.stdinTransport === 'ignore' ? 'ignore' : 'pipe',
      'pipe',
      'pipe',
    ],
  });
  child.stdin?.on('error', () => {
    // Closing stdin early is a process fact, not an unhandled supervisor error.
  });
  const closePromise = new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
  });
  const spawnError = await new Promise<NodeJS.ErrnoException | undefined>((resolve) => {
    child.once('spawn', () => resolve(undefined));
    child.once('error', (error) => resolve(error));
  });
  if (spawnError !== undefined || child.pid === undefined) {
    await closePromise;
    return {
      type: 'spawn_failed',
      errorCode: spawnError?.code ?? 'UNKNOWN',
      exitCode: null,
      signal: null,
      timedOut: false,
      cancelled: false,
      observedProcessIds: [],
      survivingProcessIds: [],
    };
  }
  const rootPid = child.pid;
  let sequence = 0;
  let timedOut = false;
  let cancelled = false;
  let observedProcessIds: number[] = [];
  let bufferedBytes = 0;
  let termination: Promise<void> | undefined;
  const emitStream = async (
    stream: NodeJS.ReadableStream,
    type: 'stdout' | 'stderr',
  ): Promise<void> => {
    const decoder = new StringDecoder('utf8');
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (
        options.limits !== undefined
        && buffer.byteLength > options.limits.maxEventBytes
      ) {
        throw new Error(`${type} event exceeds byte limit`);
      }
      bufferedBytes += buffer.byteLength;
      if (
        options.limits !== undefined
        && bufferedBytes > options.limits.maxBufferedBytes
      ) {
        void terminate();
        throw new Error('process buffered byte limit exceeded');
      }
      const text = decoder.write(buffer);
      if (text.length > 0) {
        sequence += 1;
        try {
          await options.onEvent?.({ type, sequence, text });
        } finally {
          bufferedBytes -= buffer.byteLength;
        }
      } else {
        bufferedBytes -= buffer.byteLength;
      }
    }
    const remainder = decoder.end();
    if (remainder.length > 0) {
      sequence += 1;
      await options.onEvent?.({ type, sequence, text: remainder });
    }
  };
  const terminate = async (): Promise<void> => {
    if (termination !== undefined) return termination;
    termination = (async () => {
      observedProcessIds = await descendants(rootPid);
      try {
        process.kill(-rootPid, 'SIGTERM');
      } catch {
        return;
      }
      await delay(options.killGraceMs ?? 1_000);
      try {
        observedProcessIds = [
          ...new Set([...observedProcessIds, ...await descendants(rootPid)]),
        ];
      } catch {
        // The root may already have exited.
      }
      try {
        process.kill(-rootPid, 'SIGKILL');
      } catch {
        // The process group may already be gone.
      }
      for (const pid of await living(observedProcessIds)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // It may exit between inspection and escalation.
        }
      }
    })();
    return termination;
  };
  try {
    await options.onSpawn?.({
      processId: `process:${rootPid}`,
      processGroupId: rootPid,
    });
  } catch (error) {
    await terminate();
    await closePromise;
    throw error;
  }

  const timeout = setTimeout(() => {
    timedOut = true;
    void terminate();
  }, spec.timeoutMs);
  const abort = () => {
    cancelled = true;
    void terminate();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted === true) abort();
  child.stdin?.end(spec.stdin);
  let streamError: unknown;
  const streamTask = Promise.all([
    emitStream(child.stdout!, 'stdout'),
    emitStream(child.stderr!, 'stderr'),
  ]).catch((error: unknown) => {
    streamError ??= error;
    void terminate();
  });
  const close = await closePromise;
  clearTimeout(timeout);
  options.signal?.removeEventListener('abort', abort);
  await termination;
  await streamTask;
  if (streamError !== undefined) throw streamError;
  await delay(50);
  const survivors = await living(observedProcessIds);
  return {
    ...close,
    timedOut,
    cancelled,
    observedProcessIds,
    survivingProcessIds: survivors,
  };
}
