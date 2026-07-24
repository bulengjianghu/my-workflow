import { describe, expect, test, vi } from 'vitest';

import {
  createHumanDecisionPoint,
  finalizeRun,
  planCancellation,
  planRetry,
  reconcilePendingEffect,
  resolveHumanDecision,
} from '../src/index.js';

const baseline = '1'.repeat(40);
const finalHead = '2'.repeat(40);
const definitionHash = `sha256:${'a'.repeat(64)}`;

const options = [
  { id: 'option:continue', action: 'continue', input: 'required_text' },
  { id: 'option:fail', action: 'fail', input: 'none' },
  { id: 'option:cancel', action: 'cancel', input: 'none' },
] as const;

function openDecision() {
  return createHumanDecisionPoint({
    runId: 'run:m3',
    reason: 'contract_conflict',
    responsibleActivationId: 'activation:implementation:1',
    openedAtSequence: 17,
    options,
    checkpoint: {
      effectId: 'effect:decision-checkpoint',
      commit: baseline,
    },
  });
}

describe('M3.1 human decisions', () => {
  test('freezes options and derives a stable decision ID from the same opening fact', () => {
    const first = openDecision();
    const replay = openDecision();

    expect(replay).toEqual(first);
    expect(first.id).toMatch(/^decision:/u);
    expect(first.options).toEqual(options);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.options)).toBe(true);

    expect(() => {
      (first.options as unknown as Array<{ id: string }>)[0]!.id = 'forged';
    }).toThrow();
  });

  test('requires the decision checkpoint before opening', () => {
    expect(() => createHumanDecisionPoint({
      runId: 'run:m3',
      reason: 'contract_conflict',
      responsibleActivationId: 'activation:implementation:1',
      openedAtSequence: 17,
      options,
      checkpoint: null,
    })).toThrow(/checkpoint/i);
  });

  test('is response-idempotent, rejects same-key conflicts, and requires supplemental input', () => {
    const point = openDecision();
    const request = {
      point,
      priorResponses: [],
      response: {
        schemaVersion: '1' as const,
        decisionPointId: point.id,
        optionId: 'option:continue',
        input: 'Use the approved v1 contract.',
        idempotencyKey: 'decision-response:1',
      },
    };
    const first = resolveHumanDecision(request);
    const replay = resolveHumanDecision({
      ...request,
      priorResponses: [first.response],
    });

    expect(replay).toEqual(first);
    expect(first).toMatchObject({
      status: 'Running',
      resumeActivationId: 'activation:implementation:1',
      response: request.response,
    });

    expect(() => resolveHumanDecision({
      ...request,
      priorResponses: [first.response],
      response: { ...request.response, optionId: 'option:fail' },
    })).toThrow(/idempot|conflict/i);

    expect(() => resolveHumanDecision({
      ...request,
      response: { ...request.response, input: undefined },
    })).toThrow(/input|required/i);
  });

  test.each([
    ['option:fail', 'Failed'],
    ['option:cancel', 'Cancelled'],
  ] as const)('closes a decision with %s as %s', (optionId, status) => {
    const point = openDecision();
    expect(resolveHumanDecision({
      point,
      priorResponses: [],
      response: {
        schemaVersion: '1',
        decisionPointId: point.id,
        optionId,
        idempotencyKey: `decision-response:${optionId}`,
      },
    })).toMatchObject({
      status,
      resumeActivationId: null,
    });
  });

  test('rejects a second response after the point is closed', () => {
    const point = openDecision();
    const prior = resolveHumanDecision({
      point,
      priorResponses: [],
      response: {
        schemaVersion: '1',
        decisionPointId: point.id,
        optionId: 'option:fail',
        idempotencyKey: 'decision-response:closed',
      },
    }).response;

    expect(() => resolveHumanDecision({
      point,
      priorResponses: [prior],
      response: {
        schemaVersion: '1',
        decisionPointId: point.id,
        optionId: 'option:cancel',
        idempotencyKey: 'decision-response:later',
      },
    })).toThrow(/closed|already.*response/i);
  });
});

const effectKinds = [
  'prepare_worktree',
  'start_process',
  'cancel_process',
  'write_artifact',
  'checkpoint',
  'collaboration_delivery',
  'delivery',
  'gate',
  'finalize',
] as const;

