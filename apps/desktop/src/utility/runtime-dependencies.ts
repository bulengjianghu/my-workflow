import { createHash, randomUUID } from 'node:crypto';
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
  ProcessCommandExecutionAdapter,
  ProcessGateExecutionAdapter,
  SqliteDefinitionRevisionStore,
  SqliteRunStore,
  superviseProcess,
} from '@my-workflow/adapters';
import {
  assemblePrompt,
  selectSessionPrompt,
  orchestrateCollaborationAdmission,
  orchestrateCollaborationHardCheck,
  createProductionRunEffectExecutor,
  createRunCommandService,
  executeAgentAttempt,
  executeDualBaselineGate,
  executeWorkspaceBootstrap,
  exportRunMarkdown,
  queryRunDetail,
  reduceRunFacts,
  type StoredRunFacts,
} from '@my-workflow/application';
import {
  canonicalHash,
  validateWorkflowDefinition,
} from '@my-workflow/core';

import type { DesktopUtilityCompositionDependencies } from './composition.js';
import { adapterKindFromFrozenConfig } from './execution-profile-catalog.js';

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

export function resolvePromptPreviewTarget(
  run: JsonRecord,
  requestedNodeId?: string,
): { readonly activationId: string; readonly nodeId: string } {
  const state = record(run.state);
  const activations = records(run.activations);
  const activeActivationId = typeof state.activeActivationId === 'string'
    && state.activeActivationId.length > 0
    ? state.activeActivationId
    : undefined;
  if (activeActivationId !== undefined) {
    const active = activations.find(({ id }) => id === activeActivationId);
    if (active === undefined) {
      throw new Error('active activation is missing from run history');
    }
    return {
      activationId: activeActivationId,
      nodeId: requiredString(active.nodeId, 'activation node is missing'),
    };
  }
  const nodeId = requestedNodeId !== undefined && requestedNodeId.length > 0
    ? requestedNodeId
    : requiredString(state.currentNodeId, 'prompt preview node is missing');
  for (let index = activations.length - 1; index >= 0; index -= 1) {
    const activation = activations[index];
    if (activation?.nodeId === nodeId) {
      return {
        activationId: requiredString(
          activation.id,
          'historical activation ID is missing',
        ),
        nodeId,
      };
    }
  }
  throw new Error(`prompt preview activation is missing for node ${nodeId}`);
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(message);
  return value;
}

export function createBackgroundRunStarter(input: {
  readonly execute: (command: JsonRecord) => Promise<unknown>;
  readonly onError: (error: unknown, runId: string) => void;
}) {
  const active = new Map<string, Promise<unknown>>();
  return async (command: JsonRecord): Promise<JsonRecord> => {
    const runId = requiredString(command.runId, 'run ID is required');
    if (!active.has(runId)) {
      const execution = Promise.resolve().then(async () =>
        await input.execute(command));
      active.set(runId, execution);
      void execution.catch((error: unknown) => {
        input.onError(error, runId);
      }).finally(() => {
        if (active.get(runId) === execution) active.delete(runId);
      });
    }
    return { runId, status: 'Running' };
  };
}

interface DesktopControlWorkspace {
  inspect(): Promise<{
    readonly head: string;
    readonly staged: boolean;
    readonly changes: readonly {
      readonly kind: string;
      readonly path: string;
      readonly oldPath?: string;
    }[];
    readonly externalModification?: boolean;
    readonly sensitiveHit?: boolean;
  }>;
}

interface DesktopRoleReview {
  review(input: Readonly<Record<string, unknown>>): Promise<{
    readonly disposition: 'admit' | 'return_to_requester' | 'wait_for_user';
    readonly evidence?: readonly unknown[];
  }>;
}

