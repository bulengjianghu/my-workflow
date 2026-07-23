import { spawn, type IPty } from 'node-pty';

import {
  delay,
  processTree,
  runningProcessIds,
} from './process.js';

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
    terminal.onData((data) => chunks.push(data));
    if ((options.pauseOutputMs ?? 0) > 0) {
      terminal.pause();
      setTimeout(() => terminal.resume(), options.pauseOutputMs);
    }
    if (options.input !== undefined) {
      setTimeout(() => {
        terminal.write(`${options.input}\r`);
        terminal.write('\x04');
      }, 100);
    }

    const timeout = setTimeout(() => {
      timedOut = true;
      terminal.kill('SIGKILL');
    }, options.timeoutMs ?? 30_000);
    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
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
    terminal.onData((data) => chunks.push(data));
    if (options.input !== undefined) {
      setTimeout(() => {
        terminal.write(`${options.input}\r`);
        terminal.write('\x04');
      }, 100);
    }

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
