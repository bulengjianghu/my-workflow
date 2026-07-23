import { TextDecoder } from 'node:util';

import { describe, expect, test } from 'vitest';

import { minimalEnvironment, runProcess } from '../_helpers/process.js';

function decodeOneByteAtATime(value: Buffer): string {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let decoded = '';
  for (const byte of value) decoded += decoder.decode(Uint8Array.of(byte), { stream: true });
  return decoded + decoder.decode();
}

function containsNonAscii(value: string): boolean {
  return [...value].some((character) => (character.codePointAt(0) ?? 0) > 127);
}

describe('V0.1 CLI streaming', () => {
  test('Codex drains a large delayed stdout stream without corrupting UTF-8', async () => {
    const result = await runProcess('codex', ['completion', 'zsh'], {
      env: minimalEnvironment(),
      pauseStdoutMs: 750,
      timeoutMs: 30_000,
    });
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(200_000);
    expect(result.stdoutChunkSizes.length).toBeGreaterThan(1);
    const decoded = decodeOneByteAtATime(result.stdout);
    expect(decoded).toContain('compdef');
    expect(containsNonAscii(decoded)).toBe(true);
  });

  test('Codex drains delayed large stderr and preserves the failure exit code', async () => {
    const invalidArgument = `--v0-${'x'.repeat(32_768)}`;
    const result = await runProcess('codex', [invalidArgument], {
      env: minimalEnvironment(),
      pauseStderrMs: 750,
      timeoutMs: 30_000,
    });
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.length).toBeGreaterThan(32_000);
    expect(result.stderrChunkSizes.length).toBeGreaterThan(1);
    expect(decodeOneByteAtATime(result.stderr)).toContain('--v0-');
  });
});
