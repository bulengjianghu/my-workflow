import { describe, expect, test, vi } from 'vitest';

import {
  createHumanDecisionPoint,
  executeDualBaselineGate,
  finalizeRun,
  planRetry,
  resolveHumanDecision,
} from '../../packages/application/src/index.js';

const cleanCommit = '1'.repeat(40);
const deliveredCommit = '2'.repeat(40);
const definitionContentHash = `sha256:${'a'.repeat(64)}`;

describe('M3 complete run without UI', () => {
  test('continues a decision, restores/retries, passes dual baselines, and finalizes auditable output', async () => {
    const audit: Array<Readonly<Record<string, unknown>>> = [];
    const decision = createHumanDecisionPoint({
      runId: 'run:e2e-m3',
      reason: 'contract_conflict',
      responsibleActivationId: 'activation:implementation:1',
      openedAtSequence: 10,
      options: [
        { id: 'option:continue', action: 'continue', input: 'required_text' },
        { id: 'option:cancel', action: 'cancel', input: 'none' },
      ],
      checkpoint: {
        effectId: 'effect:checkpoint-decision',
        commit: cleanCommit,
      },
    });
    audit.push({ type: 'HumanDecisionOpened', id: decision.id });

    const resolved = resolveHumanDecision({
      point: decision,
      priorResponses: [],
      response: {
        schemaVersion: '1',
        decisionPointId: decision.id,
        optionId: 'option:continue',
        input: 'Keep the frozen v1 contract and repair the implementation.',
        idempotencyKey: 'response:e2e-m3',
      },
    });
    audit.push({ type: 'HumanDecisionResolved', response: resolved.response });
    expect(resolved).toMatchObject({
      status: 'Running',
      resumeActivationId: 'activation:implementation:1',
    });

    const restore = planRetry({
      activationId: resolved.resumeActivationId!,
      attemptCount: 1,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'human',
        onExhausted: 'fail',
      },
      restored: false,
      humanApproved: true,
    });
    expect(restore).toEqual({
      type: 'restore',
      activationId: 'activation:implementation:1',
    });
    audit.push({ type: 'ActivationRestored', activationId: restore.activationId });

    const retry = planRetry({
      activationId: restore.activationId,
      attemptCount: 1,
      failurePolicy: {
        schemaVersion: '1',
        maxAttempts: 2,
        retryApproval: 'human',
        onExhausted: 'fail',
      },
      restored: true,
      humanApproved: true,
    });
    expect(retry).toEqual({
      type: 'start_attempt',
      activationId: 'activation:implementation:1',
      attemptNumber: 2,
    });
    audit.push({ ...retry, type: 'AttemptStarted' });

    const onPassed = vi.fn();
    const gates = await executeDualBaselineGate({
      workspace: { currentHead: async () => deliveredCommit },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) => {
          const isClean = input.commit === cleanCommit;
          const effectId = String(input.effectId);
          return {
            gateResult: {
              schemaVersion: '1' as const,
              gateId: 'gate:e2e',
              effectId,
              definitionContentHash,
              commit: String(input.commit),
              status: isClean ? 'failed' as const : 'passed' as const,
              exitCode: isClean ? 1 : 0,
              signal: null,
              timedOut: false,
              startedAt: '2026-07-24T02:03:04.005Z',
              finishedAt: '2026-07-24T02:03:05.006Z',
              evidence: [{
                schemaVersion: '1' as const,
                id: `artifact:${effectId}:stdout`,
                contentHash: `sha256:${'b'.repeat(64)}`,
                sizeBytes: 18,
              }],
            },
            executionCwd: `/managed/validation/${effectId}`,
            verifiedCommit: String(input.commit),
          };
        },
      },
      onPassed,
    }, {
      runId: 'run:e2e-m3',
      runWorktreeRealpath: '/managed/run-e2e-m3',
      expectedCurrentHead: deliveredCommit,
      definitionContentHash,
      gate: {
        schemaVersion: '1',
        id: 'gate:e2e',
        required: true,
        executable: 'pnpm',
        args: ['test:unit'],
        acceptedExitCodes: [0],
        timeoutMs: 60_000,
        onFailure: 'fail',
      },
      baselines: [
        {
          name: 'clean',
          commit: cleanCommit,
          expectation: 'RED',
          expectedExitCodes: [1],
          requiredArtifactIds: ['artifact:effect:e2e-clean:stdout'],
          effectId: 'effect:e2e-clean',
        },
        {
          name: 'wip',
          commit: deliveredCommit,
          expectation: 'GREEN',
          expectedExitCodes: [0],
          requiredArtifactIds: ['artifact:effect:e2e-wip:stdout'],
          effectId: 'effect:e2e-wip',
        },
      ],
    });
    expect(gates.passed).toBe(true);
    expect(onPassed).toHaveBeenCalledOnce();
    audit.push({ type: 'DualBaselineGateCompleted', observations: gates.observations });

    const evidenceRefs = gates.observations.flatMap(({ evidence }) =>
      evidence.map(({ id }) => id));
    const result = finalizeRun({
      runId: 'run:e2e-m3',
      branch: 'my-workflow/run-e2e-m3',
      finalHead: deliveredCommit,
      status: 'Finalizing',
      activeActivationId: null,
      activeCollaborationFrame: null,
      pendingEffect: null,
      workspaceCompliant: true,
      lastNodeDelivered: true,
      requiredGates: gates.observations.map((observation) => ({
        gateId: `${observation.name}:gate:e2e`,
        commit: observation.commit,
        passed: observation.matched,
        evidence: observation.evidence.map(({ id }) => id),
      })),
      commits: [
        { kind: 'checkpoint', commit: cleanCommit },
        { kind: 'delivery', commit: deliveredCommit },
      ],
      changeSummary: { filesChanged: 1, insertions: 4, deletions: 1 },
      evidenceRefs,
    });
    audit.push({ type: 'RunFinalized', result });

    expect(result).toMatchObject({
      schemaVersion: '1',
      runId: 'run:e2e-m3',
      status: 'Completed',
      branch: 'my-workflow/run-e2e-m3',
      finalHead: deliveredCommit,
    });
    expect(result.commits).toHaveLength(2);
    expect(result.evidenceRefs).toHaveLength(2);
    expect(audit.map(({ type }) => type)).toEqual([
      'HumanDecisionOpened',
      'HumanDecisionResolved',
      'ActivationRestored',
      'AttemptStarted',
      'DualBaselineGateCompleted',
      'RunFinalized',
    ]);
  });
});
