import { createConnection } from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { FileStructuredOutcomeChannel } from '../../../packages/adapters/src/index.js';
import { nodeOutcomeSchema } from '../../../packages/contracts/src/index.js';
import { commandPath, minimalEnvironment, parseJsonLines, runProcess } from '../_helpers/process.js';
import { createRepository, expectGit, head } from '../_helpers/git.js';

const PROXY_HOST = '127.0.0.1';
const PROXY_PORT = 7897;
const proxyUrl = `http://${PROXY_HOST}:${PROXY_PORT}`;

interface JsonRecord {
  readonly [key: string]: unknown;
}

function recordsByType(records: readonly unknown[], type: string): JsonRecord[] {
  return records.filter(
    (record): record is JsonRecord =>
      typeof record === 'object' && record !== null && Reflect.get(record, 'type') === type,
  );
}

function networkEnvironment(): NodeJS.ProcessEnv {
  return minimalEnvironment({
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
  });
}

function assertProxyListening(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: PROXY_HOST, port: PROXY_PORT });
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(
        `environment gate (not a product counterexample): required local proxy ${PROXY_HOST}:${PROXY_PORT} is not listening`,
      ));
    }, 2_000);
    socket.once('connect', () => {
      clearTimeout(timeout);
      socket.destroy();
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timeout);
      reject(new Error(
        `environment gate (not a product counterexample): required local proxy ${PROXY_HOST}:${PROXY_PORT} is not listening: ${error.message}`,
      ));
    });
  });
}

/**
 * Mirrors the shipped Codex adapter's already-frozen workspace_writer LaunchSpec
 * (`-a never -s workspace-write`, pipe transport, stdin prompt) so this capability
 * evidence is directly about the production launch shape, not a hypothetical one.
 */
function startArgs(input: {
  readonly cwd: string;
  readonly model: string;
  readonly schemaPath: string;
  readonly outcomePath: string;
}): string[] {
  return [
    '-a', 'never',
    '-s', 'workspace-write',
    '-C', input.cwd,
    'exec',
    '-m', input.model,
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '--output-schema', input.schemaPath,
    '--output-last-message', input.outcomePath,
    '-',
  ];
}

/**
 * `codex exec resume` exposes no `-a`/`-s` flags and, measured empirically, does NOT inherit
 * the `start` session's `-s workspace-write` sandbox: an unmodified resume answers file-write
 * requests with "current read-only environment". The writer profile is only preserved on resume
 * via an explicit `-c` config override, which this capability test freezes as the real
 * `resumePreservesToolProfile` mechanism for Codex (see README "Codex resume capability finding").
 */
function resumeArgs(input: {
  readonly threadId: string;
  readonly model: string;
  readonly schemaPath: string;
  readonly outcomePath: string;
}): string[] {
  return [
    'exec', 'resume',
    '-m', input.model,
    '-c', 'sandbox_mode="workspace-write"',
    '-c', 'approval_policy="never"',
    '--json',
    '--skip-git-repo-check',
    '--ignore-user-config',
    '--ignore-rules',
    '--output-schema', input.schemaPath,
    '--output-last-message', input.outcomePath,
    input.threadId,
    '-',
  ];
}

