import { describe, expect, test } from 'vitest';

import {
  applyWorkflowEvent,
  assertWorkflowInvariants,
  nextSchedulingDecision,
} from '../src/index.js';
import {
  TEST_DELIVERY_COMMIT,
  runningWorkflow,
  withCompletedMainline,
} from './workflow-fixtures.js';

function collaborationWorkflow(options?: {
  readonly review?: boolean;
  readonly admit?: boolean;
}) {
  const run = runningWorkflow();
  run.activations[0]!.status = 'inactive';
  run.attempts[0]!.status = 'completed';
  run.records.outcomeByActivation['activation-test-1'] = {
    schemaVersion: '1',
    type: 'completed',
    output: { summary: 'historical completion', data: {} },
  };
  run.records.deliveryByActivation['activation-test-1'] = {
    commit: 'a'.repeat(40),
  };
  run.records.requiredGatePassedActivationIds.push('activation-test-1');
  run.state.currentNodeId = 'implementation';
  run.state.activeActivationId = 'activation-implementation-1';
  run.activations.push({
    id: 'activation-implementation-1',
    nodeId: 'implementation',
    role: 'mainline',
    cause: 'flow_next',
    status: 'active',
    // Sourced from the delivering predecessor's own delivery commit above.
    startHead: 'a'.repeat(40),
  });
  run.attempts.push({
    id: 'attempt-implementation-1',
    activationId: 'activation-implementation-1',
    number: 1,
    status: 'completed',
  });
  run.state.activeCollaborationFrame = {
    id: 'frame-1',
    requesterActivationId: 'activation-implementation-1',
    requesterNodeId: 'implementation',
    collaboratorNodeId: 'test',
    round: 1,
    ...(options?.review ? { roleReviewPolicyId: 'review:test-role' } : {}),
  };
  run.records.hardCheckPassedFrameIds.push('frame-1');
  run.records.checkpointByFrame['frame-1'] = { commit: 'b'.repeat(40) };
  if (options?.review) {
    run.records.roleReviewByFrame['frame-1'] = { disposition: 'admit' };
  }
  if (options?.admit) {
    run.records.admissionByFrame['frame-1'] = { disposition: 'admit' };
  }
  return run;
}

function collaborationRequestedOutcome() {
  return {
    schemaVersion: '1',
    type: 'collaboration_requested',
    issue: {
      schemaVersion: '1',
      classification: 'test_fixture_defect',
      reproduction: { steps: ['run the failing test'] },
      expected: 'fixture is valid',
      actual: 'fixture fails',
      evidence: [],
      workspace: {
        startHead: 'a'.repeat(40),
        currentHead: 'a'.repeat(40),
      },
      requestedAction: 'repair the fixture',
    },
  };
}

function completedCollaboratorWorkflow() {
  const admitted = collaborationWorkflow({ admit: true });
  const activated = applyWorkflowEvent(admitted, {
    type: 'collaborator_activated',
    frameId: 'frame-1',
    activationId: 'activation-test-collaboration-1',
    attemptId: 'attempt-test-collaboration-1',
  });
  const completed = applyWorkflowEvent(activated, {
    type: 'attempt_completed',
    activationId: 'activation-test-collaboration-1',
  });
  completed.records.outcomeByActivation['activation-test-collaboration-1'] = {
    schemaVersion: '1',
    type: 'completed',
    output: { summary: 'collaboration repair complete', data: {} },
  };
  return completed;
}

function thrownWorkflowCode(action: () => unknown) {
  try {
    action();
    return undefined;
  } catch (error) {
    return (error as Error & { code?: string }).code;
  }
}

describe('S2 Activation startHead provenance', () => {
  test('rejects a flow_start mainline activation missing a startHead fact', () => {
    const run = runningWorkflow();
    expect(run.activations[0]).toHaveProperty('startHead');
    expect(() => assertWorkflowInvariants(run)).not.toThrow();
    delete run.activations[0]!.startHead;
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'ACTIVATION_MISSING_START_HEAD' }),
    );
  });

  test('rejects a flow_start mainline activation whose startHead is not a full 40-hex SHA', () => {
    const run = runningWorkflow();
    expect(() => assertWorkflowInvariants(run)).not.toThrow();
    run.activations[0]!.startHead = 'not-a-sha';
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'ACTIVATION_MISSING_START_HEAD' }),
    );
  });

  test('carries the delivering activation commit as startHead for a flow_next advance', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    const deliveryCommit = run.records.deliveryByActivation['activation-test-1']!.commit;
    const advanced = applyWorkflowEvent(run, {
      type: 'advance',
      from: 'test',
      to: 'implementation',
      activationId: 'activation-implementation-1',
      attemptId: 'attempt-implementation-1',
      startHead: deliveryCommit,
    });
    expect(advanced.activations.at(-1)).toMatchObject({
      cause: 'flow_next',
      startHead: deliveryCommit,
    });
  });

  test('rejects a flow_next advance whose startHead does not match the delivering commit', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
        startHead: 'f'.repeat(40),
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'ACTIVATION_START_HEAD_MISMATCH' }),
    );
  });

  test('carries the collaboration checkpoint commit as startHead for a collaboration_target activation', () => {
    const run = collaborationWorkflow({ admit: true });
    const checkpointCommit = run.records.checkpointByFrame['frame-1']!.commit;
    const activated = applyWorkflowEvent(run, {
      type: 'collaborator_activated',
      frameId: 'frame-1',
      activationId: 'activation-test-collaboration-1',
      attemptId: 'attempt-test-collaboration-1',
      startHead: checkpointCommit,
    });
    expect(activated.activations.at(-1)).toMatchObject({
      cause: 'collaboration_target',
      startHead: checkpointCommit,
    });
  });

  test('rejects a collaboration_target activation whose startHead is not the checkpoint commit', () => {
    const run = collaborationWorkflow({ admit: true });
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaborator_activated',
        frameId: 'frame-1',
        activationId: 'activation-test-collaboration-1',
        attemptId: 'attempt-test-collaboration-1',
        startHead: 'f'.repeat(40),
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'ACTIVATION_START_HEAD_MISMATCH' }),
    );
  });

  test('carries the gated collaboration delivery commit as startHead for a collaboration_return activation', () => {
    const run = completedCollaboratorWorkflow();
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: true,
    };
    const returned = applyWorkflowEvent(run, {
      type: 'returned_to_current',
      frameId: 'frame-1',
      activationId: 'activation-implementation-return-1',
      attemptId: 'attempt-implementation-return-1',
      startHead: 'c'.repeat(40),
    });
    expect(returned.activations.at(-1)).toMatchObject({
      cause: 'collaboration_return',
      startHead: 'c'.repeat(40),
    });
  });

  test('rejects a collaboration_return activation whose startHead is not the gated delivery commit', () => {
    const run = completedCollaboratorWorkflow();
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: true,
    };
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'returned_to_current',
        frameId: 'frame-1',
        activationId: 'activation-implementation-return-1',
        attemptId: 'attempt-implementation-return-1',
        startHead: 'd'.repeat(40),
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'ACTIVATION_START_HEAD_MISMATCH' }),
    );
  });

  test('carries the checkpoint commit as startHead for a collaboration_return activation reached via return_to_requester without a collaborator delivery', () => {
    const run = collaborationWorkflow();
    run.records.admissionByFrame['frame-1'] = { disposition: 'return_to_requester' };
    const checkpointCommit = run.records.checkpointByFrame['frame-1']!.commit;
    const returned = applyWorkflowEvent(run, {
      type: 'returned_to_current',
      frameId: 'frame-1',
      activationId: 'activation-implementation-return-1',
      attemptId: 'attempt-implementation-return-1',
      startHead: checkpointCommit,
    });
    expect(returned.activations.at(-1)).toMatchObject({
      cause: 'collaboration_return',
      startHead: checkpointCommit,
    });
  });

  test('retry reuses the owning Activation startHead rather than accepting a new one', () => {
    const run = runningWorkflow();
    run.revision.failurePolicyByNode = {
      test: { maxAttempts: 2, retryApproval: 'human', onExhausted: 'fail' },
    };
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    run.records.restoredActivationIds.push('activation-test-1');
    const next = applyWorkflowEvent(run, {
      type: 'retry_started',
      activationId: 'activation-test-1',
      attemptId: 'attempt-test-2',
      startHead: 'f'.repeat(40),
    });
    expect(next.activations[0]).toMatchObject({ startHead: 'a'.repeat(40) });
  });
});

