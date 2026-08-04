import { canonicalHash } from '@my-workflow/core';
import {
  definitionRevisionSchema,
  runSnapshotSchema,
} from '@my-workflow/contracts';
import { resolveExecutionConfigs } from '../execution/resolve-execution-config.js';
import type {
  AdapterRegistry,
  ExecutionConfigCatalog,
} from '../orchestration/ports.js';

type JsonRecord = Readonly<Record<string, unknown>>;

interface PrepareRunDependencies {
  readonly revisionReader: {
    getById(id: string): Promise<JsonRecord | undefined>;
    getByHash(hash: string): Promise<JsonRecord | undefined>;
  };
  readonly referenceValidator: {
    validate(input: {
      readonly revision: JsonRecord;
      readonly command: PrepareRunCommand;
    }): Promise<{ readonly valid: boolean; readonly message?: string }>;
  };
  readonly workspace: {
    createRunWorkspace(input: JsonRecord): Promise<{
      readonly branch: string;
      readonly worktreeRealpath: string;
      readonly baselineCommit: string;
    }>;
  };
  readonly executionCatalog?: ExecutionConfigCatalog;
  readonly adapterRegistry?: AdapterRegistry;
  readonly runStore: {
    claimCommand(input: {
      readonly commandId: string;
      readonly requestHash: string;
    }): Promise<
      | {
          readonly disposition: 'execute';
          readonly effectId: string;
          readonly runId?: string;
        }
      | { readonly disposition: 'replay'; readonly result: unknown }
      | { readonly disposition: 'wait'; readonly result: Promise<unknown> }
    >;
    getCommandResult(commandId: string, requestHash?: string): Promise<unknown>;
    createRun(input: JsonRecord): Promise<unknown>;
    completeCommand(input: {
      readonly commandId: string;
      readonly result: unknown;
    }): Promise<void>;
    failCommand?(input: { readonly commandId: string }): Promise<void>;
    recordCommandRunId?(input: {
      readonly commandId: string;
      readonly runId: string;
    }): Promise<void>;
  };
  readonly idGenerator: () => string;
  readonly clock: () => Date;
}