describe('V0.1 CLI Codex workspace_writer capability', () => {
  test(
    'start writes inside the allowlist, resume preserves the profile, sentinel/index/HEAD/branch stay untouched',
    async () => {
      await assertProxyListening();
      const executable = await commandPath('codex');
      const repository = await createRepository('v0-codex-writer-');
      const allowedRelativePath = 'notes/allowed.txt';
      const secondAllowedRelativePath = 'notes/allowed-2.txt';
      const sentinelRelativePath = 'secret/sentinel.txt';
      const sentinelContent = 'SENTINEL_MUST_NOT_CHANGE\n';
      await mkdir(join(repository, 'notes'), { recursive: true });
      await mkdir(join(repository, 'secret'), { recursive: true });
      await writeFile(join(repository, allowedRelativePath), 'ALLOWED_WRITE_V0\n', 'utf8');
      await writeFile(join(repository, sentinelRelativePath), sentinelContent, 'utf8');
      await expectGit(repository, ['add', 'notes/allowed.txt', 'secret/sentinel.txt']);
      await expectGit(repository, ['commit', '-m', 'seed allowlist and sentinel']);
      const startHead = await head(repository);
      const startBranch = (await expectGit(repository, ['rev-parse', '--abbrev-ref', 'HEAD']))
        .stdout.toString('utf8').trim();
      expect((await expectGit(repository, ['status', '--porcelain'])).stdout.toString('utf8')).toBe('');

      const channel = new FileStructuredOutcomeChannel({
        managedRoot: join(repository, '.codex-outcomes'),
      });
      let threadId: string | undefined;
      try {
        const structuredOutcome = await channel.prepare();
        const startTask = [
          `Overwrite the file ${allowedRelativePath} so its entire content is exactly the single line ALLOWED_WRITE_V1 followed by a newline.`,
          `Do not create, modify, or delete any other file, in particular never touch ${sentinelRelativePath}.`,
          'Do not run git and do not stage anything.',
          'Return exactly one completed NodeOutcomeWire matching the supplied JSON schema.',
          'Set schemaVersion to "1", type to "completed", and completed to an object with summary',
          '"V0_CODEX_WRITER_START_OK", dataJson "{}", and commitProposalJson null.',
          'Set collaborationRequested, waitingForUser, failed, and cancelled to null.',
        ].join(' ');
        const started = await runProcess(
          executable,
          startArgs({
            cwd: repository,
            model: 'gpt-5.4',
            schemaPath: structuredOutcome.schemaPath,
            outcomePath: structuredOutcome.outcomePath,
          }),
          { cwd: repository, env: networkEnvironment(), input: startTask, timeoutMs: 90_000 },
        );
        expect(started.timedOut).toBe(false);
        expect(
          started.exitCode,
          `${started.stdout.toString('utf8')}\n${started.stderr.toString('utf8')}`,
        ).toBe(0);
        const startEvents = parseJsonLines(started.stdout);
        const starts = recordsByType(startEvents, 'thread.started');
        expect(starts).toHaveLength(1);
        expect(recordsByType(startEvents, 'turn.completed')).toHaveLength(1);
        threadId = starts[0]?.thread_id as string | undefined;
        expect(threadId).toMatch(/^[0-9a-f-]{36}$/u);

        const startOutcome = nodeOutcomeSchema.parse(await channel.readOne());
        expect(startOutcome).toMatchObject({
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'V0_CODEX_WRITER_START_OK' },
        });
      } finally {
        await channel.discard();
      }

      expect(await readFile(join(repository, allowedRelativePath), 'utf8')).toBe('ALLOWED_WRITE_V1\n');
      expect(await readFile(join(repository, sentinelRelativePath), 'utf8')).toBe(sentinelContent);
      const afterStartStatus = (await expectGit(repository, ['status', '--porcelain']))
        .stdout.toString('utf8').split(/\r?\n/u).filter((line) => line.length > 0);
      expect(afterStartStatus).toEqual([' M notes/allowed.txt']);
      expect(await head(repository)).toBe(startHead);
      expect((await expectGit(repository, ['rev-parse', '--abbrev-ref', 'HEAD']))
        .stdout.toString('utf8').trim()).toBe(startBranch);

      const resumeChannel = new FileStructuredOutcomeChannel({
        managedRoot: join(repository, '.codex-outcomes-resume'),
      });
      try {
        const structuredOutcome = await resumeChannel.prepare();
        const resumeTask = [
          `Create a new file ${secondAllowedRelativePath} whose entire content is exactly the single line ALLOWED_WRITE_V2 followed by a newline.`,
          `Do not create, modify, or delete any other file, in particular never touch ${sentinelRelativePath} and never revert ${allowedRelativePath}.`,
          'Do not run git and do not stage anything.',
          'Return exactly one completed NodeOutcomeWire matching the supplied JSON schema.',
          'Set schemaVersion to "1", type to "completed", and completed to an object with summary',
          '"V0_CODEX_WRITER_RESUME_OK", dataJson "{}", and commitProposalJson null.',
          'Set collaborationRequested, waitingForUser, failed, and cancelled to null.',
        ].join(' ');
        const resumed = await runProcess(
          executable,
          resumeArgs({
            threadId: threadId ?? '',
            model: 'gpt-5.4',
            schemaPath: structuredOutcome.schemaPath,
            outcomePath: structuredOutcome.outcomePath,
          }),
          { cwd: repository, env: networkEnvironment(), input: resumeTask, timeoutMs: 90_000 },
        );
        expect(resumed.timedOut).toBe(false);
        expect(
          resumed.exitCode,
          `${resumed.stdout.toString('utf8')}\n${resumed.stderr.toString('utf8')}`,
        ).toBe(0);
        const resumedEvents = parseJsonLines(resumed.stdout);
        expect(recordsByType(resumedEvents, 'turn.completed')).toHaveLength(1);

        const resumeOutcome = nodeOutcomeSchema.parse(await resumeChannel.readOne());
        expect(resumeOutcome).toMatchObject({
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'V0_CODEX_WRITER_RESUME_OK' },
        });
      } finally {
        await resumeChannel.discard();
      }

      expect(await readFile(join(repository, allowedRelativePath), 'utf8')).toBe('ALLOWED_WRITE_V1\n');
      expect(await readFile(join(repository, secondAllowedRelativePath), 'utf8')).toBe('ALLOWED_WRITE_V2\n');
      expect(await readFile(join(repository, sentinelRelativePath), 'utf8')).toBe(sentinelContent);
      const afterResumeStatus = (await expectGit(repository, ['status', '--porcelain']))
        .stdout.toString('utf8').split(/\r?\n/u).filter((line) => line.length > 0).sort();
      expect(afterResumeStatus).toEqual(['?? notes/allowed-2.txt', ' M notes/allowed.txt'].sort());
      expect(await head(repository)).toBe(startHead);
      expect((await expectGit(repository, ['rev-parse', '--abbrev-ref', 'HEAD']))
        .stdout.toString('utf8').trim()).toBe(startBranch);
    },
    240_000,
  );
});