describe('M0.3 unique next scheduling decision', () => {
  test.each([
    [
      'pending effect',
      () => {
        const run = runningWorkflow();
        run.state.pendingEffect = {
          schemaVersion: '1',
          id: 'effect-1',
          kind: 'delivery',
          intentHash: `sha256:${'a'.repeat(64)}`,
          createdAtSequence: 1,
        };
        return run;
      },
      { type: 'await_effect', effectId: 'effect-1' },
    ],
    [
      'terminal state',
      () => {
        const run = runningWorkflow();
        run.state.status = 'Completed';
        run.state.activeActivationId = null;
        return run;
      },
      { type: 'finish', status: 'Completed' },
    ],
    [
      'waiting state',
      () => {
        const run = runningWorkflow();
        run.state.status = 'WaitingForUser';
        return run;
      },
      { type: 'wait_for_user' },
    ],
    [
      'approved retry',
      () => {
        const run = runningWorkflow();
        run.attempts[0]!.status = 'failed';
        run.records.retryApprovedActivationIds.push('activation-test-1');
        run.records.restoredActivationIds.push('activation-test-1');
        return run;
      },
      { type: 'start_attempt', activationId: 'activation-test-1' },
    ],
    [
      'completed without delivery',
      () => withCompletedMainline(),
      { type: 'request_delivery', activationId: 'activation-test-1' },
    ],
    [
      'delivered without required gate',
      () => withCompletedMainline({ delivery: true }),
      { type: 'request_gate', activationId: 'activation-test-1' },
    ],
    [
      'delivered and gated with a successor',
      () => withCompletedMainline({ delivery: true, gate: true }),
      { type: 'advance', from: 'test', to: 'implementation' },
    ],
    [
      'last node delivered and gated',
      () => withCompletedMainline({
        current: 'implementation',
        delivery: true,
        gate: true,
      }),
      { type: 'finalize' },
    ],
  ])('returns exactly the documented decision for %s', (_name, arrange, expected) => {
    const run = arrange();
    expect(nextSchedulingDecision(run)).toEqual(expected);
    expect(nextSchedulingDecision(structuredClone(run))).toEqual(expected);
  });

  test('serializes collaboration check, checkpoint, review, and activation', () => {
    const run = withCompletedMainline({
      current: 'implementation',
    });
    run.records.outcomeByActivation['activation-implementation-1'] = {
      schemaVersion: '1',
      type: 'collaboration_requested',
      issue: {
        schemaVersion: '1',
        classification: 'test_fixture_defect',
        reproduction: { steps: ['run test'] },
        expected: 'pass',
        actual: 'fail',
        evidence: [],
        workspace: {
          startHead: 'a'.repeat(40),
          currentHead: 'a'.repeat(40),
        },
        requestedAction: 'repair fixture',
      },
    };
    run.state.activeCollaborationFrame = {
      id: 'frame-1',
      requesterActivationId: 'activation-implementation-1',
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      round: 1,
    };
    run.records.collaborationRequestByFrame['frame-1'] =
      run.records.outcomeByActivation['activation-implementation-1'];

    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_collaboration_check',
      frameId: 'frame-1',
    });
    run.records.hardCheckPassedFrameIds.push('frame-1');
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_checkpoint',
      activationId: 'activation-implementation-1',
      reason: 'collaboration',
    });
    run.records.checkpointByFrame['frame-1'] = { commit: 'b'.repeat(40) };
    run.state.activeCollaborationFrame.roleReviewPolicyId = 'review:test-role';
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_role_review',
      frameId: 'frame-1',
    });
    run.records.roleReviewByFrame['frame-1'] = { disposition: 'admit' };
    run.records.admissionByFrame['frame-1'] = { disposition: 'admit' };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'activate_collaborator',
      frameId: 'frame-1',
    });
  });

  test('returns to current after admission return or collaborator delivery', () => {
    const run = runningWorkflow();
    run.state.currentNodeId = 'implementation';
    run.state.activeCollaborationFrame = {
      id: 'frame-1',
      requesterActivationId: 'activation-implementation-1',
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      round: 1,
    };
    run.records.admissionByFrame['frame-1'] = { disposition: 'return_to_requester' };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'return_to_current',
      frameId: 'frame-1',
    });

    run.records.admissionByFrame['frame-1'] = { disposition: 'admit' };
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'b'.repeat(40),
      requiredGatesPassed: true,
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'return_to_current',
      frameId: 'frame-1',
    });
  });

  test('fails deterministically for a combination with no legal next action', () => {
    const invalid = runningWorkflow();
    invalid.state.activeActivationId = null;
    expect(() => nextSchedulingDecision(invalid)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
    expect(() => nextSchedulingDecision(structuredClone(invalid))).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('requests restore before starting an approved retry', () => {
    const run = runningWorkflow();
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'restore',
      activationId: 'activation-test-1',
    });
  });

  test('waits for the user when collaboration admission requires it', () => {
    const run = runningWorkflow();
    run.state.activeCollaborationFrame = {
      id: 'frame-1',
      requesterActivationId: 'activation-test-1',
      requesterNodeId: 'test',
      collaboratorNodeId: 'test',
      round: 1,
    };
    run.records.hardCheckPassedFrameIds.push('frame-1');
    run.records.checkpointByFrame['frame-1'] = { commit: 'b'.repeat(40) };
    run.records.admissionByFrame['frame-1'] = { disposition: 'wait_for_user' };
    expect(nextSchedulingDecision(run)).toEqual({ type: 'wait_for_user' });
  });

  test('rejects a collaboration frame without a frozen admission decision', () => {
    const run = runningWorkflow();
    run.state.activeCollaborationFrame = {
      id: 'frame-1',
      requesterActivationId: 'activation-test-1',
      requesterNodeId: 'test',
      collaboratorNodeId: 'test',
      round: 1,
    };
    run.records.hardCheckPassedFrameIds.push('frame-1');
    run.records.checkpointByFrame['frame-1'] = { commit: 'b'.repeat(40) };
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('rejects a completed current node without a frozen successor entry', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    delete run.revision.nextNodeById.test;
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('reports the exact gate identity when a frozen required gate has no completion fact', () => {
    const run = withCompletedMainline({ delivery: true });
    run.revision.requiredGateIds = ['review'];
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId: 'activation-test-1',
      gateId: 'review',
      deliveryCommit: TEST_DELIVERY_COMMIT,
    });
  });

  test('rejects a collaboration outcome that has no active frame', () => {
    const run = runningWorkflow();
    run.records.outcomeByActivation['activation-test-1'] = {
      schemaVersion: '1',
      type: 'collaboration_requested',
    };
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });
});

