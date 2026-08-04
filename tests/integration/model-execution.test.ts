import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  createCodexCliAdapter,
  FileStructuredOutcomeChannel,
  SqliteRunStore,
  superviseProcess,
} from '../../packages/adapters/src/index.js';
import {
  assemblePrompt,
  executeAgentAttempt,
} from '../../packages/application/src/index.js';

const codexFixture = fileURLToPath(
  new URL('./_fixtures/codex-executable.mjs', import.meta.url),
);

async function runFileChannelCase(input: {
  outcomeMode: string;
  processMode?: string;
  executable?: string;
  stdoutMode?: string;
}) {
  await chmod(codexFixture, 0o755);
  const directory = await mkdtemp(join(tmpdir(), 'm1-file-outcome-'));
  const managedRoot = join(directory, 'managed-outcomes');
  const capturePath = join(directory, 'capture.json');
  const channel = new FileStructuredOutcomeChannel({ managedRoot, maxBytes: 1024 });
  const result = await executeAgentAttempt({
    sessionStore: {
      getSession: async () => undefined,
      saveSession: async () => undefined,
    },
    adapter: createCodexCliAdapter(),
    supervisor: superviseProcess,
    structuredOutcomeChannel: channel,
  }, {
    runId: 'run-file-channel',
    executorId: 'executor:test',
    generation: 1,
    config: {
      executable: input.executable ?? codexFixture,
      model: 'fixture-model',
      timeoutMs: input.processMode === 'timeout' ? 100 : 5_000,
    },
    environment: {
      PATH: process.env.PATH ?? '',
      M1_CODEX_CAPTURE_PATH: capturePath,
      M1_OUTCOME_MODE: input.outcomeMode,
      ...(input.processMode === undefined ? {} : { M1_PROCESS_MODE: input.processMode }),
      ...(input.stdoutMode === undefined ? {} : { M1_STDOUT_MODE: input.stdoutMode }),
    },
    prompt: {
      mode: 'full',
      criticalConstraints: {
        role: 'test author',
        writeScope: ['tests/**'],
        currentTask: 'file outcome',
        worktreeRealpath: directory,
        currentHead: '1'.repeat(40),
        resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      },
      sections: {
        runInput: 'REQUIREMENT=M1',
        context: 'CONTEXT=approved',
        predecessorOutput: 'PREDECESSOR=none',
        collaborationInput: 'COLLABORATION=none',
      },
      contextManifest: [],
      toRecordSequence: 1,
    },
  });
  return { capturePath, managedRoot, result };
}