function collaborationContext(runInput: StoredRunFacts, frameId: string) {
  const run = reduceRunFacts(runInput);
  const state = record(run.state);
  const frame = record(state.activeCollaborationFrame);
  if (frame.id !== frameId) {
    throw new Error('control effect does not match the active collaboration frame');
  }
  const requesterActivationId = requiredString(
    frame.requesterActivationId,
    'collaboration requester activation is missing',
  );
  if (state.activeActivationId !== requesterActivationId) {
    throw new Error('collaboration requester is not the current active activation');
  }
  const requester = run.activations.find(({ id }) => id === requesterActivationId);
  if (requester === undefined) {
    throw new Error('collaboration requester activation fact is missing');
  }
  const currentNodeId = requiredString(
    state.currentNodeId,
    'collaboration current node is missing',
  );
  const revision = record(run.revision);
  const authorization = record(
    record(revision.collaborationByRequester)[currentNodeId],
  );
  const requestedTargetNodeId = requiredString(
    frame.collaboratorNodeId,
    'collaboration target node is missing',
  );
  const request = record(
    record(run.records.collaborationRequestByFrame)[frameId],
  );
  const issue = request.issue;
  if (issue === undefined) {
    throw new Error('structured collaboration issue fact is missing');
  }
  const outcomeByActivation = record(run.records.outcomeByActivation);
  const deliveryByActivation = record(run.records.deliveryByActivation);
  const requiredGatePassed = new Set(
    Array.isArray(run.records.requiredGatePassedActivationIds)
      ? run.records.requiredGatePassedActivationIds.map(String)
      : [],
  );
  const completedMainlineNodeIds = run.activations
    .filter((activation) =>
      activation.role === 'mainline'
      && record(outcomeByActivation[String(activation.id)]).type === 'completed'
      && deliveryByActivation[String(activation.id)] !== undefined
      && requiredGatePassed.has(String(activation.id)))
    .map(({ nodeId }) => String(nodeId));
  const requesterNode = records(revision.nodes)
    .find(({ id }) => id === requester.nodeId);
  if (requesterNode === undefined) {
    throw new Error('frozen requester node is missing');
  }
  return {
    run,
    frame,
    requester,
    currentNodeId,
    authorization,
    requestedTargetNodeId,
    issue,
    completedMainlineNodeIds,
    requesterNode,
  };
}

export function createDesktopControlEffectExecution(dependencies: {
  readonly workspace: DesktopControlWorkspace;
  readonly roleReview?: DesktopRoleReview;
}) {
  return {
    async execute(input: {
      readonly run: StoredRunFacts;
      readonly effect: JsonRecord;
      readonly decision: JsonRecord;
    }): Promise<JsonRecord> {
      const frameId = requiredString(
        input.decision.frameId ?? input.effect.frameId,
        'collaboration control effect frame is missing',
      );
      const context = collaborationContext(input.run, frameId);
      if (input.decision.type === 'request_collaboration_check') {
        return await orchestrateCollaborationHardCheck({
          workspace: dependencies.workspace,
        }, {
          frameId,
          requester: {
            nodeId: requiredString(
              context.requester.nodeId,
              'collaboration requester node is missing',
            ),
            role: context.requester.role === 'collaborator'
              ? 'collaborator'
              : 'mainline',
          },
          currentNodeId: context.currentNodeId,
          authorizedTarget: {
            requesterNodeId: requiredString(
              context.authorization.requesterNodeId,
              'frozen collaboration requester is missing',
            ),
            collaboratorNodeId: requiredString(
              context.authorization.collaboratorNodeId,
              'frozen collaboration target is missing',
            ),
            maxRounds: Number(context.authorization.maxRounds),
            onLimit: context.authorization.onLimit === 'fail'
              ? 'fail'
              : 'wait_for_user',
            ...(typeof context.authorization.roleReviewPolicyId === 'string'
              ? {
                  roleReviewPolicyId:
                    context.authorization.roleReviewPolicyId,
                }
              : {}),
          },
          requestedTargetNodeId: context.requestedTargetNodeId,
          completedMainlineNodeIds: context.completedMainlineNodeIds,
          nextRound: Number(context.frame.round),
          issue: context.issue,
          startHead: requiredString(
            context.requester.startHead,
            'collaboration requester start HEAD is missing',
          ),
          writeScope: Array.isArray(context.requesterNode.writeScope)
            ? context.requesterNode.writeScope.map(String)
            : [],
        });
      }
      if (input.decision.type === 'request_role_review') {
        const passed = Array.isArray(
          context.run.records.hardCheckPassedFrameIds,
        )
          && context.run.records.hardCheckPassedFrameIds
            .map(String)
            .includes(frameId);
        if (!passed) {
          throw new Error('role review requires a passed hard-check fact');
        }
        const checkpoint = record(
          record(context.run.records.checkpointByFrame)[frameId],
        );
        return await orchestrateCollaborationAdmission({
          ...(dependencies.roleReview === undefined
            ? {}
            : { roleReview: dependencies.roleReview }),
        }, {
          frameId,
          hardCheck: {
            schemaVersion: '1',
            frameId,
            hardCheck: 'passed',
          },
          checkpointCommit: requiredString(
            checkpoint.commit,
            'role review requires the scheduler checkpoint commit',
          ),
          requesterNodeId: context.currentNodeId,
          collaboratorNodeId: context.requestedTargetNodeId,
          roleReviewPolicyId: requiredString(
            context.frame.roleReviewPolicyId
              ?? context.authorization.roleReviewPolicyId,
            'role review policy is missing',
          ),
          issue: context.issue,
        });
      }
      throw new Error('unsupported Desktop control effect decision');
    },
  };
}