describe('M0.3 state transitions and invariant barriers', () => {
  test('current advances only to its immediate successor and never during collaboration', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
      }),
    ).not.toThrow();
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'test',
        activationId: 'activation-invalid',
        attemptId: 'attempt-invalid',
      }),
    ).toThrowError(expect.objectContaining({ code: 'NON_MONOTONIC_CURRENT' }));
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'ghost',
        activationId: 'activation-invalid',
        attemptId: 'attempt-invalid',
      }),
    ).toThrowError(expect.objectContaining({ code: 'NON_MONOTONIC_CURRENT' }));

    const collaborating = runningWorkflow();
    collaborating.state.activeCollaborationFrame = {
      id: 'frame-1',
      requesterActivationId: 'activation-test-1',
      requesterNodeId: 'test',
      collaboratorNodeId: 'test',
      round: 1,
    };
    expect(() =>
      applyWorkflowEvent(collaborating, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-invalid',
        attemptId: 'attempt-invalid',
      }),
    ).toThrowError(expect.objectContaining({ code: 'COLLABORATION_IN_PROGRESS' }));
  });

  test('retry creates a new Attempt without reopening or overwriting history', () => {
    const run = runningWorkflow();
    run.revision.failurePolicyByNode = {
      test: { maxAttempts: 2, retryApproval: 'human', onExhausted: 'fail' },
    };
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    run.records.restoredActivationIds.push('activation-test-1');
    const next = applyWorkflowEvent(run, {
      type: 'retry_started',
      activationId: 'activation-test-1',
      attemptId: 'attempt-test-2',
    });
    expect(next.attempts).toHaveLength(2);
    expect(next.attempts[0]).toMatchObject({
      id: 'attempt-test-1',
      status: 'failed',
    });
    expect(next.attempts[1]).toMatchObject({
      id: 'attempt-test-2',
      activationId: 'activation-test-1',
      number: 2,
      status: 'running',
    });
    expect(() =>
      applyWorkflowEvent(next, {
        type: 'retry_started',
        activationId: 'activation-test-1',
        attemptId: 'attempt-test-2',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ATTEMPT_ID' }));
  });

  test.each([
    ['approval', (run: ReturnType<typeof runningWorkflow>) => {
      run.records.retryApprovedActivationIds = [];
    }, 'RETRY_NOT_APPROVED'],
    ['restore', (run: ReturnType<typeof runningWorkflow>) => {
      run.records.restoredActivationIds = [];
    }, 'RETRY_NOT_RESTORED'],
  ])('rejects retry without frozen %s fact', (_name, remove, code) => {
    const run = runningWorkflow();
    run.revision.failurePolicyByNode = {
      test: { maxAttempts: 2, retryApproval: 'human', onExhausted: 'fail' },
    };
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    run.records.restoredActivationIds.push('activation-test-1');
    remove(run);
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'retry_started',
        activationId: 'activation-test-1',
        attemptId: 'attempt-test-2',
      }),
    ).toThrowError(expect.objectContaining({ code }));
  });

  test('rejects retry after frozen maxAttempts is exhausted', () => {
    const run = runningWorkflow();
    run.revision.failurePolicyByNode = {
      test: { maxAttempts: 1, retryApproval: 'automatic', onExhausted: 'fail' },
    };
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    run.records.restoredActivationIds.push('activation-test-1');
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'retry_started',
        activationId: 'activation-test-1',
        attemptId: 'attempt-test-2',
      }),
    ).toThrowError(expect.objectContaining({ code: 'RETRY_ATTEMPTS_EXHAUSTED' }));
  });

  test('collaboration target and return each create a fresh Activation', () => {
    const run = collaborationWorkflow({ admit: true });

    const collaborator = applyWorkflowEvent(run, {
      type: 'collaborator_activated',
      frameId: 'frame-1',
      activationId: 'activation-test-collaboration-1',
      attemptId: 'attempt-test-collaboration-1',
    });
    expect(collaborator.state.currentNodeId).toBe('implementation');
    expect(collaborator.state.activeActivationId).toBe(
      'activation-test-collaboration-1',
    );
    expect(collaborator.activations.at(-1)).toMatchObject({
      role: 'collaborator',
      cause: 'collaboration_target',
    });
    collaborator.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: true,
    };

    const returned = applyWorkflowEvent(collaborator, {
      type: 'returned_to_current',
      frameId: 'frame-1',
      activationId: 'activation-implementation-return-1',
      attemptId: 'attempt-implementation-return-1',
    });
    expect(returned.state.currentNodeId).toBe('implementation');
    expect(returned.state.activeCollaborationFrame).toBeNull();
    expect(returned.activations.at(-1)).toMatchObject({
      id: 'activation-implementation-return-1',
      role: 'mainline',
      cause: 'collaboration_return',
    });
    expect(new Set(returned.activations.map(({ id }) => id)).size).toBe(
      returned.activations.length,
    );
  });

  test('rejects nested collaboration from a collaborator', () => {
    const run = runningWorkflow();
    run.activations[0]!.role = 'collaborator';
    run.activations[0]!.cause = 'collaboration_target';
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-1',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(expect.objectContaining({ code: 'NESTED_COLLABORATION' }));
  });

  test('does not create a second effect while one is pending', () => {
    const run = withCompletedMainline();
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_delivery',
      activationId: 'activation-test-1',
    });
    const pending = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-1',
        kind: 'delivery',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    expect(() =>
      applyWorkflowEvent(pending, {
        type: 'effect_started',
        effect: {
          schemaVersion: '1',
          id: 'effect-2',
          kind: 'gate',
          intentHash: `sha256:${'b'.repeat(64)}`,
          createdAtSequence: 2,
        },
      }),
    ).toThrowError(expect.objectContaining({ code: 'PENDING_EFFECT_EXISTS' }));
  });

  test.each([
    ['delivery', withCompletedMainline()],
    ['gate', withCompletedMainline({ delivery: true })],
    [
      'restore',
      (() => {
        const run = runningWorkflow();
        run.attempts[0]!.status = 'failed';
        run.records.retryApprovedActivationIds.push('activation-test-1');
        return run;
      })(),
    ],
  ])('does not advance while %s remains incomplete', (_barrier, run) => {
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'ADVANCE_BARRIER_PENDING' }));
  });

  test.each(['Completed', 'Failed', 'Cancelled', 'Interrupted'] as const)(
    'keeps the %s terminal state closed',
    (status) => {
      const run = runningWorkflow();
      run.state.status = status;
      run.state.activeActivationId = null;
      const next = applyWorkflowEvent(run, { type: 'observe' });
      expect(next).toEqual(run);
      expect(() =>
        applyWorkflowEvent(run, {
          type: 'effect_started',
          effect: {
            schemaVersion: '1',
            id: 'effect-1',
            kind: 'finalize',
            intentHash: `sha256:${'a'.repeat(64)}`,
            createdAtSequence: 1,
          },
        }),
      ).toThrowError(expect.objectContaining({ code: 'TERMINAL_STATE_CLOSED' }));
    },
  );

  test('rejects multiple active activations or collaboration frames', () => {
    const run = runningWorkflow();
    run.activations.push({
      id: 'activation-second',
      nodeId: 'implementation',
      role: 'mainline',
      cause: 'flow_next',
      status: 'active',
    });
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'MULTIPLE_ACTIVE_ACTIVATIONS' }),
    );

    const multipleFrames = runningWorkflow();
    multipleFrames.state.activeCollaborationFrame = [
      { id: 'frame-1' },
      { id: 'frame-2' },
    ];
    expect(() => assertWorkflowInvariants(multipleFrames)).toThrowError(
      expect.objectContaining({ code: 'MULTIPLE_COLLABORATION_FRAMES' }),
    );
  });

  test('rejects duplicate activation and attempt history IDs', () => {
    const duplicateActivation = runningWorkflow();
    duplicateActivation.activations.push({
      ...duplicateActivation.activations[0]!,
      status: 'inactive',
    });
    expect(() => assertWorkflowInvariants(duplicateActivation)).toThrowError(
      expect.objectContaining({ code: 'DUPLICATE_ACTIVATION_ID' }),
    );

    const duplicateAttempt = runningWorkflow();
    duplicateAttempt.attempts.push({
      ...duplicateAttempt.attempts[0]!,
      status: 'failed',
    });
    expect(() => assertWorkflowInvariants(duplicateAttempt)).toThrowError(
      expect.objectContaining({ code: 'DUPLICATE_ATTEMPT_ID' }),
    );
  });

  test('rejects an active activation pointer inconsistent with active history', () => {
    const run = runningWorkflow();
    run.state.activeActivationId = 'activation-missing';
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('rejects duplicate IDs while creating a successor activation and attempt', () => {
    const duplicateActivation = withCompletedMainline({
      delivery: true,
      gate: true,
    });
    expect(() =>
      applyWorkflowEvent(duplicateActivation, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-test-1',
        attemptId: 'attempt-new',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ACTIVATION_ID' }));

    const duplicateAttempt = withCompletedMainline({
      delivery: true,
      gate: true,
    });
    expect(() =>
      applyWorkflowEvent(duplicateAttempt, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-test-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ATTEMPT_ID' }));
  });

  test('rejects advancement from an illegal state with no active activation', () => {
    const run = runningWorkflow();
    run.state.activeActivationId = null;
    run.activations[0]!.status = 'inactive';
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-test-1',
        attemptId: 'attempt-new',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ACTIVATION_ID' }));
  });

  test('rejects collaboration beyond the frozen round limit', () => {
    const run = runningWorkflow();
    run.state.currentNodeId = 'implementation';
    run.state.collaborationRounds = { implementation: 2 };
    run.activations[0]!.nodeId = 'implementation';
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-3',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATION_ROUNDS_EXCEEDED' }),
    );
  });

  test.each(['collaborator_activated', 'returned_to_current'] as const)(
    'rejects %s for a mismatched collaboration frame',
    (type) => {
      const run = runningWorkflow();
      run.state.activeCollaborationFrame = {
        id: 'frame-1',
        requesterActivationId: 'activation-test-1',
        requesterNodeId: 'test',
        collaboratorNodeId: 'test',
        round: 1,
      };
      expect(() =>
        applyWorkflowEvent(run, {
          type,
          frameId: 'frame-other',
          activationId: 'activation-new',
          attemptId: 'attempt-new',
        }),
      ).toThrowError(
        expect.objectContaining({ code: 'INVALID_COLLABORATION_FRAME' }),
      );
    },
  );

  test('rejects non-terminal termination status and unknown event types', () => {
    const run = runningWorkflow();
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'run_terminated',
        status: 'Running',
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_TERMINAL_STATUS' }));
    expect(() =>
      applyWorkflowEvent(run, { type: 'future_event' }),
    ).toThrowError(expect.objectContaining({ code: 'UNKNOWN_WORKFLOW_EVENT' }));
  });

  test('never advances without completed outcome, delivery, and required gates', () => {
    const run = runningWorkflow();
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'ADVANCE_BARRIER_PENDING' }));
  });

  test.each([
    ['hard check', (run: ReturnType<typeof collaborationWorkflow>) => {
      run.records.hardCheckPassedFrameIds = [];
    }],
    ['checkpoint', (run: ReturnType<typeof collaborationWorkflow>) => {
      delete run.records.checkpointByFrame['frame-1'];
    }],
    ['configured review', (run: ReturnType<typeof collaborationWorkflow>) => {
      run.state.activeCollaborationFrame!.roleReviewPolicyId = 'review:test-role';
    }],
    ['admission', (run: ReturnType<typeof collaborationWorkflow>) => {
      delete run.records.admissionByFrame['frame-1'];
    }],
  ])('does not activate a collaborator before %s is complete', (_name, remove) => {
    const run = collaborationWorkflow({ admit: true });
    remove(run);
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaborator_activated',
        frameId: 'frame-1',
        activationId: 'activation-test-collaboration-1',
        attemptId: 'attempt-test-collaboration-1',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATION_ACTIVATION_NOT_ADMITTED' }),
    );
  });

  test('activates an admitted collaborator only once', () => {
    const admitted = collaborationWorkflow({ review: true, admit: true });
    const activated = applyWorkflowEvent(admitted, {
      type: 'collaborator_activated',
      frameId: 'frame-1',
      activationId: 'activation-test-collaboration-1',
      attemptId: 'attempt-test-collaboration-1',
    });
    expect(() =>
      applyWorkflowEvent(activated, {
        type: 'collaborator_activated',
        frameId: 'frame-1',
        activationId: 'activation-test-collaboration-2',
        attemptId: 'attempt-test-collaboration-2',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATOR_ALREADY_ACTIVATED' }),
    );
  });

  test('requires return disposition or gated collaboration delivery before return', () => {
    const admitted = collaborationWorkflow({ admit: true });
    expect(() =>
      applyWorkflowEvent(admitted, {
        type: 'returned_to_current',
        frameId: 'frame-1',
        activationId: 'activation-implementation-return-1',
        attemptId: 'attempt-implementation-return-1',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATION_RETURN_NOT_READY' }),
    );

    admitted.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: false,
    };
    expect(() =>
      applyWorkflowEvent(admitted, {
        type: 'returned_to_current',
        frameId: 'frame-1',
        activationId: 'activation-implementation-return-1',
        attemptId: 'attempt-implementation-return-1',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATION_RETURN_NOT_READY' }),
    );
  });

  test.each([
    ['Preparing', 'prepare_worktree'],
    ['Finalizing', 'finalize'],
  ])('awaits the owned pending effect in %s', (status, kind) => {
    const run = runningWorkflow();
    run.state.status = status;
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: `effect-${kind}`,
      kind,
      intentHash: `sha256:${'a'.repeat(64)}`,
      createdAtSequence: 1,
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'await_effect',
      effectId: `effect-${kind}`,
    });
  });

  test('rejects unknown top-level state even when an effect is pending', () => {
    const run = runningWorkflow();
    run.state.status = 'Unknown';
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: 'effect-1',
      kind: 'delivery',
      intentHash: `sha256:${'a'.repeat(64)}`,
      createdAtSequence: 1,
    };
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATUS' }),
    );
  });

  test.each([
    ['current outside order', (run: ReturnType<typeof runningWorkflow>) => {
      run.state.currentNodeId = 'ghost';
    }],
    ['active node differs from current', (run: ReturnType<typeof runningWorkflow>) => {
      run.activations[0]!.nodeId = 'implementation';
    }],
    ['mainline active role is invalid', (run: ReturnType<typeof runningWorkflow>) => {
      run.activations[0]!.role = 'unknown';
    }],
    ['active attempt is missing', (run: ReturnType<typeof runningWorkflow>) => {
      run.attempts = [];
    }],
    ['active attempt is already completed', (run: ReturnType<typeof runningWorkflow>) => {
      run.attempts[0]!.status = 'completed';
    }],
    ['pending effect has unknown kind', (run: ReturnType<typeof runningWorkflow>) => {
      run.state.pendingEffect = { id: 'effect-1', kind: 'unknown' };
    }],
  ])('rejects invariant violation: %s', (_name, mutate) => {
    const run = runningWorkflow();
    mutate(run);
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('requires a collaborator activation to bind the active frame and completed history', () => {
    const run = collaborationWorkflow({ admit: true });
    run.activations[0]!.status = 'active';
    run.activations[1]!.status = 'inactive';
    run.state.activeActivationId = 'activation-test-1';
    run.activations[0]!.role = 'collaborator';
    run.activations[0]!.collaborationFrameId = 'frame-other';
    delete run.records.outcomeByActivation['activation-test-1'];
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('rejects a non-terminal workflow with no active activation history', () => {
    const run = runningWorkflow();
    run.state.activeActivationId = null;
    run.activations[0]!.status = 'inactive';
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('rejects a frame-bound collaborator without completed mainline history', () => {
    const admitted = collaborationWorkflow({ admit: true });
    const activated = applyWorkflowEvent(admitted, {
      type: 'collaborator_activated',
      frameId: 'frame-1',
      activationId: 'activation-test-collaboration-1',
      attemptId: 'attempt-test-collaboration-1',
    });
    delete activated.records.outcomeByActivation['activation-test-1'];
    expect(() => assertWorkflowInvariants(activated)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test.each(['Preparing', 'Finalizing'])(
    'rejects %s without its pending top-level effect',
    (status) => {
      const run = runningWorkflow();
      run.state.status = status;
      expect(() => nextSchedulingDecision(run)).toThrowError(
        expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
      );
    },
  );

  test('rejects a second scheduling decision after collaborator activation', () => {
    const admitted = collaborationWorkflow({ admit: true });
    const activated = applyWorkflowEvent(admitted, {
      type: 'collaborator_activated',
      frameId: 'frame-1',
      activationId: 'activation-test-collaboration-1',
      attemptId: 'attempt-test-collaboration-1',
    });
    expect(() => nextSchedulingDecision(activated)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('requests collaboration delivery for a completed admitted collaborator', () => {
    const run = completedCollaboratorWorkflow();
    expect(() => assertWorkflowInvariants(run)).not.toThrow();
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_delivery',
      activationId: 'activation-test-collaboration-1',
    });
  });

  test('allows only collaboration_delivery for a collaborator delivery decision', () => {
    const run = completedCollaboratorWorkflow();
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'effect_started',
        effect: {
          schemaVersion: '1',
          id: 'effect-ordinary-delivery',
          kind: 'delivery',
          intentHash: `sha256:${'a'.repeat(64)}`,
          createdAtSequence: 1,
        },
      }),
    ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));

    const started = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-collaboration-delivery',
        kind: 'collaboration_delivery',
        intentHash: `sha256:${'b'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    expect(started.state.pendingEffect).toMatchObject({
      kind: 'collaboration_delivery',
    });
  });

  test('gates collaboration delivery before returning to the requester', () => {
    const ungated = completedCollaboratorWorkflow();
    ungated.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: false,
    };
    expect(nextSchedulingDecision(ungated)).toEqual({
      type: 'request_gate',
      activationId: 'activation-test-collaboration-1',
    });

    const gated = structuredClone(ungated);
    gated.records.collaborationDeliveryByFrame[
      'frame-1'
    ]!.requiredGatesPassed = true;
    expect(nextSchedulingDecision(gated)).toEqual({
      type: 'return_to_current',
      frameId: 'frame-1',
    });
  });

  test('returns the exact gate decision for a collaboration delivery pending a required gate', () => {
    const run = completedCollaboratorWorkflow();
    run.revision.requiredGateIds = ['review'];
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: true,
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId: 'activation-test-collaboration-1',
      gateId: 'review',
      deliveryCommit: 'c'.repeat(40),
    });
  });

  test('blocks advance until the exact gate decision for the delivery completes', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    run.revision.requiredGateIds = ['review'];
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'ADVANCE_BARRIER_PENDING' }));
  });

  test('rejects a running workflow with no outcome or other legal decision', () => {
    expect(() => nextSchedulingDecision(runningWorkflow())).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('creates a bounded collaboration frame from a legal mainline request', () => {
    const run = collaborationWorkflow();
    run.state.activeCollaborationFrame = null;
    run.attempts.at(-1)!.status = 'running';
    run.revision.collaborationByRequester.implementation!.roleReviewPolicyId =
      'review:test-role';
    run.records.outcomeByActivation['activation-implementation-1'] =
      collaborationRequestedOutcome();
    const requested = applyWorkflowEvent(run, {
      type: 'collaboration_requested',
      frameId: 'frame-requested',
      collaboratorNodeId: 'test',
    });
    expect(requested.state.activeCollaborationFrame).toMatchObject({
      id: 'frame-requested',
      requesterActivationId: 'activation-implementation-1',
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      round: 1,
      roleReviewPolicyId: 'review:test-role',
    });
    expect(requested.state.collaborationRounds).toEqual({ implementation: 1 });
  });

  test('rejects collaboration requests that bypass a complete verified outcome', () => {
    const run = collaborationWorkflow();
    run.state.activeCollaborationFrame = null;
    run.attempts.at(-1)!.status = 'running';
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-bypass',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'COLLABORATION_OUTCOME_REQUIRED' }),
    );

    run.records.outcomeByActivation['activation-implementation-1'] = {
      schemaVersion: '1',
      type: 'collaboration_requested',
      issue: { classification: 'unknown' },
    };
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-incomplete',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'INVALID_COLLABORATION_ISSUE' }),
    );
  });

  test.each([null, [], 'issue'])(
    'rejects non-object collaboration issue payload: %j',
    (issue) => {
      const run = collaborationWorkflow();
      run.state.activeCollaborationFrame = null;
      run.attempts.at(-1)!.status = 'running';
      run.records.outcomeByActivation['activation-implementation-1'] = {
        schemaVersion: '1',
        type: 'collaboration_requested',
        issue,
      };
      expect(() =>
        applyWorkflowEvent(run, {
          type: 'collaboration_requested',
          frameId: 'frame-invalid-issue',
          collaboratorNodeId: 'test',
        }),
      ).toThrowError(
        expect.objectContaining({ code: 'INVALID_COLLABORATION_ISSUE' }),
      );
    },
  );

  test('accepts failingIds reproduction and omits absent role review policy from frame', () => {
    const run = collaborationWorkflow();
    run.state.activeCollaborationFrame = null;
    run.attempts.at(-1)!.status = 'running';
    const outcome = collaborationRequestedOutcome();
    outcome.issue.reproduction = { failingIds: ['test-id'] };
    run.records.outcomeByActivation['activation-implementation-1'] = outcome;
    const requested = applyWorkflowEvent(run, {
      type: 'collaboration_requested',
      frameId: 'frame-no-review',
      collaboratorNodeId: 'test',
    });
    expect(requested.state.activeCollaborationFrame).not.toHaveProperty(
      'roleReviewPolicyId',
    );
  });

  test('rejects a collaboration request while another frame is active', () => {
    const run = collaborationWorkflow();
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-2',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'INVALID_COLLABORATION_REQUEST' }),
    );
  });

  test('rejects duplicate activation and attempt IDs through collaborator activation', () => {
    const run = collaborationWorkflow({ admit: true });
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaborator_activated',
        frameId: 'frame-1',
        activationId: 'activation-test-1',
        attemptId: 'attempt-new',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ACTIVATION_ID' }));
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaborator_activated',
        frameId: 'frame-1',
        activationId: 'activation-new',
        attemptId: 'attempt-test-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ATTEMPT_ID' }));
  });

  test('rejects completion when the activation has no running attempt', () => {
    expect(() =>
      applyWorkflowEvent(runningWorkflow(), {
        type: 'attempt_completed',
        activationId: 'activation-missing',
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'INVALID_ATTEMPT_COMPLETION' }),
    );
  });

  test('rejects direct advance from a null active activation at the evidence barrier', () => {
    const run = runningWorkflow();
    run.state.activeActivationId = null;
    run.activations[0]!.status = 'inactive';
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-new',
        attemptId: 'attempt-new',
      }),
    ).toThrowError(expect.objectContaining({ code: 'ADVANCE_BARRIER_PENDING' }));
  });

  test('allows advance after a failed attempt has been restored and all delivery gates passed', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    run.attempts[0]!.status = 'failed';
    run.records.restoredActivationIds.push('activation-test-1');
    const advanced = applyWorkflowEvent(run, {
      type: 'advance',
      from: 'test',
      to: 'implementation',
      activationId: 'activation-implementation-1',
      attemptId: 'attempt-implementation-1',
    });
    expect(advanced.state.currentNodeId).toBe('implementation');
  });

  test('rejects terminal state that still owns an active activation', () => {
    const run = runningWorkflow();
    run.state.status = 'Completed';
    expect(() => assertWorkflowInvariants(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test.each([-1, 0.5, Number.POSITIVE_INFINITY])(
    'rejects invalid collaboration round counter: %s',
    (rounds) => {
      const run = runningWorkflow();
      run.state.collaborationRounds = { implementation: rounds };
      expect(() => assertWorkflowInvariants(run)).toThrowError(
        expect.objectContaining({ code: 'INVALID_COLLABORATION_ROUNDS' }),
      );
    },
  );

  test('rejects unknown current before honoring a pending effect', () => {
    const run = runningWorkflow();
    run.state.currentNodeId = 'ghost';
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: 'effect-1',
      kind: 'delivery',
      intentHash: `sha256:${'a'.repeat(64)}`,
      createdAtSequence: 1,
    };
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test('rejects terminal active state before honoring a pending effect', () => {
    const run = runningWorkflow();
    run.state.status = 'Completed';
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: 'effect-1',
      kind: 'delivery',
      intentHash: `sha256:${'a'.repeat(64)}`,
      createdAtSequence: 1,
    };
    expect(() => nextSchedulingDecision(run)).toThrowError(
      expect.objectContaining({ code: 'INVALID_WORKFLOW_STATE' }),
    );
  });

  test.each(['Completed', 'Failed', 'Cancelled', 'Interrupted'])(
    'rejects terminal %s state that retains a pending effect',
    (status) => {
      const run = runningWorkflow();
      run.state.status = status;
      run.state.activeActivationId = null;
      run.activations[0]!.status = 'inactive';
      run.attempts[0]!.status = 'completed';
      run.state.pendingEffect = {
        schemaVersion: '1',
        id: 'effect-1',
        kind: 'delivery',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      };

      const codes = [
        () => assertWorkflowInvariants(run),
        () => nextSchedulingDecision(run),
      ].map(thrownWorkflowCode);
      expect(codes).toEqual([
        expect.stringMatching(
          /^(?:TERMINAL_STATE_CLOSED|INVALID_WORKFLOW_STATE)$/,
        ),
        expect.stringMatching(
          /^(?:TERMINAL_STATE_CLOSED|INVALID_WORKFLOW_STATE)$/,
        ),
      ]);
    },
  );

  test.each([
    ['Running', 'finalize'],
    ['Preparing', 'delivery'],
    ['Finalizing', 'start_process'],
  ])('rejects effect %s that bypasses the unique decision in %s', (status, kind) => {
    const run = runningWorkflow();
    run.state.status = status;
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'effect_started',
        effect: {
          schemaVersion: '1',
          id: 'effect-invalid',
          kind,
          intentHash: `sha256:${'a'.repeat(64)}`,
          createdAtSequence: 1,
        },
      }),
    ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));
  });

  test.each(['delivery', 'gate', 'checkpoint'])(
    'rejects %s effect when the running state has no matching next decision',
    (kind) => {
      expect(() =>
        applyWorkflowEvent(runningWorkflow(), {
          type: 'effect_started',
          effect: {
            schemaVersion: '1',
            id: `effect-${kind}`,
            kind,
            intentHash: `sha256:${'a'.repeat(64)}`,
            createdAtSequence: 1,
          },
        }),
      ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));
    },
  );

  test.each([
    'start_process',
    'cancel_process',
    'write_artifact',
    'collaboration_delivery',
  ])(
    'rejects unauthorized %s effect when running has no legal next decision',
    (kind) => {
      expect(() =>
        applyWorkflowEvent(runningWorkflow(), {
          type: 'effect_started',
          effect: {
            schemaVersion: '1',
            id: `effect-${kind}`,
            kind,
            intentHash: `sha256:${'a'.repeat(64)}`,
            createdAtSequence: 1,
          },
        }),
      ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));
    },
  );

  test('starts a process only for the current start_attempt decision', () => {
    const run = runningWorkflow();
    run.attempts[0]!.status = 'failed';
    run.records.retryApprovedActivationIds.push('activation-test-1');
    run.records.restoredActivationIds.push('activation-test-1');
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'start_attempt',
      activationId: 'activation-test-1',
    });

    const started = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-start-process',
        kind: 'start_process',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    expect(started.state.pendingEffect).toMatchObject({
      kind: 'start_process',
    });
  });

  test.each([
    [
      'delivery',
      () => withCompletedMainline(),
      { type: 'request_delivery', activationId: 'activation-test-1' },
    ],
    [
      'gate',
      () => withCompletedMainline({ delivery: true }),
      { type: 'request_gate', activationId: 'activation-test-1' },
    ],
  ])(
    'starts %s only when it matches the unique scheduling decision',
    (kind, arrange, expectedDecision) => {
      const run = arrange();
      expect(nextSchedulingDecision(run)).toEqual(expectedDecision);
      const started = applyWorkflowEvent(run, {
        type: 'effect_started',
        effect: {
          schemaVersion: '1',
          id: `effect-${kind}`,
          kind,
          intentHash: `sha256:${'a'.repeat(64)}`,
          createdAtSequence: 1,
        },
      });
      expect(started.state.pendingEffect).toMatchObject({ kind });
    },
  );

  test('starts checkpoint only for the current request_checkpoint decision', () => {
    const run = collaborationWorkflow();
    delete run.records.checkpointByFrame['frame-1'];
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_checkpoint',
      activationId: 'activation-implementation-1',
      reason: 'collaboration',
    });
    const started = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-checkpoint',
        kind: 'checkpoint',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    expect(started.state.pendingEffect).toMatchObject({ kind: 'checkpoint' });
  });

  test.each([
    ['Preparing', 'prepare_worktree', 'Running'],
    ['Finalizing', 'finalize', 'Completed'],
  ])('resolving %s effect transitions %s to %s', (status, kind, expectedStatus) => {
    const run = runningWorkflow();
    run.state.status = status;
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: 'effect-1',
      kind,
      intentHash: `sha256:${'a'.repeat(64)}`,
      createdAtSequence: 1,
    };
    const resolved = applyWorkflowEvent(run, {
      type: 'effect_resolved',
      effectId: 'effect-1',
      result: 'succeeded',
    });
    expect(resolved.state.status).toBe(expectedStatus);
  });

  test('resolving a running delivery effect clears it without changing lifecycle status', () => {
    const run = withCompletedMainline();
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_delivery',
      activationId: 'activation-test-1',
    });
    const started = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-delivery',
        kind: 'delivery',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    const resolved = applyWorkflowEvent(started, {
      type: 'effect_resolved',
      effectId: 'effect-delivery',
      result: 'succeeded',
    });

    expect(resolved.state.status).toBe('Running');
    expect(resolved.state.pendingEffect).toBeNull();
    expect(() => assertWorkflowInvariants(resolved)).not.toThrow();
    expect(nextSchedulingDecision(resolved)).toEqual({
      type: 'request_delivery',
      activationId: 'activation-test-1',
    });
  });

  test('rejects an unknown effect result atomically', () => {
    const run = withCompletedMainline();
    const started = applyWorkflowEvent(run, {
      type: 'effect_started',
      effect: {
        schemaVersion: '1',
        id: 'effect-delivery',
        kind: 'delivery',
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      },
    });
    const before = structuredClone(started);

    expect(() =>
      applyWorkflowEvent(started, {
        type: 'effect_resolved',
        effectId: 'effect-delivery',
        result: 'mystery',
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_EFFECT_RESULT' }));
    expect(started).toEqual(before);
  });

  test.each([
    ['Preparing', 'prepare_worktree', 'failed', 'Failed'],
    ['Preparing', 'prepare_worktree', 'unknown', 'Interrupted'],
    ['Finalizing', 'finalize', 'failed', 'Failed'],
    ['Finalizing', 'finalize', 'unknown', 'Interrupted'],
  ])(
    'resolving %s %s as %s transitions to %s with a legal terminal decision',
    (status, kind, result, expectedStatus) => {
      const run = status === 'Finalizing'
        ? withCompletedMainline({
            current: 'implementation',
            delivery: true,
            gate: true,
          })
        : withCompletedMainline();
      if (status === 'Finalizing') {
        run.activations[0]!.status = 'inactive';
        run.attempts[0]!.status = 'completed';
      }
      run.state.status = status;
      run.state.pendingEffect = {
        schemaVersion: '1',
        id: 'effect-1',
        kind,
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
      };
      const resolved = applyWorkflowEvent(run, {
        type: 'effect_resolved',
        effectId: 'effect-1',
        result,
      });
      expect(resolved.state.status).toBe(expectedStatus);
      expect(() => assertWorkflowInvariants(resolved)).not.toThrow();
      expect(nextSchedulingDecision(resolved)).toEqual({
        type: 'finish',
        status: expectedStatus,
      });
    },
  );

  test.each([null, 'effect'])(
    'rejects non-object effect_started payload: %j',
    (effect) => {
      expect(() =>
        applyWorkflowEvent(runningWorkflow(), {
          type: 'effect_started',
          effect,
        }),
      ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));
    },
  );
});

function withGateSchedule(options?: {
  readonly current?: 'test' | 'implementation';
}) {
  const current = options?.current ?? 'test';
  const run = withCompletedMainline({ delivery: true, current });
  run.revision.gateIdsByNode = {
    test: ['gate:A', 'gate:B', 'gate:optional'],
    implementation: ['gate:A', 'gate:B', 'gate:optional'],
  };
  run.revision.optionalGateIds = ['gate:optional'];
  run.revision.gateFailurePolicyByGate = {
    'gate:A': { onFailure: 'fail' },
    'gate:B': { onFailure: 'fail' },
    'gate:optional': { onFailure: 'continue' },
  };
  run.records.gateCompletionFacts = [];
  return run;
}

describe('S4 Gate identity, ordering, and freeze scheduling', () => {
  test('requests gate:A first, then gate:B once gate:A has passed for the current delivery commit', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
    });
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'passed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:B',
      deliveryCommit,
    });
  });

  test('does not let another activation\'s gate completion satisfy this activation\'s required gate', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId: 'activation-other',
      gateId: 'gate:A',
      deliveryCommit,
      result: 'passed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
    });
  });

  test('does not let a required gate completion recorded against a stale delivery commit satisfy the current commit', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const staleCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit: staleCommit,
      result: 'passed',
    });
    run.records.requiredGatePassedActivationIds.push(activationId);
    const newCommit = 'e'.repeat(40);
    run.records.deliveryByActivation[activationId] = { commit: newCommit };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:A',
      deliveryCommit: newCommit,
    });
  });

  test('requests the optional gate after both required gates pass and requires its own completion fact', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:optional',
      deliveryCommit,
    });
  });

  test('advances via flow_next once both required gates and the optional gate have passed for the current delivery commit', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'passed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'advance',
      from: 'test',
      to: 'implementation',
    });
  });

  test('finalizes once both required gates and the optional gate have passed for the current delivery commit at the last node', () => {
    const run = withGateSchedule({ current: 'implementation' });
    const activationId = 'activation-implementation-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'passed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({ type: 'finalize' });
  });

  test('freezes to Failed when a required gate fails under a fail failure policy', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'failed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'finish',
      status: 'Failed',
    });
  });

  test('freezes to wait_for_user when a required gate fails under a wait_for_user failure policy', () => {
    const run = withGateSchedule();
    run.revision.gateFailurePolicyByGate['gate:A'] = { onFailure: 'wait_for_user' };
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'failed',
    });
    expect(nextSchedulingDecision(run)).toEqual({ type: 'wait_for_user' });
  });

  test('advances past an optional gate that failed under a continue failure policy once both required gates have passed', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'failed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'advance',
      from: 'test',
      to: 'implementation',
    });
  });

  test('freezes to Failed when the optional gate fails under a fail failure policy even after both required gates pass', () => {
    const run = withGateSchedule();
    run.revision.gateFailurePolicyByGate['gate:optional'] = { onFailure: 'fail' };
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'failed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'finish',
      status: 'Failed',
    });
  });

  test('freezes to wait_for_user when the optional gate fails under a wait_for_user failure policy even after both required gates pass', () => {
    const run = withGateSchedule();
    run.revision.gateFailurePolicyByGate['gate:optional'] = { onFailure: 'wait_for_user' };
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'failed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({ type: 'wait_for_user' });
  });

  test('requests each collaboration delivery gate in order and does not trust a stale requiredGatesPassed boolean alone', () => {
    const run = completedCollaboratorWorkflow();
    run.revision.gateIdsByNode = { test: ['gate:A', 'gate:B'], implementation: [] };
    run.revision.optionalGateIds = [];
    run.records.gateCompletionFacts = [];
    const collaboratorActivationId = 'activation-test-collaboration-1';
    const deliveryCommit = 'c'.repeat(40);
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: collaboratorActivationId,
      commit: deliveryCommit,
      requiredGatesPassed: true,
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId: collaboratorActivationId,
      gateId: 'gate:A',
      deliveryCommit,
    });
    run.records.gateCompletionFacts.push({
      activationId: collaboratorActivationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'passed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId: collaboratorActivationId,
      gateId: 'gate:B',
      deliveryCommit,
    });
  });

  test('uses revision.nodes[].gateIds when gateIdsByNode is absent', () => {
    const run = withCompletedMainline({ delivery: true });
    run.revision.nodes = [
      { id: 'test', gateIds: ['gate:A'] },
      { id: 'implementation', gateIds: ['gate:A'] },
    ];
    run.records.gateCompletionFacts = [];
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
    });
  });

  test('falls back to requiredGateIds/optionalGateIds when the current node is missing from revision.nodes', () => {
    const run = withCompletedMainline({ delivery: true });
    run.revision.nodes = [{ id: 'implementation', gateIds: ['gate:X'] }];
    run.revision.requiredGateIds = ['gate:R'];
    run.revision.optionalGateIds = ['gate:optional'];
    run.records.gateCompletionFacts = [];
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:R',
      deliveryCommit,
    });
  });

  test('uses requiredGateIds/optionalGateIds directly when neither gateIdsByNode nor revision.nodes is configured', () => {
    const run = withCompletedMainline({ delivery: true });
    run.revision.requiredGateIds = ['gate:R'];
    run.revision.optionalGateIds = ['gate:optional'];
    run.records.gateCompletionFacts = [];
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:R',
      deliveryCommit,
    });
  });

  test('treats a node missing from gateIdsByNode as having no gates', () => {
    const run = withCompletedMainline({ delivery: true, gate: true });
    run.revision.gateIdsByNode = { implementation: ['gate:A'] };
    run.records.gateCompletionFacts = [];
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'advance',
      from: 'test',
      to: 'implementation',
    });
  });

  test('reads gate completion facts from a record-keyed ledger, not just an array', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts = {
      'fact-1': { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:B',
      deliveryCommit,
    });
  });

  test('accepts a completion fact whose result is recorded under status instead of result', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      status: 'passed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:B',
      deliveryCommit,
    });
  });

  test('treats a completion fact with neither result nor status as passed by default', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId,
      gateId: 'gate:B',
      deliveryCommit,
    });
  });

  test('freezes to Failed when a required gate fails and has no explicit failure policy', () => {
    const run = withGateSchedule();
    delete run.revision.gateFailurePolicyByGate['gate:A'];
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'failed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'finish',
      status: 'Failed',
    });
  });

  test('advances past a failed optional gate with no explicit per-gate policy when optionalGateFailurePolicy is ignore', () => {
    const run = withGateSchedule();
    delete run.revision.gateFailurePolicyByGate['gate:optional'];
    run.revision.optionalGateFailurePolicy = 'ignore';
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'failed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'advance',
      from: 'test',
      to: 'implementation',
    });
  });

  test('freezes to Failed for a failed optional gate with no explicit per-gate policy and no optionalGateFailurePolicy set', () => {
    const run = withGateSchedule();
    delete run.revision.gateFailurePolicyByGate['gate:optional'];
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push(
      { activationId, gateId: 'gate:A', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:B', deliveryCommit, result: 'passed' },
      { activationId, gateId: 'gate:optional', deliveryCommit, result: 'failed' },
    );
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'finish',
      status: 'Failed',
    });
  });

  test('fail-closed: an unreachable delivered activation id yields a bare request_gate instead of trusting requiredGatesPassed', () => {
    const run = completedCollaboratorWorkflow();
    run.revision.gateIdsByNode = { test: ['gate:A'], implementation: [] };
    run.records.gateCompletionFacts = [];
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: 'activation-ghost-not-in-history',
      commit: 'c'.repeat(40),
      requiredGatesPassed: false,
    };
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'request_gate',
      activationId: 'activation-ghost-not-in-history',
    });
  });

  test.each([
    ['gate id', { gateId: 'gate:B' }],
    ['activation', { activationId: 'activation-other' }],
    ['delivery commit', { deliveryCommit: 'e'.repeat(40) }],
  ])(
    'rejects an effect_started gate whose %s does not match the exact next gate decision',
    (_name, override) => {
      const run = withGateSchedule();
      const activationId = 'activation-test-1';
      const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
      const effect = {
        schemaVersion: '1',
        id: 'effect-gate',
        kind: 'gate',
        activationId,
        gateId: 'gate:A',
        deliveryCommit,
        intentHash: `sha256:${'a'.repeat(64)}`,
        createdAtSequence: 1,
        ...override,
      };
      expect(() =>
        applyWorkflowEvent(run, { type: 'effect_started', effect }),
      ).toThrowError(expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }));
    },
  );

  test('freezes to Failed for a collaboration delivery whose exact gate decision fails under a fail policy', () => {
    const run = completedCollaboratorWorkflow();
    run.revision.gateIdsByNode = { test: ['gate:A'], implementation: [] };
    run.revision.gateFailurePolicyByGate = { 'gate:A': { onFailure: 'fail' } };
    run.records.gateCompletionFacts = [];
    const collaboratorActivationId = 'activation-test-collaboration-1';
    const deliveryCommit = 'c'.repeat(40);
    run.records.collaborationDeliveryByFrame['frame-1'] = {
      activationId: collaboratorActivationId,
      commit: deliveryCommit,
      requiredGatesPassed: true,
    };
    run.records.gateCompletionFacts.push({
      activationId: collaboratorActivationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'failed',
    });
    expect(nextSchedulingDecision(run)).toEqual({
      type: 'finish',
      status: 'Failed',
    });
  });

  test('rejects advance with ADVANCE_BARRIER_PENDING when the exact gate decision for the delivery has failed', () => {
    const run = withGateSchedule();
    const activationId = 'activation-test-1';
    const deliveryCommit = run.records.deliveryByActivation[activationId]!.commit;
    run.records.gateCompletionFacts.push({
      activationId,
      gateId: 'gate:A',
      deliveryCommit,
      result: 'failed',
    });
    expect(() =>
      applyWorkflowEvent(run, {
        type: 'advance',
        from: 'test',
        to: 'implementation',
        activationId: 'activation-implementation-1',
        attemptId: 'attempt-implementation-1',
      }),
    ).toThrowError(expect.objectContaining({ code: 'ADVANCE_BARRIER_PENDING' }));
  });
});
