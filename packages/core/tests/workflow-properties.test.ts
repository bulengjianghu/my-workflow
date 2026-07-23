import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import {
  applyWorkflowEvent,
  assertWorkflowInvariants,
  nextSchedulingDecision,
} from '../src/index.js';
import {
  runningWorkflow,
  withCompletedMainline,
} from './workflow-fixtures.js';

const eventKind = fc.constantFrom(
  'observe',
  'advance',
  'retry',
  'start_effect',
  'resolve_effect',
  'request_collaboration',
  'complete',
  'terminate',
);

const pendingEffectKind = fc.constantFrom(
  'prepare_worktree',
  'start_process',
  'cancel_process',
  'write_artifact',
  'checkpoint',
  'collaboration_delivery',
  'delivery',
  'gate',
  'finalize',
);

describe('M0.3 workflow properties', () => {
  test('arbitrary generated event sequences never break accepted-state invariants', () => {
    fc.assert(
      fc.property(
        fc.array(eventKind, { maxLength: 100 }),
        fc.array(fc.nat({ max: 1_000_000 }), { minLength: 100, maxLength: 100 }),
        (kinds, entropy) => {
          let run = runningWorkflow();
          let previousCurrentIndex = 0;

          kinds.forEach((kind, index) => {
            const suffix = `${index}-${entropy[index]}`;
            const activeActivationId = run.state.activeActivationId;
            const pendingEffectId = run.state.pendingEffect?.id;
            const event =
              kind === 'advance'
                ? {
                    type: 'advance' as const,
                    from: run.state.currentNodeId,
                    to: 'implementation',
                    activationId: `activation-${suffix}`,
                    attemptId: `attempt-${suffix}`,
                  }
                : kind === 'retry'
                  ? {
                      type: 'retry_started' as const,
                      activationId: activeActivationId ?? 'missing',
                      attemptId: `attempt-${suffix}`,
                    }
                  : kind === 'start_effect'
                    ? {
                        type: 'effect_started' as const,
                        effect: {
                          schemaVersion: '1' as const,
                          id: `effect-${suffix}`,
                          kind: 'delivery' as const,
                          intentHash: `sha256:${'a'.repeat(64)}`,
                          createdAtSequence: index,
                        },
                      }
                    : kind === 'resolve_effect'
                      ? {
                          type: 'effect_resolved' as const,
                          effectId: pendingEffectId ?? `missing-${suffix}`,
                          result: 'succeeded' as const,
                        }
                      : kind === 'request_collaboration'
                        ? {
                            type: 'collaboration_requested' as const,
                            frameId: `frame-${suffix}`,
                            collaboratorNodeId: 'test',
                          }
                        : kind === 'complete'
                          ? {
                              type: 'attempt_completed' as const,
                              activationId: activeActivationId ?? 'missing',
                            }
                          : kind === 'terminate'
                            ? {
                                type: 'run_terminated' as const,
                                status: 'Failed' as const,
                              }
                            : { type: 'observe' as const };

            try {
              run = applyWorkflowEvent(run, event);
            } catch {
              // Invalid generated commands are rejected atomically; the prior state remains.
            }

            expect(() => assertWorkflowInvariants(run)).not.toThrow();
            const currentIndex = run.revision.linearOrder.indexOf(
              run.state.currentNodeId,
            );
            expect(currentIndex).toBeGreaterThanOrEqual(previousCurrentIndex);
            previousCurrentIndex = currentIndex;
            expect(
              run.activations.filter(({ status }) => status === 'active'),
            ).toHaveLength(run.state.activeActivationId === null ? 0 : 1);
            expect(
              new Set(run.activations.map(({ id }) => id)).size,
            ).toBe(run.activations.length);
            expect(new Set(run.attempts.map(({ id }) => id)).size).toBe(
              run.attempts.length,
            );
            expect(
              Array.isArray(run.state.activeCollaborationFrame)
                ? run.state.activeCollaborationFrame.length
                : run.state.activeCollaborationFrame === null
                  ? 0
                  : 1,
            ).toBeLessThanOrEqual(1);
          });
        },
      ),
      { numRuns: 200 },
    );
  });

  test('all generated collaboration round counters are bounded by frozen authorization', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20 }), (rounds) => {
        const run = runningWorkflow();
        run.state.currentNodeId = 'implementation';
        run.activations[0]!.nodeId = 'implementation';
        run.state.collaborationRounds = { implementation: rounds };
        if (rounds <= 2) {
          expect(() => assertWorkflowInvariants(run)).not.toThrow();
        } else {
          expect(() => assertWorkflowInvariants(run)).toThrowError(
            expect.objectContaining({ code: 'COLLABORATION_ROUNDS_EXCEEDED' }),
          );
        }
      }),
    );
  });

  test('every generated legal state has exactly one deterministic decision', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 7 }),
        (caseIndex) => {
          const run = caseIndex === 0
            ? withCompletedMainline()
            : runningWorkflow();
          if (caseIndex === 1) {
            run.state.status = 'WaitingForUser';
          } else if (caseIndex === 2 || caseIndex === 3) {
            run.state.status = caseIndex === 2 ? 'Preparing' : 'Finalizing';
            run.state.pendingEffect = {
              schemaVersion: '1',
              id: `effect-${caseIndex}`,
              kind: caseIndex === 2 ? 'prepare_worktree' : 'finalize',
              intentHash: `sha256:${'a'.repeat(64)}`,
              createdAtSequence: 1,
            };
          } else if (caseIndex >= 4) {
            run.state.status = [
              'Completed',
              'Failed',
              'Cancelled',
              'Interrupted',
            ][caseIndex - 4]!;
            run.state.activeActivationId = null;
            run.activations[0]!.status = 'inactive';
          }
          assertWorkflowInvariants(run);
          const first = nextSchedulingDecision(run);
          const second = nextSchedulingDecision(structuredClone(run));
          expect(first).toEqual(second);
          expect(first).toHaveProperty('type');
        },
      ),
    );
  });

  test('every generated illegal state fails with one deterministic error', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('unknown_status', 'unknown_current', 'missing_active'),
        (kind) => {
          const run = runningWorkflow();
          if (kind === 'unknown_status') {
            run.state.status = 'Unknown';
          } else if (kind === 'unknown_current') {
            run.state.currentNodeId = 'ghost';
          } else {
            run.state.activeActivationId = null;
          }
          const capture = () => {
            try {
              assertWorkflowInvariants(run);
              nextSchedulingDecision(run);
              return { succeeded: true };
            } catch (error) {
              return {
                succeeded: false,
                code: (error as Error & { code?: string }).code,
                message: (error as Error).message,
              };
            }
          };
          const first = capture();
          expect(first).toEqual(capture());
          expect(first).toMatchObject({ succeeded: false });
        },
      ),
    );
  });

  test('generated legal barrier combinations always yield one decision', () => {
    fc.assert(
      fc.property(
        fc.record({
          mode: fc.constantFrom('pending', 'retry', 'completed', 'frame'),
          restored: fc.boolean(),
          delivered: fc.boolean(),
          gated: fc.boolean(),
          frameStage: fc.integer({ min: 0, max: 4 }),
          reviewConfigured: fc.boolean(),
        }),
        ({ mode, restored, delivered, gated, frameStage, reviewConfigured }) => {
          const run = runningWorkflow();
          if (mode === 'pending') {
            run.state.pendingEffect = {
              schemaVersion: '1',
              id: 'effect-generated',
              kind: 'delivery',
              intentHash: `sha256:${'a'.repeat(64)}`,
              createdAtSequence: 1,
            };
          } else if (mode === 'retry') {
            run.attempts[0]!.status = 'failed';
            run.records.retryApprovedActivationIds.push('activation-test-1');
            if (restored) {
              run.records.restoredActivationIds.push('activation-test-1');
            }
          } else if (mode === 'completed') {
            run.records.outcomeByActivation['activation-test-1'] = {
              schemaVersion: '1',
              type: 'completed',
              output: { summary: 'done', data: {} },
            };
            if (delivered) {
              run.records.deliveryByActivation['activation-test-1'] = {
                commit: 'a'.repeat(40),
              };
              if (gated) {
                run.records.requiredGatePassedActivationIds.push(
                  'activation-test-1',
                );
              }
            }
          } else {
            run.state.activeCollaborationFrame = {
              id: 'frame-generated',
              requesterActivationId: 'activation-test-1',
              requesterNodeId: 'test',
              collaboratorNodeId: 'test',
              round: 1,
              ...(reviewConfigured
                ? { roleReviewPolicyId: 'review:generated' }
                : {}),
            };
            if (frameStage >= 1) {
              run.records.hardCheckPassedFrameIds.push('frame-generated');
            }
            if (frameStage >= 2) {
              run.records.checkpointByFrame['frame-generated'] = {
                commit: 'a'.repeat(40),
              };
            }
            if (frameStage >= 3 && reviewConfigured) {
              run.records.roleReviewByFrame['frame-generated'] = {
                disposition: 'admit',
              };
            }
            if (frameStage === 2 && !reviewConfigured) {
              run.records.admissionByFrame['frame-generated'] = {
                disposition: 'wait_for_user',
              };
            }
            if (frameStage >= 3) {
              run.records.admissionByFrame['frame-generated'] = {
                disposition: frameStage === 3 ? 'wait_for_user' : 'admit',
              };
            }
          }
          const first = nextSchedulingDecision(run);
          expect(first).toEqual(nextSchedulingDecision(structuredClone(run)));
          expect(first).toHaveProperty('type');
        },
      ),
      { numRuns: 300 },
    );
  });

  test('generated illegal barrier combinations fail deterministically', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          'unknown_current_pending',
          'terminal_active',
          'negative_round',
          'fractional_round',
        ),
        (kind) => {
          const run = runningWorkflow();
          if (kind === 'unknown_current_pending') {
            run.state.currentNodeId = 'ghost';
            run.state.pendingEffect = {
              id: 'effect',
              kind: 'delivery',
            };
          } else if (kind === 'terminal_active') {
            run.state.status = 'Completed';
          } else {
            run.state.collaborationRounds = {
              implementation: kind === 'negative_round' ? -1 : 0.5,
            };
          }
          const capture = () => {
            try {
              assertWorkflowInvariants(run);
              nextSchedulingDecision(run);
              return { success: true };
            } catch (error) {
              return {
                success: false,
                code: (error as Error & { code?: string }).code,
              };
            }
          };
          const result = capture();
          expect(result).toEqual(capture());
          expect(result.success).toBe(false);
        },
      ),
    );
  });

  test('generated effects start if and only if their kind matches the next decision', () => {
    fc.assert(
      fc.property(
        fc.record({
          authorized: fc.constantFrom(
            'delivery',
            'gate',
            'checkpoint',
            'start_process',
          ),
          attempted: pendingEffectKind,
        }),
        ({ authorized, attempted }) => {
          const run = authorized === 'delivery'
            ? withCompletedMainline()
            : authorized === 'gate'
              ? withCompletedMainline({ delivery: true })
              : runningWorkflow();
          if (authorized === 'checkpoint') {
            run.state.activeCollaborationFrame = {
              id: 'frame-generated',
              requesterActivationId: 'activation-test-1',
              requesterNodeId: 'test',
              collaboratorNodeId: 'test',
              round: 1,
            };
            run.records.hardCheckPassedFrameIds.push('frame-generated');
          } else if (authorized === 'start_process') {
            run.attempts[0]!.status = 'failed';
            run.records.retryApprovedActivationIds.push('activation-test-1');
            run.records.restoredActivationIds.push('activation-test-1');
          }

          const decision = nextSchedulingDecision(run);
          expect(decision.type).toBe(
            authorized === 'start_process'
              ? 'start_attempt'
              : `request_${authorized}`,
          );
          const start = () =>
            applyWorkflowEvent(run, {
              type: 'effect_started',
              effect: {
                schemaVersion: '1',
                id: `effect-${attempted}`,
                kind: attempted,
                intentHash: `sha256:${'a'.repeat(64)}`,
                createdAtSequence: 1,
              },
            });
          if (attempted === authorized) {
            expect(start().state.pendingEffect).toMatchObject({
              kind: authorized,
            });
          } else {
            expect(start).toThrowError(
              expect.objectContaining({ code: 'EFFECT_NOT_DECIDED' }),
            );
          }
        },
      ),
    );
  });

  test('generated effect resolutions map every lifecycle result to a legal state', () => {
    fc.assert(
      fc.property(
        fc.record({
          phase: fc.constantFrom('Preparing', 'Finalizing'),
          result: fc.constantFrom(
            'succeeded',
            'failed',
            'unknown',
            'mystery',
          ),
        }),
        ({ phase, result }) => {
          const run = phase === 'Preparing'
            ? withCompletedMainline()
            : withCompletedMainline({
                current: 'implementation',
                delivery: true,
                gate: true,
              });
          if (phase === 'Finalizing') {
            run.activations[0]!.status = 'inactive';
            run.attempts[0]!.status = 'completed';
          }
          const kind = phase === 'Preparing' ? 'prepare_worktree' : 'finalize';
          run.state.status = phase;
          run.state.pendingEffect = {
            schemaVersion: '1',
            id: 'effect-generated',
            kind,
            intentHash: `sha256:${'a'.repeat(64)}`,
            createdAtSequence: 1,
          };

          if (result === 'mystery') {
            const before = structuredClone(run);
            expect(() =>
              applyWorkflowEvent(run, {
                type: 'effect_resolved',
                effectId: 'effect-generated',
                result,
              }),
            ).toThrowError(
              expect.objectContaining({ code: 'INVALID_EFFECT_RESULT' }),
            );
            expect(run).toEqual(before);
            return;
          }

          const resolved = applyWorkflowEvent(run, {
            type: 'effect_resolved',
            effectId: 'effect-generated',
            result,
          });
          const expectedStatus =
            result === 'succeeded'
              ? phase === 'Preparing'
                ? 'Running'
                : 'Completed'
              : result === 'failed'
                ? 'Failed'
                : 'Interrupted';
          expect(resolved.state.status).toBe(expectedStatus);
          expect(() => assertWorkflowInvariants(resolved)).not.toThrow();
          expect(nextSchedulingDecision(resolved)).toEqual(
            expectedStatus === 'Running'
              ? {
                  type: 'request_delivery',
                  activationId: 'activation-test-1',
                }
              : { type: 'finish', status: expectedStatus },
          );
        },
      ),
    );
  });
});