export function resolveDesktopExecutionEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, string>> {
  const names = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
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
      const value = source[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

const environment = resolveDesktopExecutionEnvironment;

const completeCapabilities = (cliVersion: string) => ({
  executable: true,
  cliVersion,
  authenticated: true as const,
  structuredOutput: true,
  sessionStart: true,
  sessionResume: true,
  readOnlyStart: true,
  readOnlyResume: true,
  workspaceWriterStart: true,
  workspaceWriterResume: true,
  resumePreservesToolProfile: true,
  processGroupCancellation: true,
});

function modelConfig(modelConfigId: string) {
  const claude = modelConfigId === 'model:claude'
    || modelConfigId === 'model:claude-primary';
  const codex = modelConfigId === 'model:fixture'
    || modelConfigId === 'model:codex'
    || modelConfigId === 'model:codex-primary'
    || modelConfigId === 'model:fake-cli';
  if (!claude && !codex) return undefined;
  return claude
    ? {
        id: modelConfigId,
        adapterKind: 'claude_code' as const,
        executable: 'claude',
        model: 'sonnet',
        timeoutMs: 30 * 60 * 1000,
        environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'],
        toolProfile: 'workspace_writer' as const,
        adapterOptions: {
          kind: 'claude_code',
          permissionMode: 'accept_edits',
          safeMode: true,
          transport: 'claude_pty',
        },
      }
    : {
        id: modelConfigId,
        adapterKind: 'codex' as const,
        executable: 'codex',
        model: 'gpt-5.4',
        timeoutMs: 30 * 60 * 1000,
        environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'],
        toolProfile: 'workspace_writer' as const,
        adapterOptions: {
          kind: 'codex',
          approvalPolicy: 'never',
          sandboxMode: 'workspace_write',
          ignoreUserConfig: true,
          ignoreRepositoryRules: true,
        },
      };
}

export function createDesktopRunPromptInput(input: {
  readonly run: JsonRecord;
  readonly activationId: string;
  readonly executorId: string;
  readonly currentHead?: string;
  readonly mode?: 'full' | 'resume_delta';
  readonly fromRecordSequence?: number;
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
  const mode = input.mode ?? 'full';
  const full = {
    mode,
    criticalConstraints: {
      role: String(activation?.role ?? 'mainline'),
      writeScope,
      currentTask: nodeId,
      worktreeRealpath: requiredString(
        workspace.worktreeRealpath,
        'run worktree is missing',
      ),
      currentHead: input.currentHead ?? requiredString(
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
      resultProtocol: [
        'Return exactly one schema-valid NodeOutcome.',
        'Never stage, commit, change HEAD, or create a worktree.',
        'When type is completed and the workspace contains file changes, include a CommitProposal with schemaVersion, subject, and expectedPaths exactly matching the real diff.',
        'A completed outcome with no file changes may omit CommitProposal.',
        'A collaboration_requested outcome must not include CommitProposal.',
      ].join('\n'),
    },
    contextManifest: [],
    toRecordSequence: Array.isArray(input.run.audit)
      ? input.run.audit.length
      : 0,
    ...(input.fromRecordSequence === undefined
      ? {}
      : { fromRecordSequence: input.fromRecordSequence }),
  };
  return full;
}

const promptSectionNames = [
  'executor',
  'node',
  'runInput',
  'context',
  'predecessorOutput',
  'collaborationInput',
  'workspace',
  'resultProtocol',
] as const;

const promptSectionSources = {
  executor: 'frozen_catalog',
  node: 'frozen_revision',
  runInput: 'run_snapshot',
  context: 'run_snapshot',
  predecessorOutput: 'derived_fact',
  collaborationInput: 'derived_fact',
  workspace: 'live_workspace',
  resultProtocol: 'frozen_catalog',
} as const;

function projectPromptPreview(
  prompt: ReturnType<typeof assemblePrompt>,
  currentHead: string,
  configHash: string,
) {
  const blocks = prompt.text.split(/\n\n(?=## )/u);
  return Object.freeze({
    ...prompt,
    currentHead,
    configHash,
    sections: promptSectionNames.map((name, index) => Object.freeze({
      name,
      source: promptSectionSources[name],
      text: blocks[index]?.replace(/^## [^\n]+\n/u, '') ?? '',
    })),
  });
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
  const runProbe = async (spec: {
    readonly executable: string;
    readonly args: string[];
  }) => {
    const { stdout, stderr } = await execute(
      spec.executable,
      spec.args,
      { env: { ...process.env, ...environment() } },
    );
    return { exitCode: 0, stdout, stderr };
  };
  const codexAdapter = CodexCliAdapter({ runProbe });
  const claudeAdapter = ClaudeCliAdapter({ runProbe });
  const executionCatalog = {
    async getModelConfig(modelConfigId: string) {
      return structuredClone(modelConfig(modelConfigId));
    },
  };
  const adapterRegistry = {
    get(adapterKind: string) {
      const adapter = adapterKind === 'codex'
        ? codexAdapter
        : adapterKind === 'claude_code'
          ? claudeAdapter
          : undefined;
      if (adapter === undefined) return undefined;
      if (
        process.env.M4_PRODUCTION_FIXTURE_ENV === '1'
        && adapterKind === 'codex'
      ) {
        return {
          ...adapter,
          async probe() {
            return completeCapabilities('0.143.0');
          },
        };
      }
      return adapter;
    },
  };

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
    readonly commandExecution: ProcessCommandExecutionAdapter;
  }) => createProductionRunEffectExecutor({
    workspace: input.workspace,
    validationWorkspace: {
      async prepare({ effectId, commit }) {
        const worktreeRealpath = join(
          validationRoot,
          effectId.replaceAll(/[^a-zA-Z0-9._-]/gu, '_'),
        );
        await execute('git', [
          'worktree', 'add', '--detach', worktreeRealpath, commit,
        ], {
          cwd: input.workspace.options.repository,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            GIT_TERMINAL_PROMPT: '0',
          },
        });
        return { worktreeRealpath, commit };
      },
      async cleanup({ worktreeRealpath }) {
        await execute('git', [
          'worktree', 'remove', '--force', worktreeRealpath,
        ], {
          cwd: input.workspace.options.repository,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            GIT_TERMINAL_PROMPT: '0',
          },
        });
      },
    },
    gateExecution: input.gateExecution,
    dualBaselineGateExecution: {
      async execute(command) {
        return await executeDualBaselineGate({
          workspace: {
            async currentHead() {
              return (await input.workspace.inspect()).head;
            },
          },
          gateExecution: input.gateExecution,
          onPassed: () => undefined,
        }, command as never);
      },
    },
    bootstrapExecution: {
      async execute(command) {
        const value = record(command);
        const run = record(value.run);
        const snapshot = record(run.snapshot);
        const definitions = record(snapshot.bootstrapDefinitions);
        const definitionId = requiredString(
          value.bootstrapDefinitionId ?? snapshot.bootstrapDefinitionId,
          'workspace bootstrap definition ID is missing',
        );
        const definition = record(definitions[definitionId]);
        const target = value.target === 'validation_worktree'
          ? 'validation_worktree'
          : 'run_worktree';
        const frozenWorkspace = record(snapshot.workspace);
        const worktreeRealpath = target === 'run_worktree'
          ? requiredString(
              frozenWorkspace.worktreeRealpath,
              'run bootstrap worktree is missing',
            )
          : requiredString(
              value.worktreeRealpath,
              'validation bootstrap worktree is missing',
            );
        return record(await executeWorkspaceBootstrap({
          bootstrapExecution: {
            async execute(spec) {
              const processSpec = record(spec);
              const environment = Object.fromEntries(
                Object.entries(record(processSpec.env)).flatMap(([name, entry]) =>
                  typeof entry === 'string' ? [[name, entry]] : []),
              );
              const outcome = await superviseProcess({
                executable: requiredString(
                  processSpec.executable,
                  'bootstrap executable is missing',
                ),
                args: Array.isArray(processSpec.args)
                  ? processSpec.args.map(String)
                  : [],
                cwd: requiredString(processSpec.cwd, 'bootstrap cwd is missing'),
                env: environment,
                stdin: '',
                transport: 'pipe',
                timeoutMs: Number(processSpec.timeoutMs),
              }, { onEvent: () => undefined });
              return { ...outcome, evidence: [] };
            },
          },
          onPassed: () => undefined,
        }, {
          schemaVersion: '1',
          effectId: requiredString(value.effectId, 'bootstrap effect ID is missing'),
          definition,
          definitionHash: requiredString(
            definition.configHash,
            'bootstrap definition hash is missing',
          ),
          target,
          worktreeRealpath,
          worktreeRealpathHash: `sha256:${createHash('sha256')
            .update(worktreeRealpath).digest('hex')}`,
          commit: requiredString(
            value.commit ?? value.deliveryCommit,
            'bootstrap commit is missing',
          ),
          environment: resolveDesktopExecutionEnvironment(),
        }));
      },
    },
    commandExecution: input.commandExecution,
    controlEffectExecution: createDesktopControlEffectExecution({
      workspace: input.workspace,
    }),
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
      const adapterKind = adapterKindFromFrozenConfig(executionConfig);
      const cli = adapterKind === 'claude_code' ? 'claude' : 'codex';
      const adapter = adapterKind === 'claude_code'
        ? ClaudeCliAdapter()
        : CodexCliAdapter();
      const attempt = records(run.attempts)
        .find(({ id }) => id === effect.attemptId);
      const inspected = await input.workspace.inspect();
      const full = createDesktopRunPromptInput({
        run: runRecord,
        activationId,
        executorId,
        currentHead: inspected.head,
      });
      const storedSession = record(await runStore.getSession(run.runId, executorId));
      const fromRecordSequence = storedSession.lastSeenRecordSequence;
      const storedHead = storedSession.lastSeenHead;
      let provenAdvanceFromHead: string | undefined;
      if (
        typeof storedHead === 'string'
        && storedHead !== inspected.head
      ) {
        try {
          await execute('git', [
            'merge-base',
            '--is-ancestor',
            storedHead,
            inspected.head,
          ], {
            cwd: requiredString(
              record(record(run.snapshot).workspace).worktreeRealpath,
              'run worktree is missing',
            ),
          });
          provenAdvanceFromHead = storedHead;
        } catch {
          // A non-ancestor HEAD must force a fresh session.
        }
      }
      const resumeDelta = typeof fromRecordSequence === 'number'
        && Number.isSafeInteger(fromRecordSequence)
        ? createDesktopRunPromptInput({
            run: runRecord,
            activationId,
            executorId,
            currentHead: inspected.head,
            mode: 'resume_delta',
            fromRecordSequence,
          })
        : undefined;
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
          prompt: {
            full,
            ...(resumeDelta === undefined ? {} : { resumeDelta }),
            ...(provenAdvanceFromHead === undefined
              ? {}
              : { provenAdvanceFromHead }),
          },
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
      const runCommand = new ProcessCommandExecutionAdapter();
      return await createEffectExecutor({
        workspace: runWorkspace,
        gateExecution: runGate,
        commandExecution: runCommand,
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
    executionCatalog,
    adapterRegistry,
    effectExecutor,
    processCancellation: processController,
    decisionStore: runStore,
    utilityOwnerId,
    idGenerator: () => `desktop:${randomUUID()}`,
    clock: () => new Date(),
  });

  async function assertRunExecutionReady(runId: string): Promise<void> {
    const run = await runStore.getRun(runId);
    if (run === undefined) throw new Error('run not found');
    const executionConfigs = record(record(run.snapshot).executionConfigs);
    for (const [executorId, value] of Object.entries(executionConfigs)) {
      const config = record(value);
      const adapterKind = adapterKindFromFrozenConfig(config);
      const adapter = adapterRegistry.get(adapterKind);
      if (adapter === undefined) {
        throw new Error(`EXECUTOR_UNAVAILABLE: ${executorId} adapter is unavailable`);
      }
      const capabilities = await adapter.probe({
        executable: requiredString(
          config.executable,
          `frozen executable is missing for ${executorId}`,
        ),
      });
      if (capabilities.authenticated !== true) {
        throw new Error(
          `EXECUTOR_AUTHENTICATION_REQUIRED: ${executorId} is not authenticated`,
        );
      }
    }
  }

  const startRunInBackground = createBackgroundRunStarter({
    execute: async (command) => await commandService.startRun(command as never),
    onError: (error, runId) => {
      console.error(
        `Desktop background run ${runId} failed:`,
        error instanceof Error ? error.message : String(error),
      );
    },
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
        const existing = await revisionStore.getByHash(validation.contentHash);
        if (existing !== undefined) return existing;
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
        const project = record(command.project);
        const baselineCommit = typeof project.baselineCommit === 'string'
          && project.baselineCommit.length > 0
          ? project.baselineCommit
          : (await execute('git', ['rev-parse', 'HEAD'], {
              cwd: requiredString(
                project.rootRealpath,
                'project repository realpath is required',
              ),
            })).stdout.trim();
        return await commandService.prepareRun({
          ...command,
          project: { ...project, baselineCommit },
          schemaVersion: '1',
          utilityOwnerId,
          revisionContentHash: revision.contentHash,
        });
      },
      // startRun preflight: assertRunExecutionReady before any process effect.
      start: async (value) => {
        const runId = requiredString(record(value).runId, 'run ID is required');
        await assertRunExecutionReady(runId);
        return await startRunInBackground(record(value));
      },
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
        const target = resolvePromptPreviewTarget(
          run as unknown as JsonRecord,
          typeof command.nodeId === 'string' ? command.nodeId : undefined,
        );
        const activationId = target.activationId;
        const node = records(record(record(run.snapshot).definition).nodes)
          .find(({ id }) => id === target.nodeId);
        const executorId = requiredString(node?.executorId, 'executor ID is missing');
        const snapshot = record(run.snapshot);
        const project = record(snapshot.project);
        const frozenWorkspace = record(snapshot.workspace);
        const runWorkspace = new GitWorkspaceAdapter({
          repository: requiredString(
            project.rootRealpath,
            'frozen project repository is missing',
          ),
          managedRoot: worktreesRoot,
          worktreeRealpath: requiredString(
            frozenWorkspace.worktreeRealpath,
            'frozen run worktree is missing',
          ),
        });
        const currentHead = (await runWorkspace.inspect()).head;
        const full = assemblePrompt(createDesktopRunPromptInput({
          run: run as unknown as JsonRecord,
          activationId,
          executorId,
          currentHead,
        }));
        const executionConfig = record(record(snapshot.executionConfigs)[executorId]);
        const configHash = typeof executionConfig.configHash === 'string'
          ? executionConfig.configHash
          : canonicalHash(executionConfig, '1');
        const session = record(await runStore.getSession(run.runId, executorId));
        const generation = Number(
          records(run.attempts).find(({ activationId: id }) => id === activationId)
            ?.number ?? 1,
        );
        const fromRecordSequence = session.lastSeenRecordSequence;
        if (
          typeof fromRecordSequence !== 'number'
          || !Number.isSafeInteger(fromRecordSequence)
        ) {
          return projectPromptPreview(full, currentHead, configHash);
        }
        const resumeDelta = assemblePrompt(createDesktopRunPromptInput({
          run: run as unknown as JsonRecord,
          activationId,
          executorId,
          currentHead,
          mode: 'resume_delta',
          fromRecordSequence,
        }));
        const selected = selectSessionPrompt({
          session: session as never,
          current: {
            generation,
            basePromptHash: full.promptHash,
            baseIdentityHash: full.baseIdentityHash,
            contextManifestHash: full.contextManifestHash,
            fromRecordSequence,
            head: currentHead,
          },
          full,
          resumeDelta,
        });
        return projectPromptPreview(selected, currentHead, configHash);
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