function completionProof(kind: typeof effectKinds[number]) {
  const shared = {
    effectId: `effect:${kind}`,
    intentHash: `sha256:${'b'.repeat(64)}`,
  };
  switch (kind) {
    case 'prepare_worktree':
      return { ...shared, kind, worktreeRealpath: '/managed/run-m3', branch: 'my-workflow/run-m3', baselineCommit: baseline };
    case 'start_process':
      return { ...shared, kind, started: true, terminalFact: { exitCode: 0, signal: null } };
    case 'cancel_process':
      return { ...shared, kind, cancelRequested: true, signals: ['SIGTERM'], survivingProcessIds: [] };
    case 'write_artifact':
      return { ...shared, kind, finalPath: '/managed/run-m3/artifact', sizeBytes: 7, contentHash: `sha256:${'c'.repeat(64)}` };
    case 'checkpoint':
      return { ...shared, kind, commit: finalHead, parent: baseline, ownershipEffectId: shared.effectId };
    case 'collaboration_delivery':
      return { ...shared, kind, commit: finalHead, parent: baseline, frameId: 'frame:1', activationId: 'activation:test:2', ownershipEffectId: shared.effectId };
    case 'delivery':
      return { ...shared, kind, commit: finalHead, parent: baseline, activationId: 'activation:implementation:1', proposalHash: `sha256:${'d'.repeat(64)}`, ownershipEffectId: shared.effectId };
    case 'gate':
      return { ...shared, kind, gateId: 'gate:green', definitionContentHash: definitionHash, commit: finalHead, gateResultEffectId: shared.effectId };
    case 'finalize':
      return { ...shared, kind, runResultId: 'run-result:m3', terminalAuditSequence: 42, committedAtomically: true };
  }
}

describe('M3.3 pending-effect recovery and retry', () => {
  test.each(effectKinds)('accepts owned completion proof for %s without re-executing it', (kind) => {
    const execute = vi.fn(() => {
      throw new Error('completed effects must not execute again');
    });
    const effect = {
      schemaVersion: '1' as const,
      id: `effect:${kind}`,
      kind,
      intentHash: `sha256:${'b'.repeat(64)}`,
      createdAtSequence: 21,
    };

    expect(reconcilePendingEffect({
      effect,
      proof: completionProof(kind),
      execute,
    })).toEqual({
      disposition: 'completed',
      effectId: effect.id,
    });
    expect(execute).not.toHaveBeenCalled();
  });

  test.each(effectKinds)('maps unknown or conflicting %s proof to Interrupted', (kind) => {
    const effect = {
      schemaVersion: '1' as const,
      id: `effect:${kind}`,
      kind,
      intentHash: `sha256:${'b'.repeat(64)}`,
      createdAtSequence: 21,
    };
    expect(reconcilePendingEffect({
      effect,
      proof: { ...completionProof(kind), intentHash: `sha256:${'f'.repeat(64)}` },
      execute: vi.fn(),
    })).toEqual({
      disposition: 'interrupted',
      effectId: effect.id,
      reason: expect.stringMatching(/unknown|conflict|proof/i),
    });
  });

  test('continues the same cancel effect only while an owned process tree is still alive', () => {
    const execute = vi.fn();
    const effect = {
      schemaVersion: '1' as const,
      id: 'effect:cancel_process',
      kind: 'cancel_process' as const,
      intentHash: `sha256:${'b'.repeat(64)}`,
      createdAtSequence: 21,
    };
    expect(reconcilePendingEffect({
      effect,
      proof: {
        effectId: effect.id,
        intentHash: effect.intentHash,
        kind: effect.kind,
        cancelRequested: true,
        signals: ['SIGTERM'],
        survivingProcessIds: [123],
        ownershipConfirmed: true,
      },
      execute,
    })).toEqual({
      disposition: 'continue_same_effect',
      effectId: effect.id,
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(effect);
  });

  test('requires restore, enforces maxAttempts, and requires human approval when frozen', () => {
    expect(planRetry({
      activationId: 'activation:implementation:1',
      attemptCount: 1,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'human',
        onExhausted: 'fail',
      },
      restored: false,
      humanApproved: true,
    })).toEqual({ type: 'restore', activationId: 'activation:implementation:1' });

    expect(planRetry({
      activationId: 'activation:implementation:1',
      attemptCount: 1,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'human',
        onExhausted: 'fail',
      },
      restored: true,
      humanApproved: false,
    })).toEqual({ type: 'wait_for_user' });

    expect(planRetry({
      activationId: 'activation:implementation:1',
      attemptCount: 2,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'automatic',
        onExhausted: 'fail',
      },
      restored: true,
      humanApproved: false,
    })).toEqual({ type: 'finish', status: 'Failed' });

    expect(planRetry({
      activationId: 'activation:implementation:1',
      attemptCount: 1,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'human',
        onExhausted: 'fail',
      },
      restored: true,
      humanApproved: true,
    })).toEqual({
      type: 'start_attempt',
      activationId: 'activation:implementation:1',
      attemptNumber: 2,
    });
  });
});

