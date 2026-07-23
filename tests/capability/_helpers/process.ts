import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { spawn } from 'node:child_process';

export interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: Buffer;
  readonly stderrChunkSizes: readonly number[];
  readonly stderr: Buffer;
  readonly stdoutChunkSizes: readonly number[];
  readonly timedOut: boolean;
}

interface RunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly pauseStderrMs?: number;
  readonly pauseStdoutMs?: number;
  readonly timeoutMs?: number;
}

interface TerminationOptions extends RunOptions {
  readonly terminateAfterMs: number;
  readonly termination: 'cancel' | 'timeout';
}

export interface TerminatedProcessResult extends ProcessResult {
  readonly cancellationRequested: boolean;
  readonly observedProcessIds: readonly number[];
  readonly survivingProcessIds: readonly number[];
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function minimalEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const allowedNames = [
    'HOME',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'LANG',
    'LC_ALL',
    'NO_PROXY',
    'NO_COLOR',
    'PATH',
    'SHELL',
    'SSH_AUTH_SOCK',
    'TMPDIR',
    'USER',
    'XDG_CONFIG_HOME',
    'ALL_PROXY',
    'all_proxy',
    'http_proxy',
    'https_proxy',
    'no_proxy',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of allowedNames) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

export async function runProcess(
  executable: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<ProcessResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env ?? minimalEnvironment(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stdoutChunkSizes: number[] = [];
    const stderr: Buffer[] = [];
    const stderrChunkSizes: number[] = [];
    let timedOut = false;
    let closeFact: { exitCode: number | null; signal: NodeJS.Signals | null } | null = null;
    let stdoutEnded = false;
    let stderrEnded = false;
    const finishIfComplete = (): void => {
      if (closeFact === null || !stdoutEnded || !stderrEnded) return;
      resolve({
        exitCode: closeFact.exitCode,
        signal: closeFact.signal,
        stderrChunkSizes,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        stdoutChunkSizes,
        timedOut,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      stdoutChunkSizes.push(chunk.length);
    });
    child.stdout.once('end', () => {
      stdoutEnded = true;
      finishIfComplete();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      stderrChunkSizes.push(chunk.length);
    });
    child.stderr.once('end', () => {
      stderrEnded = true;
      finishIfComplete();
    });
    if ((options.pauseStdoutMs ?? 0) > 0) {
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), options.pauseStdoutMs);
    }
    if ((options.pauseStderrMs ?? 0) > 0) {
      child.stderr.pause();
      setTimeout(() => child.stderr.resume(), options.pauseStderrMs);
    }
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (exitCode, signal) => {
      clearTimeout(timer);
      closeFact = { exitCode, signal };
      finishIfComplete();
    });
    child.stdin.end(options.input);
  });
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function processTree(rootPid: number): Promise<number[]> {
  const result = await runProcess('ps', ['-Ao', 'pid=,ppid=']);
  if (result.exitCode !== 0) throw new Error('Unable to inspect the process table');
  const childrenByParent = new Map<number, number[]>();
  for (const line of result.stdout.toString('utf8').split(/\r?\n/u)) {
    const [pidText, parentText] = line.trim().split(/\s+/u);
    if (pidText === undefined || parentText === undefined) continue;
    const pid = Number(pidText);
    const parent = Number(parentText);
    if (!Number.isInteger(pid) || !Number.isInteger(parent)) continue;
    const children = childrenByParent.get(parent) ?? [];
    children.push(pid);
    childrenByParent.set(parent, children);
  }
  const processIds = [rootPid];
  for (let index = 0; index < processIds.length; index += 1) {
    const pid = processIds[index];
    if (pid === undefined) continue;
    processIds.push(...(childrenByParent.get(pid) ?? []));
  }
  return processIds;
}

export async function runningProcessIds(processIds: readonly number[]): Promise<number[]> {
  if (processIds.length === 0) return [];
  const result = await runProcess('ps', [
    '-o',
    'pid=,stat=',
    '-p',
    processIds.join(','),
  ]);
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error('Unable to inspect terminated processes');
  }
  return result.stdout
    .toString('utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim().match(/^(\d+)\s+(\S+)/u))
    .filter((match): match is RegExpMatchArray => match !== null && !match[2]?.startsWith('Z'))
    .map((match) => Number(match[1]));
}

export async function runTerminatedProcess(
  executable: string,
  args: readonly string[],
  options: TerminationOptions,
): Promise<TerminatedProcessResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      detached: true,
      env: options.env ?? minimalEnvironment(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let observedProcessIds: number[] = [];
    let cancellationRequested = false;
    let terminationTask: Promise<void> | null = null;

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.once('error', reject);
    child.stdin.end(options.input);

    const terminate = async (): Promise<void> => {
      if (child.pid === undefined || child.exitCode !== null) return;
      observedProcessIds = await processTree(child.pid);
      cancellationRequested = options.termination === 'cancel';
      process.kill(-child.pid, 'SIGTERM');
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
    const timer = setTimeout(() => {
      terminationTask = terminate();
      void terminationTask.catch(reject);
    }, options.terminateAfterMs);

    child.once('close', async (exitCode, signal) => {
      clearTimeout(timer);
      await terminationTask;
      await delay(500);
      resolve({
        cancellationRequested,
        exitCode,
        observedProcessIds,
        signal,
        stderrChunkSizes: stderr.map((chunk) => chunk.length),
        stderr: Buffer.concat(stderr),
        stdout: Buffer.concat(stdout),
        stdoutChunkSizes: stdout.map((chunk) => chunk.length),
        survivingProcessIds: await runningProcessIds(observedProcessIds),
        timedOut: options.termination === 'timeout',
      });
    });
  });
}

export async function commandPath(command: string): Promise<string> {
  const pathEntries = (process.env.PATH ?? '').split(delimiter);
  for (const entry of pathEntries) {
    if (entry.length === 0) continue;
    const candidate = join(entry, command);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue searching PATH entries.
    }
  }
  throw new Error(`Required executable is unavailable: ${command}`);
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export async function writeArtifact(
  relativePath: string,
  artifact: Readonly<Record<string, unknown>>,
): Promise<void> {
  const target = join(process.cwd(), 'coverage', 'capability-artifacts', relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(artifact, null, 2)}\n`, { mode: 0o600 });
}

export function parseJsonLines(buffer: Buffer): unknown[] {
  return buffer
    .toString('utf8')
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);
}
