import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  commandPath,
  minimalEnvironment,
  runTerminatedProcess,
} from '../_helpers/process.js';
import { runTerminatedPty } from '../_helpers/pty.js';

const wrapperPath = fileURLToPath(
  new URL('./_fixtures/process-group-wrapper.mjs', import.meta.url),
);
const claudeWrapperPath = fileURLToPath(
  new URL('./_fixtures/claude-pty-wrapper.mjs', import.meta.url),
);

const cliCases = [
  {
    command: 'codex',
    arguments: [
      '-a',
      'never',
      '-s',
      'read-only',
      'exec',
      '-m',
      'gpt-5.4',
      '--json',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--ignore-rules',
      'Wait until you are cancelled. Do not use tools.',
    ],
  },
] as const;

describe.each(cliCases)('$command process control', ({ command, arguments: cliArguments }) => {
  test.each(['cancel', 'timeout'] as const)(
    'terminates the complete process group on %s',
    async (termination) => {
      const executable = await commandPath(command);
      const result = await runTerminatedProcess(
        process.execPath,
        [wrapperPath, executable, JSON.stringify(cliArguments)],
        {
          env: minimalEnvironment(),
          terminateAfterMs: 1_000,
          termination,
        },
      );
      expect(result.observedProcessIds.length).toBeGreaterThanOrEqual(3);
      expect(result.survivingProcessIds).toEqual([]);
      expect(result.exitCode).toBeNull();
      expect(['SIGTERM', 'SIGKILL']).toContain(result.signal);
      expect(result.cancellationRequested).toBe(termination === 'cancel');
      expect(result.timedOut).toBe(termination === 'timeout');
    },
  );
});

describe('Claude Code PTY process control', () => {
  test.each(['cancel', 'timeout'] as const)(
    'terminates the complete process group on %s',
    async (termination) => {
      const executable = await commandPath('claude');
      const result = await runTerminatedPty(
        process.execPath,
        [
          claudeWrapperPath,
          executable,
          JSON.stringify([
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
          ]),
        ],
        {
          cwd: process.cwd(),
          env: minimalEnvironment(),
          input: 'Wait until you are cancelled. Do not use tools.',
          terminateAfterMs: 1_000,
          termination,
        },
      );
      expect(result.observedProcessIds.length).toBeGreaterThanOrEqual(2);
      expect(result.survivingProcessIds).toEqual([]);
      expect(result.signal).toBeGreaterThan(0);
      expect(result.cancellationRequested).toBe(termination === 'cancel');
      expect(result.timedOut).toBe(termination === 'timeout');
    },
  );
});
