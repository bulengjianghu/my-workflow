export const workflowRevision = {
  id: 'revision-1',
  contentHash: `sha256:${'a'.repeat(64)}`,
  linearOrder: ['test', 'implementation'],
  nextNodeById: { test: 'implementation', implementation: null },
  collaborationByRequester: {
    implementation: {
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      maxRounds: 2,
      onLimit: 'wait_for_user',
    },
  },
};

export function runningWorkflow() {
  return {
    revision: structuredClone(workflowRevision),
    state: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation-test-1',
      activeCollaborationFrame: null,
      collaborationRounds: {},
      pendingEffect: null,
    },
    activations: [
      {
        id: 'activation-test-1',
        nodeId: 'test',
        role: 'mainline',
        cause: 'flow_start',
        status: 'active',
      },
    ],
    attempts: [
      {
        id: 'attempt-test-1',
        activationId: 'activation-test-1',
        number: 1,
        status: 'running',
      },
    ],
    records: {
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
    },
  };
}

export function withCompletedMainline(options?: {
  readonly delivery?: boolean;
  readonly gate?: boolean;
  readonly current?: 'test' | 'implementation';
}) {
  const run = runningWorkflow();
  const current = options?.current ?? 'test';
  run.state.currentNodeId = current;
  run.state.activeActivationId =
    current === 'test' ? 'activation-test-1' : 'activation-implementation-1';
  if (current === 'implementation') {
    run.activations.push({
      id: 'activation-implementation-1',
      nodeId: 'implementation',
      role: 'mainline',
      cause: 'flow_next',
      status: 'active',
    });
    run.attempts.push({
      id: 'attempt-implementation-1',
      activationId: 'activation-implementation-1',
      number: 1,
      status: 'running',
    });
  }
  const activationId = run.state.activeActivationId;
  run.records.outcomeByActivation[activationId] = {
    schemaVersion: '1',
    type: 'completed',
    output: { summary: 'done', data: {} },
  };
  if (options?.delivery) {
    run.records.deliveryByActivation[activationId] = {
      commit: 'b'.repeat(40),
    };
  }
  if (options?.gate) {
    run.records.requiredGatePassedActivationIds.push(activationId);
  }
  return run;
}
