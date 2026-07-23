import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { FileStructuredOutcomeChannel } from '../../../packages/adapters/src/index.js';
import { nodeOutcomeSchema } from '../../../packages/contracts/src/index.js';
import {
  commandPath,
  minimalEnvironment,
  parseJsonLines,
  runProcess,
  writeArtifact,
} from '../_helpers/process.js';
import {
  extractPtyJsonLines,
  parsePtyJsonLines,
  runPty,
} from '../_helpers/pty.js';

const claudeWrapperPath = fileURLToPath(
  new URL('./_fixtures/claude-pty-wrapper.mjs', import.meta.url),
);

interface JsonRecord {
  readonly [key: string]: unknown;
}

function recordsByType(records: readonly unknown[], type: string): JsonRecord[] {
  return records.filter(
    (record): record is JsonRecord =>
      typeof record === 'object' && record !== null && Reflect.get(record, 'type') === type,
  );
}

function nestedString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

describe('V0.1 CLI admission', () => {
  test('Codex is installed, supported, and authenticated', async () => {
    await expect(commandPath('codex')).resolves.toContain('codex');
    const version = await runProcess('codex', ['--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.toString('utf8')).toMatch(/^codex-cli 0\.143\./u);

    const auth = await runProcess('codex', ['login', 'status']);
    expect(auth.exitCode).toBe(0);
    expect(`${auth.stdout.toString('utf8')}${auth.stderr.toString('utf8')}`).toContain('Logged in');
  });

  test('Claude Code is installed, supported, and authenticated', async () => {
    await expect(commandPath('claude')).resolves.toContain('claude');
    const version = await runProcess('claude', ['--version']);
    expect(version.exitCode).toBe(0);
    const versionMatch = version.stdout.toString('utf8').match(/^2\.1\.(\d+)/u);
    expect(versionMatch).not.toBeNull();
    expect(Number(versionMatch?.[1])).toBeGreaterThanOrEqual(218);

    const auth = await runProcess('claude', ['auth', 'status']);
    expect(auth.exitCode).toBe(0);
    const status = JSON.parse(auth.stdout.toString('utf8')) as JsonRecord;
    expect(status.loggedIn).toBe(true);
  });

  test('Codex accepts stdin, emits one terminal event, and resumes with context', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-codex-'));
    const first = await runProcess(
      'codex',
      [
        '-a',
        'never',
        '-s',
        'read-only',
        '-C',
        cwd,
        'exec',
        '-m',
        'gpt-5.4',
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        '-',
      ],
      {
        cwd,
        env: minimalEnvironment(),
        input: 'Remember V0-CODEX-ALPHA. Reply with exactly V0_CODEX_START_OK. Do not use tools.',
        timeoutMs: 60_000,
      },
    );
    expect(first.timedOut).toBe(false);
    expect(first.exitCode).toBe(0);
    const firstEvents = parseJsonLines(first.stdout);
    const starts = recordsByType(firstEvents, 'thread.started');
    const terminals = recordsByType(firstEvents, 'turn.completed');
    expect(starts).toHaveLength(1);
    expect(terminals).toHaveLength(1);
    const threadId = nestedString(starts[0] ?? {}, 'thread_id');
    expect(threadId).toMatch(/^[0-9a-f-]{36}$/u);

    const resumed = await runProcess(
      'codex',
      [
        'exec',
        'resume',
        '-m',
        'gpt-5.4',
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        threadId ?? '',
        '-',
      ],
      {
        cwd,
        env: minimalEnvironment(),
        input: 'What ALPHA token were you asked to remember? Reply with only that token.',
        timeoutMs: 60_000,
      },
    );
    expect(resumed.timedOut).toBe(false);
    expect(resumed.exitCode).toBe(0);
    const resumedEvents = parseJsonLines(resumed.stdout);
    expect(recordsByType(resumedEvents, 'turn.completed')).toHaveLength(1);
    expect(resumed.stdout.toString('utf8')).toContain('V0-CODEX-ALPHA');
  });

  test('Codex writes one schema-constrained completed NodeOutcome to the file channel', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-codex-outcome-'));
    const channel = new FileStructuredOutcomeChannel({
      managedRoot: join(cwd, 'structured-outcomes'),
    });
    const structuredOutcome = await channel.prepare();

    try {
      const result = await runProcess(
        'codex',
        [
          '-a',
          'never',
          '-s',
          'read-only',
          '-C',
          cwd,
          'exec',
          '-m',
          'gpt-5.4',
          '--json',
          '--skip-git-repo-check',
          '--ignore-user-config',
          '--ignore-rules',
          '--output-schema',
          structuredOutcome.schemaPath,
          '--output-last-message',
          structuredOutcome.outcomePath,
          '-',
        ],
        {
          cwd,
          env: minimalEnvironment(),
          input: [
            'Return exactly one completed NodeOutcomeWire matching the supplied JSON schema.',
            'Set schemaVersion to "1", type to "completed", and completed to an object',
            'with summary "V0_CODEX_STRUCTURED_OUTCOME_OK", dataJson "{}", and',
            'commitProposalJson null. Set collaborationRequested, waitingForUser, failed,',
            'and cancelled to null. Do not use tools.',
          ].join(' '),
          timeoutMs: 60_000,
        },
      );

      expect(result.timedOut).toBe(false);
      expect(
        result.exitCode,
        `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`,
      ).toBe(0);
      const events = parseJsonLines(result.stdout);
      expect(recordsByType(events, 'turn.completed')).toHaveLength(1);
      const outcome = nodeOutcomeSchema.parse(await channel.readOne());
      expect(outcome).toEqual({
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: 'V0_CODEX_STRUCTURED_OUTCOME_OK',
          data: {},
        },
      });
    } finally {
      await channel.discard();
    }
  });

  test('Claude Code accepts stdin, emits one terminal result, and resumes with context', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-claude-'));
    const executable = await commandPath('claude');
    const sessionId = randomUUID();
    const commonArgs = [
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
      '--safe-mode',
      '--model',
      'sonnet',
    ];
    const first = await runPty(
      process.execPath,
      [
        claudeWrapperPath,
        executable,
        JSON.stringify([...commonArgs, '--session-id', sessionId]),
      ],
      {
        cwd,
        env: minimalEnvironment(),
        input: 'Remember V0-CLAUDE-BETA. Reply with exactly V0_CLAUDE_START_OK. Do not use tools.',
        timeoutMs: 60_000,
      },
    );
    expect(first.timedOut).toBe(false);
    expect(first.exitCode).toBe(0);
    const firstEvents = parsePtyJsonLines(first.output);
    const results = recordsByType(firstEvents, 'result');
    expect(results).toHaveLength(1);
    expect(results[0]?.is_error).toBe(false);

    const resumed = await runPty(
      process.execPath,
      [claudeWrapperPath, executable, JSON.stringify([...commonArgs, '--resume', sessionId])],
      {
        cwd,
        env: minimalEnvironment(),
        input: 'What BETA token were you asked to remember? Reply with only that token.',
        timeoutMs: 60_000,
      },
    );
    expect(resumed.timedOut).toBe(false);
    expect(resumed.exitCode).toBe(0);
    const resumedEvents = parsePtyJsonLines(resumed.output);
    expect(recordsByType(resumedEvents, 'result')).toHaveLength(1);
    expect(resumed.output).toContain('V0-CLAUDE-BETA');

    await writeArtifact('V0.1-cli/runtime.json', {
      schemaVersion: 1,
      codex: { installed: true, authenticated: true, start: true, resume: true },
      claudeCode: { installed: true, authenticated: true, start: true, resume: true },
    });
  });

  test('both CLIs reject an invalid session without reporting success', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'v0-invalid-session-'));
    const missingSessionId = randomUUID();
    const codex = await runProcess(
      'codex',
      [
        'exec',
        'resume',
        '-m',
        'gpt-5.4',
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        missingSessionId,
        '-',
      ],
      { cwd, env: minimalEnvironment(), input: 'This must not run.', timeoutMs: 30_000 },
    );
    expect(codex.timedOut).toBe(false);
    expect(codex.exitCode).not.toBe(0);
    expect(recordsByType(parseJsonLines(codex.stdout), 'turn.completed')).toHaveLength(0);

    const claudeExecutable = await commandPath('claude');
    const claude = await runPty(
      process.execPath,
      [
        claudeWrapperPath,
        claudeExecutable,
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
          '--resume',
          missingSessionId,
        ]),
      ],
      {
        cwd,
        env: minimalEnvironment(),
        input: 'This must not run.',
        timeoutMs: 30_000,
      },
    );
    expect(claude.timedOut).toBe(false);
    expect(claude.exitCode).not.toBe(0);
    const claudeResults = recordsByType(extractPtyJsonLines(claude.output), 'result');
    expect(claudeResults.every((result) => result.is_error !== false)).toBe(true);
  });

  test('both CLIs expose non-zero exit status for invalid arguments', async () => {
    const [codex, claude] = await Promise.all([
      runProcess('codex', ['--v0-invalid-option']),
      runProcess('claude', ['--v0-invalid-option']),
    ]);
    expect(codex.exitCode).not.toBe(0);
    expect(claude.exitCode).not.toBe(0);
    expect(codex.signal).toBeNull();
    expect(claude.signal).toBeNull();
  });
});
