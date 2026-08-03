import type { GateResult } from '@my-workflow/contracts';

import { deliverWorkspaceBoundary, executeGate } from '../workspace/workspace-delivery.js';

interface ReturnCommand {
  readonly runId: string;
  readonly frame: {
    readonly id: string;
    readonly round: number;
    readonly requesterNodeId: string;
    readonly requesterActivationId: string;
    readonly collaboratorNodeId: string;
  };
  readonly currentNodeId: string;
  readonly requesterWorkspace: {
    readonly activationStartHead: string;
    readonly checkpointCommit: string;
  };
  readonly collaborator: {
    readonly activationId: string;
    readonly startHead: string;
    readonly writeScope: readonly string[];
    readonly output: {
      readonly summary: string;
      readonly data: Readonly<Record<string, unknown>>;
    };
  };
  readonly deliveryEffectId: string;
  readonly gateEffectId: string;
  readonly definitionContentHash: string;
  readonly gate: Readonly<Record<string, unknown>>;
}

interface ReturnDependencies {
  readonly workspace: {
    inspect(): Promise<{
      readonly head: string;
      readonly staged: boolean;
      readonly changes: readonly {
        readonly kind: string;
        readonly path: string;
        readonly oldPath?: string;
      }[];
    }>;
    createCommit(input: {
      readonly message: string;
      readonly expectedParent: string;
      readonly expectedPaths: readonly string[];
    }): Promise<string>;
  };
  readonly gateExecution: {
    execute(input: Readonly<Record<string, unknown>>): Promise<GateResult>;
  };
  readonly runStore: {
    appendCollaborationFact(fact: unknown): Promise<void>;
  };
  readonly idGenerator: (kind: 'activation' | 'attempt') => string;
}

export async function orchestrateCollaborationReturn(
  dependencies: ReturnDependencies,
  command: ReturnCommand,
) {
  if (command.frame.requesterNodeId !== command.currentNodeId) {
    throw new Error('collaboration frame requester must remain the current node');
  }
  const deliveryBoundary = await deliverWorkspaceBoundary({
    workspace: dependencies.workspace,
  }, {
    kind: 'collaboration_delivery',
    startHead: command.collaborator.startHead,
    writeScope: command.collaborator.writeScope,
    ownership: {
      runId: command.runId,
      activationId: command.collaborator.activationId,
      effectId: command.deliveryEffectId,
    },
  });
  const pendingDelivery = {
    type: 'collaboration_delivery',
    frameId: command.frame.id,
    activationId: command.collaborator.activationId,
    commit: deliveryBoundary.commit,
    changed: deliveryBoundary.changed,
    requiredGatesPassed: false,
    currentNodeId: command.currentNodeId,
  } as const;
  await dependencies.runStore.appendCollaborationFact(pendingDelivery);

  const gateResult = await executeGate({
    gateExecution: {
      execute: async (input) => await dependencies.gateExecution.execute(input),
    },
    onPassed: () => undefined,
  }, {
    gate: command.gate,
    commit: deliveryBoundary.commit,
    currentHead: deliveryBoundary.commit,
    definitionContentHash: command.definitionContentHash,
    effectId: command.gateEffectId,
  });
  await dependencies.runStore.appendCollaborationFact({
    type: 'collaboration_gate',
    frameId: command.frame.id,
    commit: deliveryBoundary.commit,
    status: gateResult.status,
    currentNodeId: command.currentNodeId,
    gateResult,
  });
  if (gateResult.status !== 'passed') {
    throw new Error('required collaboration delivery gate did not pass');
  }

  const returnedActivationId = dependencies.idGenerator('activation');
  const returnedAttemptId = dependencies.idGenerator('attempt');
  const collaborationDelivery = {
    frameId: command.frame.id,
    activationId: command.collaborator.activationId,
    commit: deliveryBoundary.commit,
    requiredGatesPassed: true,
  } as const;
  const returnedActivation = {
    id: returnedActivationId,
    nodeId: command.currentNodeId,
    role: 'mainline',
    cause: 'collaboration_return',
    collaborationFrameId: command.frame.id,
    startHead: deliveryBoundary.commit,
  } as const;
  const returnedAttempt = {
    id: returnedAttemptId,
    activationId: returnedActivationId,
    number: 1,
    status: 'running',
  } as const;
  const returnContext = {
    requesterActivationStartHead:
      command.requesterWorkspace.activationStartHead,
    requesterCheckpointCommit:
      command.requesterWorkspace.checkpointCommit,
    collaboratorDeliveryCommit: deliveryBoundary.commit,
    collaboratorOutput: structuredClone(command.collaborator.output),
  };
  await dependencies.runStore.appendCollaborationFact({
    type: 'collaboration_return',
    frameId: command.frame.id,
    currentNodeId: command.currentNodeId,
    collaborationDelivery,
    returnedActivation,
    returnedAttempt,
    returnContext,
  });

  return {
    currentNodeId: command.currentNodeId,
    activeCollaborationFrame: null,
    collaborationDelivery,
    returnedActivation,
    returnedAttempt,
    returnContext,
  };
}
