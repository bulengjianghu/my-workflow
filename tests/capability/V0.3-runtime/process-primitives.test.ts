import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';

import { describe, expect, test } from 'vitest';

import {
  minimalEnvironment,
  runProcess,
  runTerminatedProcess,
} from '../_helpers/process.js';

const runtimeChild = fileURLToPath(new URL('./_fixtures/runtime-child.mjs', import.meta.url));
const processGroupWrapper = fileURLToPath(
  new URL('../V0.1-cli/_fixtures/process-group-wrapper.mjs', import.meta.url),
);

function decodeAcrossEveryBoundary(value: Buffer): string {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let decoded = '';
  for (const byte of value) decoded += decoder.decode(Uint8Array.of(byte), { stream: true });
  return decoded + decoder.decode();
}

describe('V0.3 spawn primitives', () => {
  test('preserves stdin, delayed stdout/stderr backpressure, and UTF-8 boundaries', async () => {
    const result = await runProcess(process.execPath, [runtimeChild, 'io'], {
      env: minimalEnvironment(),
      input: '输入',
      pauseStdoutMs: 500,
      pauseStderrMs: 500,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.length).toBeGreaterThan(300_000);
    expect(result.stderr.length).toBeGreaterThan(100_000);
    expect(result.stdoutChunkSizes.length).toBeGreaterThan(1);
    expect(result.stderrChunkSizes.length).toBeGreaterThan(1);
    expect(decodeAcrossEveryBoundary(result.stdout)).toMatch(/^输入:界+$/u);
    expect(decodeAcrossEveryBoundary(result.stderr)).toMatch(/^diagnostic:错+$/u);
  });

  test.each(['cancel', 'timeout'] as const)(
    'distinguishes %s and terminates the complete detached process group',
    async (termination) => {
      const result = await runTerminatedProcess(
        process.execPath,
        [
          processGroupWrapper,
          process.execPath,
          JSON.stringify(['-e', 'setInterval(() => {}, 1000)']),
        ],
        {
          env: minimalEnvironment(),
          terminateAfterMs: 250,
          termination,
        },
      );
      expect(result.observedProcessIds.length).toBeGreaterThanOrEqual(3);
      expect(result.survivingProcessIds).toEqual([]);
      expect(result.cancellationRequested).toBe(termination === 'cancel');
      expect(result.timedOut).toBe(termination === 'timeout');
    },
  );
});
