import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, test } from 'vitest';

import { superviseProcess } from '../../packages/adapters/src/index.js';

const fixture = fileURLToPath(
  new URL('./_fixtures/process-supervisor-child.mjs', import.meta.url),
);
const execute = promisify(execFile);

async function isLiveProcess(pid: number): Promise<boolean> {
  try {
    const { stdout } = await execute('ps', ['-o', 'stat=', '-p', String(pid)]);
    const state = stdout.trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch {
    return false;
  }
}

async function captureUncaughtDuring<T>(
  task: () => Promise<T>,
): Promise<{ result?: T; rejection?: unknown; uncaught: Error[] }> {
  const uncaught: Error[] = [];
  expect(process.hasUncaughtExceptionCaptureCallback()).toBe(false);
  process.setUncaughtExceptionCaptureCallback((error) => {
    uncaught.push(error);
  });
  let result: T | undefined;
  let rejection: unknown;
  try {
    try {
      result = await task();
    } catch (error) {
      rejection = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.setUncaughtExceptionCaptureCallback(null);
  }
  return {
    ...(result === undefined ? {} : { result }),
    ...(rejection === undefined ? {} : { rejection }),
    uncaught,
  };
}

function launch(mode: string, timeoutMs = 5_000) {
  return {
    executable: process.execPath,
    args: [fixture, mode],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? '' },
    stdin: 'stdin-payload',
    transport: 'pipe' as const,
    timeoutMs,
    redactedCommandPreview: [process.execPath, fixture, mode],
  };
}

describe('M1.3 ProcessSupervisor integration', () => {
  test('preserves UTF-8 across chunks and drains bounded stdout/stderr under backpressure', async () => {
    const events: Array<{ type: string; sequence?: number; text?: string }> = [];
    const result = await superviseProcess(launch('stream'), {
      onEvent: async (event: { type: string; sequence?: number; text?: string }) => {
        events.push(event);
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
      limits: { maxEventBytes: 512 * 1024, maxBufferedBytes: 1024 * 1024 },
    });

    expect(result).toMatchObject({
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
    });
    expect(events.filter(({ type }) => type === 'stdout')
      .map(({ text }) => text).join('')).toContain('你:stdin-payload:');
    expect(events.some(({ type, text }) =>
      type === 'stderr' && text?.includes('diagnostic'))).toBe(true);
    const sequences = events.flatMap(({ sequence }) =>
      sequence === undefined ? [] : [sequence]);
    expect(sequences).toEqual([...sequences].sort((left, right) => left - right));
  });

  test('records timeout separately and terminates the complete detached process tree', async () => {
    const result = await superviseProcess(launch('tree', 100), {
      killGraceMs: 100,
    });

    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.survivingProcessIds).toEqual([]);
    expect(result.signal).toMatch(/^SIG(?:TERM|KILL)$/u);
  });

  test('records caller cancellation separately from timeout', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort('user_cancelled'), 50);
    const result = await superviseProcess(launch('wait', 5_000), {
      signal: controller.signal,
      killGraceMs: 100,
    });

    expect(result.cancelled).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.survivingProcessIds).toEqual([]);
  });

  test('enforces unconsumed buffered bytes while a consumer is slow', async () => {
    await expect(superviseProcess(launch('stream'), {
      onEvent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      },
      limits: { maxEventBytes: 512 * 1024, maxBufferedBytes: 1024 },
    })).rejects.toThrow(/buffer|limit|backpressure/i);
  });

  test('does not apply the buffer limit cumulatively after fast consumption', async () => {
    let bytesConsumed = 0;
    const result = await superviseProcess(launch('many-small'), {
      onEvent: ({ text }: { text: string }) => {
        bytesConsumed += Buffer.byteLength(text);
      },
      limits: { maxEventBytes: 1024, maxBufferedBytes: 1024 },
    });

    expect(result.exitCode).toBe(0);
    expect(bytesConsumed).toBeGreaterThan(1024);
  });

  test('returns a controlled spawn failure for a nonexistent executable', async () => {
    const captured = await captureUncaughtDuring(async () =>
      await superviseProcess({
        ...launch('wait'),
        executable: join(process.cwd(), 'does-not-exist-m1'),
      }));
    expect(captured.rejection).toBeUndefined();
    expect(captured.uncaught).toEqual([]);
    expect(captured.result).toMatchObject({
      type: 'spawn_failed',
      errorCode: 'ENOENT',
      timedOut: false,
      cancelled: false,
    });
  });

  test('handles stdin EPIPE as a process fact without an unhandled rejection', async () => {
    const captured = await captureUncaughtDuring(async () =>
      await superviseProcess({
        ...launch('close-stdin'),
        stdin: 'x'.repeat(8 * 1024 * 1024),
      }));
    expect(captured.rejection).toBeUndefined();
    expect(captured.uncaught).toEqual([]);
    expect(captured.result).toMatchObject({
      timedOut: false,
      cancelled: false,
    });
  });

  test('rescans and kills a child created during the termination grace period', async () => {
    const lines: string[] = [];
    let lateChildPid: number | undefined;
    try {
      const result = await superviseProcess(launch('spawn-during-grace', 100), {
        killGraceMs: 200,
        onEvent: ({ text }: { text: string }) => {
          lines.push(text);
        },
      });
      const match = lines.join('').match(/late-child:(\d+)/u);
      expect(match?.[1]).toBeDefined();
      lateChildPid = Number(match?.[1]);
      expect(result.survivingProcessIds).toEqual([]);
      expect(await isLiveProcess(lateChildPid)).toBe(false);
    } finally {
      if (lateChildPid !== undefined) {
        try {
          process.kill(lateChildPid, 'SIGKILL');
        } catch {
          // Expected once the supervisor has terminated the late child.
        }
      }
    }
  });
});
