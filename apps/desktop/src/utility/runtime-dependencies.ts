import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  AtomicMarkdownExportStore,
  AtomicArtifactStore,
  createManagedProcessController,
  createClaudeCliAdapter as ClaudeCliAdapter,
  createCodexCliAdapter as CodexCliAdapter,
  FileStructuredOutcomeChannel,
  GitWorkspaceAdapter,
  ProcessGateExecutionAdapter,
  SqliteDefinitionRevisionStore,
  SqliteRunStore,
  superviseProcess,
} from '@my-workflow/adapters';
import {
  assemblePrompt,
  createProductionRunEffectExecutor,
  createRunCommandService,
  executeAgentAttempt,
  exportRunMarkdown,
  queryRunDetail,
} from '@my-workflow/application';
import {
  canonicalHash,
  validateWorkflowDefinition,
} from '@my-workflow/core';

import type { DesktopUtilityCompositionDependencies } from './composition.js';

type JsonRecord = Readonly<Record<string, unknown>>;
const execute = promisify(execFile);

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function records(value: unknown): readonly JsonRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (candidate): candidate is JsonRecord =>
          typeof candidate === 'object'
          && candidate !== null
          && !Array.isArray(candidate),
      )
    : [];
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(message);
  return value;
}

function environment(): Readonly<Record<string, string>> {
  const names = [
    'PATH',
    'HOME',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
    ...(process.env.M4_PRODUCTION_FIXTURE_ENV === '1'
      ? [
          'M4_PRODUCTION_CODEX_MODE',
          'M4_PRODUCTION_CHILD_PID_PATH',
        ]
      : []),
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

function promptInput(input: {
  readonly run: JsonRecord;
  readonly activationId: string;
  readonly executorId: string;
}) {
  const snapshot = record(input.run.snapshot);
  const definition = record(snapshot.definition);
  const activation = records(input.run.activations)
    .find(({ id }) => id === input.activationId);
  const nodeId = requiredString(activation?.nodeId, 'activation node is missing');
  const node = records(definition.nodes).find(({ id }) => id === nodeId);
  if (node === undefined) throw new Error('frozen node is missing');
  const workspace = record(snapshot.workspace);
  const writeScope = Array.isArray(node.writeScope)
    ? node.writeScope.map(String)
    : [];
  const full = {
    mode: 'full' as const,
    criticalConstraints: {
      role: String(activation?.role ?? 'mainline'),
      writeScope,
      currentTask: nodeId,
      worktreeRealpath: requiredString(
        workspace.worktreeRealpath,
        'run worktree is missing',
      ),
      currentHead: requiredString(
        workspace.baselineCommit,
        'run workspace baseline is missing',
      ),
      resultProtocol: {
        schemaVersion: '1',
        outcome: 'NodeOutcome',
      },
    },
    sections: {
      executor: input.executorId,
      node: JSON.stringify(node),
      runInput: JSON.stringify(record(snapshot.inputs)),
      context: JSON.stringify(snapshot.context ?? []),
      predecessorOutput: '{}',
      collaborationInput: '{}',
      workspace: JSON.stringify(workspace),
      resultProtocol: 'Return exactly one schema-valid NodeOutcome.',
    },
    contextManifest: [],
    toRecordSequence: Array.isArray(input.run.audit)
      ? input.run.audit.length
      : 0,
  };
  return full;
}

export async function createRuntimeDependencies(input: {
  readonly runtimeRoot: string;
  readonly senderPolicy: { isAllowed(senderId: number): boolean };
}): Promise<DesktopUtilityCompositionDependencies> {
  if (input.runtimeRoot.length === 0) {
    throw new Error('Desktop runtime root is required');
  }
  if (process.env.MY_WORKFLOW_DESKTOP_E2E_FIXTURE !== undefined) {
    const fixture = await import(process.env.MY_WORKFLOW_DESKTOP_E2E_FIXTURE);
    if (typeof fixture.createLocalUtilityFixture !== 'function') {
      throw new Error('Desktop E2E fixture factory is invalid');
    }
    fixture.createLocalUtilityFixture();
    const { createFixtureRuntimeDependencies } = await import(
      './runtime-fixture-dependencies.js'
    );
    return createFixtureRuntimeDependencies(input);
  }
  const runtimeRoot = input.runtimeRoot;
  const databasePath = join(runtimeRoot, 'runtime.sqlite');
  const worktreesRoot = join(runtimeRoot, 'worktrees');
  const validationRoot = join(runtimeRoot, 'validation-worktrees');
  const outcomesRoot = join(runtimeRoot, 'structured-outcomes');
  const runFilesRoot = join(runtimeRoot, 'run-files');
  const artifactsRoot = join(runtimeRoot, 'artifacts');
  await Promise.all([
    mkdir(runtimeRoot, { recursive: true, mode: 0o700 }),
    mkdir(worktreesRoot, { recursive: true, mode: 0o700 }),
    mkdir(validationRoot, { recursive: true, mode: 0o700 }),
    mkdir(outcomesRoot, { recursive: true, mode: 0o700 }),
    mkdir(runFilesRoot, { recursive: true, mode: 0o700 }),
    mkdir(artifactsRoot, { recursive: true, mode: 0o700 }),
  ]);

  const utilityOwnerId = process.env.MY_WORKFLOW_DESKTOP_UTILITY_OWNER_ID
    ?? `utility:desktop:${canonicalHash(runtimeRoot, '1').slice(7, 23)}`;
  const runStore = new SqliteRunStore(databasePath);
  const revisionStore = new SqliteDefinitionRevisionStore(databasePath);
  runStore.initialize();
  revisionStore.initialize();
  const markdownStore = new AtomicMarkdownExportStore(runFilesRoot);
  const artifactStore = new AtomicArtifactStore(artifactsRoot);
  const processController = createManagedProcessController({
    recordProcessStarted: async (fact) => await runStore.recordProcessStarted(fact),
    requestCancellation: async (command) =>
      await runStore.requestCancellation(command),
    readActiveProcess: async (runId) => await runStore.getActiveProcess(runId),
  });

  let repository: string | undefined;
  let workspaceAdapter: GitWorkspaceAdapter | undefined;
  const workspace = {
    async createRunWorkspace(command: JsonRecord) {
      repository = requiredString(
        command.repositoryRealpath,
        'prepare command requires a project repository',
      );
      workspaceAdapter = new GitWorkspaceAdapter({
        repository,
        managedRoot: worktreesRoot,
      });
      return await workspaceAdapter.createRunWorkspace(command as never);
    },
    async inspect() {
      if (workspaceAdapter === undefined) throw new Error('run workspace is not prepared');
      return await workspaceAdapter.inspect();
    },
    async createBoundary(command: Parameters<
      GitWorkspaceAdapter['createBoundary']
    >[0]) {
      if (workspaceAdapter === undefined) throw new Error('run workspace is not prepared');
      return await workspaceAdapter.createBoundary(command);
    },
  };

  const createEffectExecutor = (input: {
    readonly workspace: GitWorkspaceAdapter;
    readonly gateExecution: ProcessGateExecutionAdapter;
  }) => createProductionRunEffectExecutor({
    workspace: input.workspace,
    gateExecution: input.gateExecution,
    clock: () => new Date(),
    async executeAgentAttempt({ run, effect }) {
      const runRecord = run as unknown as JsonRecord;
      const activationId = requiredString(
        effect.activationId,
        'attempt activation is missing',
      );
      const activation = records(run.activations)
        .find(({ id }) => id === activationId);
      const node = records(record(record(run.snapshot).definition).nodes)
        .find(({ id }) => id === activation?.nodeId);
      const executorId = requiredString(node?.executorId, 'executor ID is missing');
      const executionConfig = record(
        record(record(run.snapshot).executionConfigs)[executorId],
      );
      const cli = String(executionConfig.cli ?? (
        executorId.toLowerCase().includes('claude') ? 'claude' : 'codex'
      ));
      const adapter = cli === 'claude'
        ? ClaudeCliAdapter()
        : CodexCliAdapter();
      const attempt = records(run.attempts)
        .find(({ id }) => id === effect.attemptId);
      const full = promptInput({ run: runRecord, activationId, executorId });
      const managed = processController.begin({
        runId: run.runId,
        effectId: requiredString(effect.id, 'attempt effect ID is missing'),
        activationId,
        attemptId: requiredString(effect.attemptId, 'attempt ID is missing'),
      });
      try {
        return await executeAgentAttempt({
          sessionStore: runStore,
          adapter,
          supervisor: async (spec, options) => {
            try {
              const result = await superviseProcess(
                spec as Parameters<typeof superviseProcess>[0],
                {
                  onEvent: options.onEvent,
                  signal: managed.signal,
                  onSpawn: managed.onSpawn,
                },
              );
              managed.complete(result);
              return result;
            } catch (error) {
              managed.fail(error);
              throw error;
            }
          },
          ...(cli === 'codex'
            ? {
                structuredOutcomeChannel: new FileStructuredOutcomeChannel({
                  managedRoot: outcomesRoot,
                }),
              }
            : {}),
        }, {
          runId: run.runId,
          executorId,
          generation: Number(attempt?.number ?? 1),
          config: {
            executable: String(executionConfig.executable ?? cli),
            model: String(
              executionConfig.model
              ?? (cli === 'claude' ? 'sonnet' : 'gpt-5.4'),
            ),
            timeoutMs: Number(executionConfig.timeoutMs ?? 30 * 60 * 1000),
          },
          environment: environment(),
          prompt: full,
        });
      } catch (error) {
        managed.fail(error);
        throw error;
      }
    },
  });
  const effectExecutor = {
    async execute(input: Parameters<
      ReturnType<typeof createProductionRunEffectExecutor>['execute']
    >[0]) {
      const snapshot = record(input.run.snapshot);
      const project = record(snapshot.project);
      const frozenWorkspace = record(snapshot.workspace);
      const runRepository = requiredString(
        project.rootRealpath,
        'frozen project repository is missing',
      );
      const runWorkspace = new GitWorkspaceAdapter({
        repository: runRepository,
        managedRoot: worktreesRoot,
        worktreeRealpath: requiredString(
          frozenWorkspace.worktreeRealpath,
          'frozen run worktree is missing',
        ),
      });
      const runGate = new ProcessGateExecutionAdapter({
        repository: runRepository,
        validationRoot,
        evidenceRoot: artifactsRoot,
      });
      return await createEffectExecutor({
        workspace: runWorkspace,
        gateExecution: runGate,
      }).execute(input);
    },
  };
  const commandService = createRunCommandService({
    runStore,
    revisionReader: revisionStore,
    referenceValidator: {
      async validate({ revision }) {
        return { valid: revision !== undefined };
      },
    },
    workspace,
    effectExecutor,
    processCancellation: processController,
    decisionStore: runStore,
    utilityOwnerId,
    idGenerator: () => `desktop:${randomUUID()}`,
    clock: () => new Date(),
  });

  const detail = async (query: { readonly runId: string }) =>
    await queryRunDetail({
      readRunPort: {
        async readRunRecord(runId) {
          const run = await runStore.getRun(runId);
          if (run === undefined) return undefined;
          return {
            snapshot: record(run.snapshot),
            state: record(run.state),
            result: run.runResult === undefined
              ? null
              : record(run.runResult),
            records: [
              ...run.audit.map(record),
              ...(run.effects ?? []).flatMap(({ result }) =>
                result === null ? [] : [record(result)]),
            ],
            control: record(run.records),
          };
        },
      },
      artifactReadPort: {
        async getArtifactMetadata(artifactId) {
          const metadata = await artifactStore.getMetadata({
            runId: query.runId,
            artifactId,
          });
          return metadata === undefined ? undefined : { ...metadata };
        },
      },
      commitReadPort: {
        async getCommit(commit) {
          const detailRun = await runStore.getRun(query.runId);
          const detailRepository = requiredString(
            record(record(detailRun?.snapshot).project).rootRealpath,
            'frozen project repository is missing',
          );
          const { stdout } = await execute(
            'git',
            ['show', '-s', '--format=%B', commit],
            { cwd: detailRepository },
          );
          const ownerRunId = stdout.match(/^My-Workflow-Run: (.+)$/mu)?.[1];
          return ownerRunId === undefined
            ? undefined
            : { commit, ownerRunId, subject: stdout.split(/\r?\n/u)[0] };
        },
      },
    }, query);

  const recoveryLeaseTtlMs = 30_000;
  const resumeInterruptedRuns = (): void => {
    void commandService.resumeInterruptedRuns({
      schemaVersion: '1',
      utilityOwnerId,
      leaseTtlMs: recoveryLeaseTtlMs,
    }).catch((error: unknown) => {
      console.error(
        'Desktop startup recovery failed:',
        error instanceof Error ? error.message : String(error),
      );
    });
  };
  resumeInterruptedRuns();
  setTimeout(
    resumeInterruptedRuns,
    recoveryLeaseTtlMs + 100,
  ).unref();

  return {
    utilityOwnerId,
    senderPolicy: input.senderPolicy,
    runOwnership: {
      async claim(runId, ownerId) {
        await runStore.setRunOwnership({ runId, utilityOwnerId: ownerId });
      },
      async assertOwned(runId, ownerId) {
        const ownership = await runStore.getRunOwnership(runId);
        if (ownership?.utilityOwnerId !== ownerId) throw new Error('RUN_NOT_OWNED');
      },
    },
    definition: {
      async validate(value) {
        const validation = validateWorkflowDefinition(record(value).definition);
        return validation.success
          ? { valid: true, issues: [] }
          : {
              valid: false,
              issues: validation.issues.map(({ path, message }) => ({
                path: path.split('.'),
                message,
              })),
            };
      },
      async createRevision(value) {
        const command = record(value);
        const validation = validateWorkflowDefinition(command.definition);
        if (!validation.success) throw new Error('definition validation failed');
        const revision = {
          ...structuredClone(validation.normalized),
          schemaVersion: '1',
          id: `revision:${randomUUID()}`,
          contentHash: validation.contentHash,
          createdAt: new Date().toISOString(),
        };
        return await revisionStore.createAtomically({
          idempotencyKey: requiredString(
            command.idempotencyKey,
            'revision idempotency key is required',
          ),
          revision,
        });
      },
      async getRevision(value) {
        const revision = await revisionStore.getById(
          requiredString(record(value).revisionId, 'revision ID is required'),
        );
        if (revision === undefined) throw new Error('definition revision not found');
        return revision;
      },
    },
    run: {
      prepare: async (value) => {
        const command = record(value);
        const revision = await revisionStore.getById(
          requiredString(command.revisionId, 'revision ID is required'),
        );
        if (revision === undefined) throw new Error('definition revision not found');
        return await commandService.prepareRun({
          ...command,
          schemaVersion: '1',
          utilityOwnerId,
          revisionContentHash: revision.contentHash,
        });
      },
      start: async (value) => await commandService.startRun(value as never),
      cancel: async (value) => await commandService.cancelRun(value as never),
      submitDecision: async (value) =>
        await commandService.submitHumanDecision(value as never),
    },
    prompt: {
      async preview(value) {
        const command = record(value);
        const run = await runStore.getRun(
          requiredString(command.runId, 'run ID is required'),
        );
        if (run === undefined) throw new Error('run not found');
        const activationId = requiredString(
          record(run.state).activeActivationId,
          'active activation is missing',
        );
        const activation = records(run.activations)
          .find(({ id }) => id === activationId);
        const node = records(record(record(run.snapshot).definition).nodes)
          .find(({ id }) => id === activation?.nodeId);
        return assemblePrompt(promptInput({
          run: run as unknown as JsonRecord,
          activationId,
          executorId: requiredString(node?.executorId, 'executor ID is missing'),
        }));
      },
    },
    review: {
      getRunDetail: async (value) => await detail({
        runId: requiredString(record(value).runId, 'run ID is required'),
      }),
      exportMarkdown: async (value) => await exportRunMarkdown({
        queryRunDetail: detail,
        safetyPort: {
          async redactAndScan(content) {
            const redacted = content
              .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[REDACTED]')
              .replace(
                /(api[_-]?key|token|password)\s*[:=]\s*\S+/giu,
                '$1=[REDACTED]',
              );
            return { safe: true, content: redacted, findings: [] };
          },
        },
        markdownExportPort: markdownStore,
      }, {
        runId: requiredString(record(value).runId, 'run ID is required'),
        destination: requiredString(
          record(value).destination,
          'Markdown destination is required',
        ),
      }),
    },
  };
}
