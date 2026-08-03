import { assemblePrompt, type PromptPayload } from './prompt-assembler.js';

type JsonRecord = Readonly<Record<string, unknown>>;

interface ProjectInput {
  readonly runId: string;
  readonly executorId: string;
  readonly mode: 'full' | 'resume_delta';
  readonly fromRecordSequence?: number;
  readonly toRecordSequence: number;
  readonly role: {
    readonly role: string;
    readonly writeScope: readonly string[];
  };
  readonly node: {
    readonly id: string;
    readonly currentTask: string;
    readonly inputIds: readonly string[];
  };
  readonly resultProtocol: {
    readonly schemaVersion: string;
    readonly outcome: string;
  };
  readonly worktreeRealpath: string;
  readonly snapshot: JsonRecord;
  readonly runFacts: JsonRecord;
  readonly predecessorActivationId?: string;
  readonly collaborationFrameId?: string;
  readonly requesterNodeId?: string;
  readonly contextManifest: readonly {
    readonly id: string;
    readonly hash: string;
  }[];
}

export interface ProjectedRunPrompt extends PromptPayload {
  readonly currentHead: string;
}

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function json(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export function createRunPromptProjector(dependencies: {
  readonly workspace: {
    inspect(): Promise<{
      readonly head: string;
      readonly staged: boolean;
      readonly changes: readonly unknown[];
    }>;
  };
}) {
  const project = async (input: ProjectInput): Promise<ProjectedRunPrompt> => {
    const inspected = await dependencies.workspace.inspect();
    if (!/^[0-9a-f]{40}$/u.test(inspected.head)) {
      throw new Error('WorkspacePort current HEAD must be a full Git SHA');
    }
    const snapshotInputs = record(input.snapshot.inputs);
    const scopedInputs = Object.fromEntries(
      input.node.inputIds.flatMap((inputId) =>
        snapshotInputs[inputId] === undefined
          ? []
          : [[inputId, structuredClone(snapshotInputs[inputId])]],
      ),
    );
    const outcomes = record(input.runFacts.outcomeByActivation);
    const deliveries = record(input.runFacts.deliveryByActivation);
    const checkpoints = record(input.runFacts.checkpointByFrame);
    const requests = record(input.runFacts.collaborationRequestByFrame);
    const collaborationDeliveries = record(
      input.runFacts.collaborationDeliveryByFrame,
    );
    const progress = record(input.runFacts.requesterProgressByNode);

    const predecessor = input.predecessorActivationId === undefined
      ? {}
      : {
          outcome: outcomes[input.predecessorActivationId],
          delivery: deliveries[input.predecessorActivationId],
        };
    const frameDelivery = input.collaborationFrameId === undefined
      ? {}
      : record(collaborationDeliveries[input.collaborationFrameId]);
    const collaboratorActivationId = frameDelivery.activationId;
    const collaboration = input.collaborationFrameId === undefined
      ? {}
      : {
          issue: requests[input.collaborationFrameId],
          checkpoint: checkpoints[input.collaborationFrameId],
          requesterProgress: input.requesterNodeId === undefined
            ? undefined
            : progress[input.requesterNodeId],
          delivery: Object.keys(frameDelivery).length === 0
            ? frameDelivery
            : { ...frameDelivery, status: 'completed' },
          collaboratorOutcome: typeof collaboratorActivationId === 'string'
            ? outcomes[collaboratorActivationId]
            : undefined,
        };
    const assembled = assemblePrompt({
      mode: input.mode,
      criticalConstraints: {
        role: input.role.role,
        writeScope: input.role.writeScope,
        currentTask: input.node.currentTask,
        worktreeRealpath: input.worktreeRealpath,
        currentHead: inspected.head,
        resultProtocol: input.resultProtocol,
      },
      sections: {
        executor: `EXECUTOR=${input.executorId}`,
        node: `NODE=${json(input.node)}`,
        runInput: `INPUTS=${json(scopedInputs)}`,
        context: `CONTEXT=${json(input.contextManifest)}`,
        predecessorOutput: `PREDECESSOR=${json(predecessor)}`,
        collaborationInput: `COLLABORATION=${json(collaboration)}`,
        workspace: `RUN=${input.runId}`,
        resultProtocol: [
          'The executor must never stage, commit, change HEAD, or create worktrees.',
          'Return exactly one schema-valid NodeOutcome.',
          'CommitProposal and CollaborationIssue are structured data only.',
        ].join('\n'),
      },
      contextManifest: input.contextManifest,
      ...(input.fromRecordSequence === undefined
        ? {}
        : { fromRecordSequence: input.fromRecordSequence }),
      toRecordSequence: input.toRecordSequence,
    });
    return Object.freeze({ ...assembled, currentHead: inspected.head });
  };
  return Object.freeze({
    project,
    preview: async (input: ProjectInput) => await project(input),
    forExecution: async (input: ProjectInput) => await project(input),
  });
}