describe('M3.3 cancellation and M3.4 finalization', () => {
  test.each([
    ['Preparing', false],
    ['Running', true],
    ['WaitingForUser', false],
    ['Finalizing', false],
  ] as const)('plans a legal cancellation from %s', (status, hasLiveProcess) => {
    expect(planCancellation({
      runStatus: status,
      pendingEffect: null,
      activeProcess: hasLiveProcess
        ? { effectId: 'effect:process', processId: 'process:1' }
        : null,
    })).toEqual(hasLiveProcess
      ? { type: 'cancel_process', effectId: 'effect:process', processId: 'process:1' }
      : { type: 'finish', status: 'Cancelled' });
  });

  test('does not report cancellation until the complete process tree is gone', () => {
    expect(planCancellation({
      runStatus: 'Running',
      pendingEffect: {
        id: 'effect:cancel',
        kind: 'cancel_process',
      },
      activeProcess: {
        effectId: 'effect:process',
        processId: 'process:1',
        survivingProcessIds: [321],
      },
    })).toEqual({ type: 'await_effect', effectId: 'effect:cancel' });
  });

  test('rejects finalization until every prerequisite is satisfied', () => {
    expect(typeof finalizeRun).toBe('function');
    const ready = {
      runId: 'run:m3',
      branch: 'my-workflow/run-m3',
      finalHead,
      status: 'Finalizing',
      activeActivationId: null,
      activeCollaborationFrame: null,
      pendingEffect: null,
      workspaceCompliant: true,
      lastNodeDelivered: true,
      requiredGates: [
        { gateId: 'gate:red', commit: baseline, passed: true, evidence: ['artifact:red'] },
        { gateId: 'gate:green', commit: finalHead, passed: true, evidence: ['artifact:green'] },
      ],
      commits: [
        { kind: 'checkpoint', commit: baseline },
        { kind: 'delivery', commit: finalHead },
      ],
      changeSummary: { filesChanged: 2, insertions: 8, deletions: 1 },
      evidenceRefs: ['artifact:red', 'artifact:green', 'artifact:final-diff'],
    };
    for (const mutation of [
      { activeActivationId: 'activation:implementation:1' },
      { activeCollaborationFrame: { id: 'frame:1' } },
      { pendingEffect: { id: 'effect:gate', kind: 'gate' } },
      { workspaceCompliant: false },
      { lastNodeDelivered: false },
      { requiredGates: [{ gateId: 'gate:red', commit: baseline, passed: false, evidence: ['artifact:red'] }] },
    ]) {
      expect(() => finalizeRun({ ...ready, ...mutation }))
        .toThrow(/activation|frame|effect|workspace|delivery|gate|finaliz/i);
    }
  });

  test('builds a RunResult with branch, final HEAD, commit chain, summary, and evidence', () => {
    const result = finalizeRun({
      runId: 'run:m3',
      branch: 'my-workflow/run-m3',
      finalHead,
      status: 'Finalizing',
      activeActivationId: null,
      activeCollaborationFrame: null,
      pendingEffect: null,
      workspaceCompliant: true,
      lastNodeDelivered: true,
      requiredGates: [
        { gateId: 'gate:red', commit: baseline, passed: true, evidence: ['artifact:red'] },
        { gateId: 'gate:green', commit: finalHead, passed: true, evidence: ['artifact:green'] },
      ],
      commits: [
        { kind: 'checkpoint', commit: baseline },
        { kind: 'delivery', commit: finalHead },
      ],
      changeSummary: { filesChanged: 2, insertions: 8, deletions: 1 },
      evidenceRefs: ['artifact:red', 'artifact:green', 'artifact:final-diff'],
    });

    expect(result).toEqual({
      schemaVersion: '1',
      runId: 'run:m3',
      status: 'Completed',
      branch: 'my-workflow/run-m3',
      finalHead,
      commits: [
        { kind: 'checkpoint', commit: baseline },
        { kind: 'delivery', commit: finalHead },
      ],
      changeSummary: { filesChanged: 2, insertions: 8, deletions: 1 },
      evidenceRefs: ['artifact:red', 'artifact:green', 'artifact:final-diff'],
    });
  });
});
