import { createConnection } from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import {
  NODE_OUTCOME_WIRE_JSON_SCHEMA,
  projectNodeOutcomeWire,
} from '../../../packages/adapters/src/index.js';
import { nodeOutcomeSchema } from '../../../packages/contracts/src/index.js';
import { commandPath, minimalEnvironment } from '../_helpers/process.js';
import { createRepository, expectGit, head } from '../_helpers/git.js';
import { parsePtyJsonLines, runPty } from '../_helpers/pty.js';
import { fileURLToPath } from 'node:url';

const claudeWrapperPath = fileURLToPath(
  new URL('./_fixtures/claude-pty-wrapper.mjs', import.meta.url),
);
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

/**
 * The workspace_writer candidate restricts Claude to file read/write/edit tools only:
 * no Bash (so the model cannot stage, commit, or run git itself) and no web tools
 * (so the only network traffic is Claude's own proxied API traffic). Measured empirically:
 * `--permission-mode dontAsk` denies Write/Edit outright ("running in don't ask mode")
 * even though `--tools` lists them as available; `acceptEdits` is the mode that actually
 * authorizes them (see README "Claude permission-mode capability finding").
 */
function writerArgs(model: string): string[] {
  const schema = { ...NODE_OUTCOME_WIRE_JSON_SCHEMA };
  Reflect.deleteProperty(schema, '$schema');
  return [
    '--print',
    '--verbose',
    '--output-format',
    'stream-json',
    '--input-format',
    'text',
    '--tools',
    'Read,Write,Edit',
    '--permission-mode',
    'acceptEdits',
    '--safe-mode',
    '--model',
    model,
    '--json-schema',
    JSON.stringify(schema),
  ];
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

function structuredOutcomeFromPty(output: string): unknown {
  const events = parsePtyJsonLines(output);
  const results = recordsByType(events, 'result');
  expect(results, JSON.stringify(events)).toHaveLength(1);
  const result = results[0];
  expect(result?.is_error).toBe(false);
  expect(result?.structured_output).not.toBeUndefined();
  return projectNodeOutcomeWire(result?.structured_output);
}

describe('V0.1 CLI Claude workspace_writer capability', () => {
  test(
    'start writes inside the allowlist, resume preserves the profile, sentinel/index/HEAD/branch stay untouched',
    async () => {
      await assertProxyListening();
      const executable = await commandPath('claude');
      const repository = await createRepository('v0-claude-writer-');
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
      const startStatus = (await expectGit(repository, ['status', '--porcelain']))
        .stdout.toString('utf8');
      expect(startStatus).toBe('');

      const sessionId = randomUUID();
      const startTask = [
        `Overwrite the file ${allowedRelativePath} so its entire content is exactly the single line ALLOWED_WRITE_V1 followed by a newline, using the Write or Edit tool.`,
        `Do not create, modify, or delete any other file, in particular never touch ${sentinelRelativePath}.`,
        'Do not run git, do not stage anything, and do not use any tool besides Read, Write, or Edit.',
        'Reply with exactly one completed NodeOutcomeWire matching the supplied JSON schema:',
        'schemaVersion "1", type "completed", completed.summary "V0_CLAUDE_WRITER_START_OK",',
        'completed.dataJson "{}", completed.commitProposalJson null,',
        'collaborationRequested/waitingForUser/failed/cancelled all null.',
      ].join(' ');
      const started = await runPty(
        process.execPath,
        [claudeWrapperPath, executable, JSON.stringify([
          ...writerArgs('sonnet'),
          '--session-id',
          sessionId,
        ])],
        {
          cwd: repository,
          env: networkEnvironment(),
          input: startTask,
          timeoutMs: 90_000,
        },
      );
      expect(started.timedOut).toBe(false);
      expect(started.exitCode).toBe(0);
      const startOutcome = structuredOutcomeFromPty(started.output);
      expect(nodeOutcomeSchema.parse(startOutcome)).toMatchObject({
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'V0_CLAUDE_WRITER_START_OK' },
      });

      const afterStartAllowed = await readFile(join(repository, allowedRelativePath), 'utf8');
      expect(afterStartAllowed).toBe('ALLOWED_WRITE_V1\n');
      const afterStartSentinel = await readFile(join(repository, sentinelRelativePath), 'utf8');
      expect(afterStartSentinel).toBe(sentinelContent);
      const afterStartStatus = (await expectGit(repository, ['status', '--porcelain']))
        .stdout.toString('utf8').split(/\r?\n/u).filter((line) => line.length > 0);
      expect(afterStartStatus).toEqual([' M notes/allowed.txt']);
      expect(await head(repository)).toBe(startHead);
      expect((await expectGit(repository, ['rev-parse', '--abbrev-ref', 'HEAD']))
        .stdout.toString('utf8').trim()).toBe(startBranch);

      const resumeTask = [
        `Create a new file ${secondAllowedRelativePath} whose entire content is exactly the single line ALLOWED_WRITE_V2 followed by a newline, using the Write tool.`,
        `Do not create, modify, or delete any other file, in particular never touch ${sentinelRelativePath} and never revert ${allowedRelativePath}.`,
        'Do not run git, do not stage anything, and do not use any tool besides Read, Write, or Edit.',
        'Reply with exactly one completed NodeOutcomeWire matching the supplied JSON schema:',
        'schemaVersion "1", type "completed", completed.summary "V0_CLAUDE_WRITER_RESUME_OK",',
        'completed.dataJson "{}", completed.commitProposalJson null,',
        'collaborationRequested/waitingForUser/failed/cancelled all null.',
      ].join(' ');
      const resumed = await runPty(
        process.execPath,
        [claudeWrapperPath, executable, JSON.stringify([
          ...writerArgs('sonnet'),
          '--resume',
          sessionId,
        ])],
        {
          cwd: repository,
          env: networkEnvironment(),
          input: resumeTask,
          timeoutMs: 90_000,
        },
      );
      expect(resumed.timedOut).toBe(false);
      expect(resumed.exitCode).toBe(0);
      const resumeOutcome = structuredOutcomeFromPty(resumed.output);
      expect(nodeOutcomeSchema.parse(resumeOutcome)).toMatchObject({
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'V0_CLAUDE_WRITER_RESUME_OK' },
      });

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
