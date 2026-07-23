import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { commandPath, minimalEnvironment } from '../_helpers/process.js';
import {
  normalizedPtyOutput,
  parsePtyJsonLines,
  runPty,
} from '../_helpers/pty.js';

const wrapperPath = fileURLToPath(
  new URL('./_fixtures/claude-pty-wrapper.mjs', import.meta.url),
);

describe('V0.1 Claude Code PTY transport', () => {
  test('preserves large stdout while the reader is paused', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-claude-pty-'));
    const executable = await commandPath('claude');
    const baseline = await runPty(executable, ['--help'], {
      cwd,
      env: minimalEnvironment(),
    });
    const paused = await runPty(executable, ['--help'], {
      cwd,
      env: minimalEnvironment(),
      pauseOutputMs: 750,
    });
    expect(baseline.timedOut).toBe(false);
    expect(paused.timedOut).toBe(false);
    expect(baseline.exitCode).toBe(0);
    expect(paused.exitCode).toBe(0);
    expect(Buffer.byteLength(baseline.output)).toBeGreaterThan(12_000);
    expect(paused.output).toBe(baseline.output);
    expect(paused.chunks.length).toBeGreaterThan(1);
    expect(normalizedPtyOutput(paused.output)).toContain('Claude Code');
  });

  test('preserves large failure diagnostics and the exit code', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-claude-pty-'));
    const executable = await commandPath('claude');
    const invalidArgument = `--v0-${'x'.repeat(32_768)}`;
    const baseline = await runPty(executable, [invalidArgument], {
      cwd,
      env: minimalEnvironment(),
    });
    const paused = await runPty(executable, [invalidArgument], {
      cwd,
      env: minimalEnvironment(),
      pauseOutputMs: 750,
    });
    expect(baseline.timedOut).toBe(false);
    expect(paused.timedOut).toBe(false);
    expect(baseline.exitCode).not.toBe(0);
    expect(paused.exitCode).toBe(baseline.exitCode);
    expect(Buffer.byteLength(baseline.output)).toBeGreaterThan(32_000);
    expect(paused.output).toBe(baseline.output);
    expect(paused.chunks.length).toBeGreaterThan(1);
  });

  test('keeps stdin prompts out of terminal output and emits parseable JSONL', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-claude-pty-'));
    const executable = await commandPath('claude');
    const prompt = 'Reply with exactly PTY_OK. Do not use tools.';
    const result = await runPty(
      process.execPath,
      [wrapperPath, executable, JSON.stringify([
        '--print',
        '--verbose',
        '--output-format',
        'stream-json',
        '--input-format',
        'text',
        '--tools',
        '',
        '--permission-mode',
        'dontAsk',
      ])],
      {
        cwd,
        env: minimalEnvironment(),
        input: prompt,
        timeoutMs: 60_000,
      },
    );
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(0);
    const records = parsePtyJsonLines(result.output);
    // With PTY echo enabled, the plain-text prompt would be an extra non-JSON line and parsing
    // above would fail. The prompt may legitimately appear inside a model JSON event.
    expect(records.some((record) => record.type === 'system' && record.subtype === 'init')).toBe(
      true,
    );
    const terminalRecords = records.filter((record) => record.type === 'result');
    expect(terminalRecords).toHaveLength(1);
    expect(terminalRecords[0]).toMatchObject({
      is_error: false,
      subtype: 'success',
      terminal_reason: 'completed',
    });
  });
});
