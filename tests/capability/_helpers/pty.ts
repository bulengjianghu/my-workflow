import { spawn, type IPty } from 'node-pty';

import {
  delay,
  processTree,
  runningProcessIds,
} from './process.js';

const PTY_READY_MARKER = `${String.fromCharCode(27)}[?2026h`;
const INPUT_FALLBACK_MS = 500;

export interface PtyResult {
  readonly chunks: readonly string[];
  readonly exitCode: number;
  readonly output: string;
  readonly signal?: number;
  readonly timedOut: boolean;
}

export function normalizedPtyOutput(value: string): string {
  const controlSequence = new RegExp(
    `${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`,
    'gu',
  );
  return value.replaceAll('\r', '').replace(controlSequence, '');
}

export function parsePtyJsonLines(value: string): Record<string, unknown>[] {
  return normalizedPtyOutput(value)
    .split(/\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

export function extractPtyJsonLines(value: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of normalizedPtyOutput(value).split(/\n/u)) {
    if (!line.trim().startsWith('{')) continue;
    try {
      records.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // A PTY is a merged terminal stream. Non-protocol diagnostics remain observable as text.
    }
  }
  return records;
}

interface PtyOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly pauseOutputMs?: number;
  readonly timeoutMs?: number;
}

interface TerminatedPtyOptions extends PtyOptions {
  readonly terminateAfterMs: number;
  readonly termination: 'cancel' | 'timeout';
}

export interface TerminatedPtyResult extends PtyResult {
  readonly cancellationRequested: boolean;
  readonly observedProcessIds: readonly number[];
  readonly survivingProcessIds: readonly number[];
}

function definedEnvironment(environment: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

function retainedMarkerPrefixLength(value: string): number {
  const maximum = Math.min(value.length, PTY_READY_MARKER.length - 1);
  for (let length = maximum; length > 0; length -= 1) {
    if (PTY_READY_MARKER.startsWith(value.slice(-length))) return length;
  }
  return 0;
}

function createPtyInputHandshake(
  terminal: IPty,
  input: string | undefined,
  chunks: string[],
): {
  readonly consume: (data: string) => void;
  readonly finish: () => void;
} {
  if (input === undefined) {
    return {
      consume(data) {
        chunks.push(data.replaceAll(PTY_READY_MARKER, ''));
      },
      finish() {},
    };
  }

  let buffered = '';
  let inputSent = false;
  const sendInput = () => {
    if (inputSent) return;
    inputSent = true;
    terminal.write(`${input}\r`);
    terminal.write('\x04');
  };
  const fallback = setTimeout(() => {
    if (buffered.length > 0) chunks.push(buffered);
    buffered = '';
    sendInput();
  }, INPUT_FALLBACK_MS);

  return {
    consume(data) {
      if (inputSent) {
        chunks.push(data.replaceAll(PTY_READY_MARKER, ''));
        return;
      }
      const combined = buffered + data;
      const markerIndex = combined.indexOf(PTY_READY_MARKER);
      if (markerIndex >= 0) {
        clearTimeout(fallback);
        const visible = combined.slice(0, markerIndex)
          + combined.slice(markerIndex + PTY_READY_MARKER.length);
        if (visible.length > 0) chunks.push(visible);
        buffered = '';
        sendInput();
        return;
      }
      const retained = retainedMarkerPrefixLength(combined);
      const visible = retained === 0 ? combined : combined.slice(0, -retained);
      if (visible.length > 0) chunks.push(visible);
      buffered = retained === 0 ? '' : combined.slice(-retained);
    },
    finish() {
      clearTimeout(fallback);
      if (buffered.length > 0) chunks.push(buffered);
      buffered = '';
    },
  };
}

export async function runPty(
  executable: string,
  args: readonly string[],
  options: PtyOptions,
): Promise<PtyResult> {
  return await new Promise((resolve, reject) => {
    let terminal: IPty;
    try {
      terminal = spawn(executable, [...args], {
        cols: 120,
        cwd: options.cwd,
        encoding: 'utf8',
        env: definedEnvironment(options.env),
        name: 'xterm-256color',
        rows: 40,
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const chunks: string[] = [];
    let timedOut = false;
    const inputHandshake = createPtyInputHandshake(
      terminal,
      options.input,
      chunks,
    );
    terminal.onData(inputHandshake.consume);
    if ((options.pauseOutputMs ?? 0) > 0) {
      terminal.pause();
      setTimeout(() => terminal.resume(), options.pauseOutputMs);
    }
    const timeout = setTimeout(() => {
      timedOut = true;
      terminal.kill('SIGKILL');
    }, options.timeoutMs ?? 30_000);
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
      inputHandshake.finish();
      const output = chunks.join('');
      resolve({
        chunks,
        exitCode,
        output,
        ...(signal === undefined ? {} : { signal }),
        timedOut,
      });
    });
  });
}

export async function runTerminatedPty(
  executable: string,
  args: readonly string[],
  options: TerminatedPtyOptions,
): Promise<TerminatedPtyResult> {
  return await new Promise((resolve, reject) => {
    let terminal: IPty;
    try {
      terminal = spawn(executable, [...args], {
        cols: 120,
        cwd: options.cwd,
        encoding: 'utf8',
        env: definedEnvironment(options.env),
        name: 'xterm-256color',
        rows: 40,
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const chunks: string[] = [];
    let observedProcessIds: number[] = [];
    let terminationTask: Promise<void> | null = null;
    const inputHandshake = createPtyInputHandshake(
      terminal,
      options.input,
      chunks,
    );
    terminal.onData(inputHandshake.consume);

    const terminate = async (): Promise<void> => {
      observedProcessIds = await processTree(terminal.pid);
      try {
        process.kill(-terminal.pid, 'SIGTERM');
      } catch {
        terminal.kill('SIGTERM');
      }
      await delay(1_000);
      const survivors = await runningProcessIds(observedProcessIds);
      for (const pid of survivors) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // The process may exit between inspection and escalation.
        }
      }
    };
    const terminationTimer = setTimeout(() => {
      terminationTask = terminate();
      void terminationTask.catch(reject);
    }, options.terminateAfterMs);
    const hardTimer = setTimeout(() => {
      terminal.kill('SIGKILL');
    }, options.timeoutMs ?? 30_000);

    terminal.onExit(async ({ exitCode, signal }) => {
      clearTimeout(terminationTimer);
      clearTimeout(hardTimer);
      inputHandshake.finish();
      await terminationTask;
      await delay(500);
      resolve({
        cancellationRequested: options.termination === 'cancel',
        chunks,
        exitCode,
        output: chunks.join(''),
        observedProcessIds,
        ...(signal === undefined ? {} : { signal }),
        survivingProcessIds: await runningProcessIds(observedProcessIds),
        timedOut: options.termination === 'timeout',
      });
    });
  });
}