describe('M1.2-M1.3 production execution wiring', () => {
  test('chains structured prompt, session selection, Codex spec, supervisor, and outcome normalization', async () => {
    const completed = {
      schemaVersion: '1' as const,
      type: 'completed' as const,
      output: { summary: 'wired result', data: {} },
    };
    let launchSpec: { stdin: string; args: string[] } | undefined;
    const sessionWrites: unknown[] = [];
    const result = await executeAgentAttempt({
      sessionStore: {
        getSession: async () => undefined,
        saveSession: async (input: unknown) => {
          sessionWrites.push(input);
        },
      },
      adapter: createCodexCliAdapter(),
      supervisor: async (
        spec: { stdin: string; args: string[] },
        events: {
          onStdout(chunk: Buffer): void;
          onOutcome(envelope: unknown): void;
        },
      ) => {
        launchSpec = spec;
        events.onStdout(Buffer.from(
          '{"type":"thread.started","thread_id":"019f8e06-b58e-7a30-88d3-9c1f5334da22"}\n'
          + '{"type":"item.completed","item":{"type":"agent_message","text":"ordinary body"}}\n',
        ));
        events.onOutcome(completed);
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          cancelled: false,
          observedProcessIds: [],
          survivingProcessIds: [],
        };
      },
    }, {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      config: {
        executable: '/usr/local/bin/codex',
        model: 'gpt-5.4',
        timeoutMs: 60_000,
      },
      environment: { PATH: '/usr/bin:/bin' },
      prompt: {
        mode: 'full',
        criticalConstraints: {
          role: 'test author',
          writeScope: ['packages/**/tests/**'],
          currentTask: 'write failing tests',
          worktreeRealpath: '/managed/run-1',
          currentHead: '1'.repeat(40),
          resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
        },
        sections: {
          runInput: 'REQUIREMENT=M1',
          context: 'CONTEXT=approved',
          predecessorOutput: 'PREDECESSOR=none',
          collaborationInput: 'COLLABORATION=none',
        },
        contextManifest: [],
        toRecordSequence: 1,
      },
    });

    expect(result.outcome).toEqual(completed);
    expect(launchSpec?.args).toContain('exec');
    expect(launchSpec?.stdin).toContain('WRITE_SCOPE=packages/**/tests/**');
    expect(sessionWrites).toHaveLength(1);
  });

  test.each([
    { name: 'start', session: undefined, generation: 1, expectedMode: 'full', arg: 'exec' },
    { name: 'resume', session: 'matching', generation: 1, expectedMode: 'resume_delta', arg: 'resume' },
    { name: 'new generation', session: 'matching', generation: 2, expectedMode: 'full', arg: 'exec' },
  ] as const)(
    'uses real supervisor/Codex wiring for $name without treating body JSON as outcome',
    async ({ session: sessionKind, generation, expectedMode, arg }) => {
      await chmod(codexFixture, 0o755);
      const directory = await mkdtemp(join(tmpdir(), 'm1-codex-wiring-'));
      const capturePath = join(directory, 'capture.json');
      const outcomeRoot = join(directory, 'structured-outcomes');
      const criticalConstraints = {
        role: 'test author',
        writeScope: ['tests/**'],
        currentTask: 'verify wiring',
        worktreeRealpath: directory,
        currentHead: '1'.repeat(40),
        resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      };
      const commonSections = {
        runInput: 'REQUIREMENT=M1',
        context: 'CONTEXT=approved',
        predecessorOutput: 'PREDECESSOR=none',
        collaborationInput: 'COLLABORATION=none',
      };
      const fullInput = {
        mode: 'full',
        criticalConstraints,
        sections: commonSections,
        contextManifest: [],
        toRecordSequence: 7,
      } as const;
      const resumeDeltaInput = {
        mode: 'resume_delta',
        criticalConstraints,
        sections: {
          ...commonSections,
          predecessorOutput: 'NEW_RECORDS=8',
        },
        contextManifest: [],
        fromRecordSequence: 7,
        toRecordSequence: 8,
      } as const;
      const full = assemblePrompt(fullInput);
      const resumeDelta = assemblePrompt(resumeDeltaInput);
      const session = sessionKind === undefined ? undefined : {
        runId: 'run-1',
        executorId: 'executor:test',
        generation: 1,
        basePromptHash: full.promptHash,
        baseIdentityHash: full.baseIdentityHash,
        contextManifestHash: full.contextManifestHash,
        lastSeenRecordSequence: 7,
        lastSeenHead: '1'.repeat(40),
        sessionRef: {
          id: 'session:codex',
          opaqueRef: '019f8e06-b58e-7a30-88d3-9c1f5334da22',
        },
      };

      const result = await executeAgentAttempt({
        sessionStore: {
          getSession: async () => session,
          saveSession: async () => undefined,
        },
        adapter: createCodexCliAdapter(),
        supervisor: superviseProcess,
        structuredOutcomeChannel: new FileStructuredOutcomeChannel({
          managedRoot: outcomeRoot,
        }),
      }, {
        runId: 'run-1',
        executorId: 'executor:test',
        generation,
        config: {
          executable: codexFixture,
          model: 'fixture-model',
          timeoutMs: 5_000,
        },
        environment: {
          PATH: process.env.PATH ?? '',
          M1_CODEX_CAPTURE_PATH: capturePath,
          M1_OUTCOME_MODE: 'valid',
        },
        prompt: {
          full: fullInput,
          resumeDelta: resumeDeltaInput,
        },
      });
      const captured = JSON.parse(await readFile(capturePath, 'utf8')) as {
        args: string[];
        stdin: string;
        schema: {
          type?: string;
          additionalProperties?: boolean;
          required?: string[];
          properties?: Record<string, {
            const?: string;
            enum?: string[];
            anyOf?: Array<{
              type?: string | string[];
              additionalProperties?: boolean;
              required?: string[];
              properties?: Record<string, unknown>;
            }>;
          }>;
        };
        outcomePath: string;
      };

      expect(result.outcome).toMatchObject({
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'file channel result' },
      });
      expect(captured.args).toContain(arg);
      expect(captured.args).toEqual(expect.arrayContaining([
        '--output-schema',
        '--output-last-message',
      ]));
      expect(captured.schema).toMatchObject({
        type: 'object',
        additionalProperties: false,
        required: [
          'schemaVersion',
          'type',
          'completed',
          'collaborationRequested',
          'waitingForUser',
          'failed',
          'cancelled',
        ],
        properties: {
          schemaVersion: { const: '1' },
          type: {
            enum: [
              'completed',
              'collaboration_requested',
              'waiting_for_user',
              'failed',
              'cancelled',
            ],
          },
        },
      });
      const expectedBranchRequired = {
        completed: ['summary', 'dataJson', 'commitProposalJson'],
        collaborationRequested: ['issueJson'],
        waitingForUser: ['question'],
        failed: ['code', 'message'],
        cancelled: ['reason'],
      };
      for (const [name, required] of Object.entries(expectedBranchRequired)) {
        const variants = captured.schema.properties?.[name]?.anyOf ?? [];
        expect(variants.some(({ type }) => type === 'null')).toBe(true);
        expect(variants.find(({ type }) => type === 'object')).toMatchObject({
          additionalProperties: false,
          required,
        });
      }
      expect(captured.stdin).toBe(
        expectedMode === 'full' ? full.text : resumeDelta.text,
      );
      expect(result.events.filter(({ type }: { type: string }) =>
        type === 'outcome')).toHaveLength(1);
      expect(await readdir(outcomeRoot)).toEqual([]);
    },
  );

  test.each([
    'missing',
    'empty',
    'oversize',
    'invalid-json',
    'branch-mismatch',
    'invalid-canonical',
  ])(
    'normalizes %s file outcome to OUTCOME_PROTOCOL_ERROR without rejecting',
    async (outcomeMode) => {
      const { managedRoot, result } = await runFileChannelCase({ outcomeMode });
      expect(result.outcome).toMatchObject({
        type: 'failed',
        code: 'OUTCOME_PROTOCOL_ERROR',
      });
      expect(await readdir(managedRoot)).toEqual([]);
    },
  );

  test.each(['invalid-jsonl', 'invalid-tail'])(
    'normalizes successful process with %s stdout to OUTCOME_PROTOCOL_ERROR without rejecting',
    async (stdoutMode) => {
      const { managedRoot, result } = await runFileChannelCase({
        outcomeMode: 'valid',
        stdoutMode,
      });
      expect(result.process.exitCode).toBe(0);
      expect(result.outcome).toMatchObject({
        type: 'failed',
        code: 'OUTCOME_PROTOCOL_ERROR',
      });
      expect(await readdir(managedRoot)).toEqual([]);
    },
  );

  test.each([
    { stdoutMode: 'invalid-jsonl', processMode: 'timeout', code: 'PROCESS_TIMEOUT' },
    { stdoutMode: 'invalid-tail', processMode: 'nonzero', code: 'PROCESS_EXIT_NONZERO' },
  ])(
    '$processMode fact takes priority over $stdoutMode stdout without rejecting',
    async ({ stdoutMode, processMode, code }) => {
      const { managedRoot, result } = await runFileChannelCase({
        outcomeMode: 'valid',
        processMode,
        stdoutMode,
      });
      expect(result.outcome).toMatchObject({ type: 'failed', code });
      expect(await readdir(managedRoot)).toEqual([]);
    },
  );

  test.each([
    { name: 'timeout', processMode: 'timeout', code: 'PROCESS_TIMEOUT' },
    { name: 'nonzero', processMode: 'nonzero', code: 'PROCESS_EXIT_NONZERO' },
    { name: 'spawn', executable: join(process.cwd(), 'missing-codex-fixture'), code: 'PROCESS_SPAWN_FAILED' },
  ])('process $name fact takes priority over a missing outcome file', async (input) => {
    const { managedRoot, result } = await runFileChannelCase({
      outcomeMode: 'missing',
      processMode: input.processMode,
      executable: input.executable,
    });
    expect(result.outcome).toMatchObject({ type: 'failed', code: input.code });
    expect(await readdir(managedRoot)).toEqual([]);
  });

  test('discards the prepared file channel when the supervisor rejects', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-outcome-supervisor-error-'));
    const managedRoot = join(directory, 'outcomes');
    const channel = new FileStructuredOutcomeChannel({ managedRoot });
    await expect(executeAgentAttempt({
      sessionStore: {
        getSession: async () => undefined,
        saveSession: async () => undefined,
      },
      adapter: createCodexCliAdapter(),
      supervisor: async () => {
        throw new Error('SUPERVISOR_REJECTED');
      },
      structuredOutcomeChannel: channel,
    }, {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      config: { executable: codexFixture, model: 'fixture', timeoutMs: 100 },
      environment: { PATH: process.env.PATH ?? '' },
      prompt: {
        mode: 'full',
        criticalConstraints: {
          role: 'test',
          writeScope: ['tests/**'],
          currentTask: 'cleanup',
          worktreeRealpath: directory,
          currentHead: '1'.repeat(40),
          resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
        },
        sections: {
          runInput: 'input',
          context: 'context',
          predecessorOutput: 'none',
          collaborationInput: 'none',
        },
        contextManifest: [],
        toRecordSequence: 1,
      },
    })).rejects.toThrow('SUPERVISOR_REJECTED');
    expect(await readdir(managedRoot)).toEqual([]);
  });

  test('resumes from a SQLite-backed session surviving a store restart, using the restored cursor and HEAD', async () => {
    await chmod(codexFixture, 0o755);
    const directory = await mkdtemp(join(tmpdir(), 'm1-codex-sqlite-restart-'));
    const capturePath = join(directory, 'capture.json');
    const databasePath = join(directory, 'runs.sqlite');
    const criticalConstraints = {
      role: 'test author',
      writeScope: ['tests/**'],
      currentTask: 'verify wiring',
      worktreeRealpath: directory,
      currentHead: '1'.repeat(40),
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
    };
    const commonSections = {
      runInput: 'REQUIREMENT=M1',
      context: 'CONTEXT=approved',
      predecessorOutput: 'PREDECESSOR=none',
      collaborationInput: 'COLLABORATION=none',
    };
    const fullInput = {
      mode: 'full',
      criticalConstraints,
      sections: commonSections,
      contextManifest: [],
      toRecordSequence: 7,
    } as const;
    // The second round's full prompt legitimately differs (new predecessor
    // facts joined the record stream after the restart), so its promptHash
    // differs from round 1's even though role/task/scope/HEAD are unchanged.
    const round2FullInput = {
      ...fullInput,
      sections: { ...commonSections, predecessorOutput: 'PREDECESSOR=none\nNEW_RECORDS=8' },
      toRecordSequence: 8,
    } as const;
    const resumeDeltaInput = {
      mode: 'resume_delta',
      criticalConstraints,
      sections: { ...commonSections, predecessorOutput: 'NEW_RECORDS=8' },
      contextManifest: [],
      fromRecordSequence: 7,
      toRecordSequence: 8,
    } as const;

    const store = new SqliteRunStore(databasePath);
    store.initialize();
    await store.createRun({
      commandId: 'command:create-restart-run',
      runId: 'run-restart',
      snapshot: { schemaVersion: '1', id: 'snapshot-restart' },
      state: { status: 'Running' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });
    await executeAgentAttempt({
      sessionStore: {
        getSession: async (runId: string, executorId: string) =>
          await store.getSession(runId, executorId),
        saveSession: async (input) => {
          await store.saveSession(input as Parameters<typeof store.saveSession>[0]);
        },
      },
      adapter: createCodexCliAdapter(),
      supervisor: superviseProcess,
      structuredOutcomeChannel: new FileStructuredOutcomeChannel({
        managedRoot: join(directory, 'structured-outcomes'),
      }),
    }, {
      runId: 'run-restart',
      executorId: 'executor:restart',
      generation: 1,
      config: {
        executable: codexFixture,
        model: 'fixture-model',
        timeoutMs: 5_000,
      },
      environment: {
        PATH: process.env.PATH ?? '',
        M1_CODEX_CAPTURE_PATH: capturePath,
        M1_OUTCOME_MODE: 'valid',
      },
      prompt: { full: fullInput },
    });
    store.close();

    const reopened = new SqliteRunStore(databasePath);
    try {
      reopened.initialize();
      const resumed = await executeAgentAttempt({
        sessionStore: {
          getSession: async (runId: string, executorId: string) =>
            await reopened.getSession(runId, executorId),
          saveSession: async (input) => {
            await reopened.saveSession(input as Parameters<typeof reopened.saveSession>[0]);
          },
        },
        adapter: createCodexCliAdapter(),
        supervisor: superviseProcess,
        structuredOutcomeChannel: new FileStructuredOutcomeChannel({
          managedRoot: join(directory, 'structured-outcomes-2'),
        }),
      }, {
        runId: 'run-restart',
        executorId: 'executor:restart',
        generation: 1,
        config: {
          executable: codexFixture,
          model: 'fixture-model',
          timeoutMs: 5_000,
        },
        environment: {
          PATH: process.env.PATH ?? '',
          M1_CODEX_CAPTURE_PATH: capturePath,
          M1_OUTCOME_MODE: 'valid',
        },
        prompt: { full: round2FullInput, resumeDelta: resumeDeltaInput },
      });

      expect(resumed.outcome).toMatchObject({ type: 'completed' });
      const captured = JSON.parse(await readFile(capturePath, 'utf8')) as {
        args: string[];
        stdin: string;
      };
      expect(captured.args).toContain('resume');
      expect(captured.stdin).toBe(assemblePrompt(resumeDeltaInput).text);
      const restoredSession = await reopened.getSession('run-restart', 'executor:restart');
      expect(restoredSession).toMatchObject({
        lastSeenRecordSequence: 8,
        lastSeenHead: '1'.repeat(40),
      });
    } finally {
      reopened.close();
    }
  });
});