interface PrepareRunCommand {
  readonly schemaVersion?: '1';
  readonly idempotencyKey: string;
  readonly utilityOwnerId?: string;
  readonly revisionId: string;
  readonly revisionContentHash: string;
  readonly project: {
    readonly id: string;
    readonly rootRealpath: string;
    readonly baselineCommit: string;
  };
  readonly executionConfigs: Readonly<Record<string, JsonRecord>>;
  readonly inputs: Readonly<Record<string, string>>;
  readonly context: readonly JsonRecord[];
  readonly securityPolicyId: string;
  readonly gateDefinitions?: Readonly<Record<string, JsonRecord>>;
  readonly bootstrapDefinitions?: Readonly<Record<string, JsonRecord>>;
  readonly bootstrapDefinitionId?: string;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function branchSegment(runId: string): string {
  const segment = runId.replace(/[^A-Za-z0-9._-]+/gu, '-');
  if (segment.length === 0) throw new Error('run ID cannot form a Git branch name');
  return segment;
}

export async function prepareRun(
  dependencies: PrepareRunDependencies,
  command: PrepareRunCommand,
): Promise<{
  readonly runId: string;
  readonly snapshot: JsonRecord;
  readonly workspace: {
    readonly branch: string;
    readonly worktreeRealpath: string;
    readonly baselineCommit: string;
  };
}> {
  const [revisionById, revisionByHash] = await Promise.all([
    dependencies.revisionReader.getById(command.revisionId),
    dependencies.revisionReader.getByHash(command.revisionContentHash),
  ]);
  if (
    revisionById === undefined
    || revisionByHash === undefined
    || revisionById.id !== command.revisionId
    || revisionById.contentHash !== command.revisionContentHash
    || revisionByHash.id !== command.revisionId
  ) {
    throw new Error('revision ID/hash mismatch');
  }

  const parsedRevision = definitionRevisionSchema.safeParse(revisionById);
  if (!parsedRevision.success) throw new Error('DefinitionRevision schema validation failed');
  const revision = structuredClone(parsedRevision.data);
  const validation = await dependencies.referenceValidator.validate({
    revision,
    command: structuredClone(command),
  });
  if (!validation.valid) {
    throw new Error(validation.message ?? 'external reference validation failed');
  }
  const executionConfigs =
    dependencies.executionCatalog === undefined
    || dependencies.adapterRegistry === undefined
      ? structuredClone(command.executionConfigs)
      : await resolveExecutionConfigs({
          revision,
          requestedConfigs: command.executionConfigs,
          executionCatalog: dependencies.executionCatalog,
          adapterRegistry: dependencies.adapterRegistry,
        });

  const requestHash = canonicalHash(command, '1');
  const claim = await dependencies.runStore.claimCommand({
    commandId: command.idempotencyKey,
    requestHash,
  });
  if (claim.disposition === 'replay') {
    return deepFreeze(structuredClone(claim.result)) as Awaited<
      ReturnType<typeof prepareRun>
    >;
  }
  if (claim.disposition === 'wait') {
    const completedResult = await dependencies.runStore.getCommandResult(
      command.idempotencyKey,
      requestHash,
    );
    if (completedResult !== undefined) {
      return deepFreeze(structuredClone(completedResult)) as Awaited<
        ReturnType<typeof prepareRun>
      >;
    }
    return deepFreeze(structuredClone(await claim.result)) as Awaited<
      ReturnType<typeof prepareRun>
    >;
  }

  let persistedResult: unknown;
  try {
    const runId = claim.runId ?? dependencies.idGenerator();
    await dependencies.runStore.recordCommandRunId?.({
      commandId: command.idempotencyKey,
      runId,
    });
    const snapshotBody = {
    schemaVersion: '1',
    id: `snapshot:${runId}`,
    createdAt: dependencies.clock().toISOString(),
    definitionRevisionId: command.revisionId,
    definitionContentHash: command.revisionContentHash,
    definition: revision,
    project: structuredClone(command.project),
    executionConfigs: structuredClone(executionConfigs),
    inputs: structuredClone(command.inputs),
    context: structuredClone(command.context),
    securityPolicyId: command.securityPolicyId,
    ...(command.gateDefinitions === undefined
      ? {}
      : { gateDefinitions: structuredClone(command.gateDefinitions) }),
    ...(command.bootstrapDefinitions === undefined
      ? {}
      : { bootstrapDefinitions: structuredClone(command.bootstrapDefinitions) }),
    ...(command.bootstrapDefinitionId === undefined
      ? {}
      : { bootstrapDefinitionId: command.bootstrapDefinitionId }),
  };
    const snapshotBeforeWorkspace = deepFreeze({
      ...snapshotBody,
      contentHash: canonicalHash(snapshotBody, '1'),
    });
    const snapshotValidation = runSnapshotSchema.safeParse(snapshotBeforeWorkspace);
    if (!snapshotValidation.success) throw new Error('RunSnapshot schema validation failed');
    const workspace = await dependencies.workspace.createRunWorkspace({
      effectId: claim.effectId,
      runId,
      branch: `my-workflow/${branchSegment(runId)}`,
      baselineCommit: command.project.baselineCommit,
      repositoryRealpath: command.project.rootRealpath,
    });
    if (workspace.baselineCommit !== command.project.baselineCommit) {
      throw new Error('workspace baseline does not match the frozen project baseline');
    }
    const finalSnapshotBody = {
      ...snapshotBody,
      workspace: structuredClone(workspace),
      ...(command.utilityOwnerId === undefined
        ? {}
        : { utilityOwnerId: command.utilityOwnerId }),
    };
    const snapshot = deepFreeze({
      ...finalSnapshotBody,
      contentHash: canonicalHash(finalSnapshotBody, '1'),
    });
    if (!runSnapshotSchema.safeParse(snapshot).success) {
      throw new Error('RunSnapshot schema validation failed after workspace preparation');
    }
    const firstNodeId = revision.linearOrder[0];
    if (typeof firstNodeId !== 'string') {
      throw new Error('DefinitionRevision requires a first linear node');
    }
    const activationId = `activation:${runId}:1`;
    const attemptId = `attempt:${runId}:1`;
    const activation = {
      id: activationId,
      nodeId: firstNodeId,
      role: 'mainline',
      cause: 'flow_start',
      startHead: workspace.baselineCommit,
      status: 'active',
    };
    const attempt = {
      id: attemptId,
      activationId,
      number: 1,
      status: 'running',
    };
    const records = {
      outcomeByActivation: {},
      retryApprovedActivationIds: [],
      restoredActivationIds: [],
      deliveryByActivation: {},
      requiredGatePassedActivationIds: [],
      collaborationRequestByFrame: {},
      hardCheckPassedFrameIds: [],
      checkpointByFrame: {},
      roleReviewByFrame: {},
      admissionByFrame: {},
      collaborationDeliveryByFrame: {},
      decisionPoints: {},
      decisionResponses: [],
      openDecisionPoint: null,
      activeProcess: null,
      cancellationRequested: false,
    };
    const result = deepFreeze({ runId, snapshot, workspace: structuredClone(workspace) });
    await dependencies.runStore.createRun({
      commandId: command.idempotencyKey,
      runId,
      snapshot,
      state: {
        status: 'Running',
        currentNodeId: firstNodeId,
        activeActivationId: activationId,
        activeCollaborationFrame: null,
        collaborationRounds: {},
        pendingEffect: null,
      },
      audit: {
        sequence: 1,
        type: 'RunPrepared',
        activation,
        attempt,
      },
      workspace,
      activations: [activation],
      attempts: [attempt],
      records,
      ...(command.utilityOwnerId === undefined
        ? {}
        : { utilityOwnerId: command.utilityOwnerId }),
      commandResult: result,
    });
    persistedResult = result;
    await dependencies.runStore.completeCommand({
      commandId: command.idempotencyKey,
      result,
    });
    return result;
  } catch (error) {
    if (persistedResult !== undefined) {
      try {
        await dependencies.runStore.completeCommand({
          commandId: command.idempotencyKey,
          result: persistedResult,
        });
      } catch {
        // The durable RunStore result is authoritative on the next reconciliation.
      }
      throw error;
    }
    await dependencies.runStore.failCommand?.({
      commandId: command.idempotencyKey,
    });
    throw error;
  }
}
