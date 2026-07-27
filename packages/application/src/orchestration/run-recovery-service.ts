import type {
  JsonObject,
  RunLeaseStore,
  RunOrchestrationStore,
} from './ports.js';
import { reconcilePendingEffect } from '../run/run-control.js';
import type { RunOrchestrator } from './run-orchestrator.js';

function addMilliseconds(date: Date, milliseconds: number): string {
  return new Date(date.getTime() + milliseconds).toISOString();
}

export function createRunRecoveryService(dependencies: {
  readonly runStore: RunOrchestrationStore & RunLeaseStore;
  readonly orchestrator: RunOrchestrator;
  readonly clock: () => Date;
  readonly processCancellation?: {
    terminateProcessTree(input: {
      readonly runId: string;
      readonly effectId: string;
      readonly processId?: string;
      readonly processGroupId?: number;
    }): Promise<{
      readonly ownershipConfirmed: boolean;
      readonly survivingProcessIds: readonly number[];
      readonly signals: readonly string[];
    }>;
  };
}) {
  return {
    async resumeInterruptedRuns(command: {
      readonly utilityOwnerId: string;
      readonly leaseTtlMs: number;
    }): Promise<JsonObject[]> {
      if (
        !Number.isSafeInteger(command.leaseTtlMs)
        || command.leaseTtlMs < 1
      ) {
        throw new Error('recovery lease TTL must be a positive integer');
      }
      const now = dependencies.clock();
      const candidates = await dependencies.runStore.listRecoverableRuns?.({
        now: now.toISOString(),
      }) ?? [];
      const results: JsonObject[] = [];
      for (const run of candidates) {
        const lease = await dependencies.runStore.acquireRunLease?.({
          runId: run.runId,
          ownerId: command.utilityOwnerId,
          acquiredAt: now.toISOString(),
          expiresAt: addMilliseconds(now, command.leaseTtlMs),
        });
        if (lease !== undefined && !lease.acquired) continue;
        try {
          const state = run.state as Readonly<Record<string, unknown>>;
          if (state.pendingEffect !== null && state.pendingEffect !== undefined) {
            const pending = state.pendingEffect as Readonly<Record<string, unknown>>;
            const records = run.records as
              | Readonly<Record<string, unknown>>
              | undefined;
            const activeProcess = records?.activeProcess as
              | Readonly<Record<string, unknown>>
              | null
              | undefined;
            let orphanTerminated = false;
            if (
              pending.kind === 'start_process'
              && activeProcess !== null
              && activeProcess !== undefined
              && dependencies.processCancellation !== undefined
            ) {
              const proof = await dependencies.processCancellation
                .terminateProcessTree({
                  runId: run.runId,
                  effectId: String(activeProcess.effectId),
                  processId: String(activeProcess.processId),
                  processGroupId: Number(activeProcess.processGroupId),
                });
              if (
                !proof.ownershipConfirmed
                || proof.survivingProcessIds.length > 0
              ) {
                throw new Error(
                  'recovery could not prove orphan process tree termination',
                );
              }
              orphanTerminated = true;
            }
            const durableEffect = (run.effects ?? []).find(({ intent }) => {
              const candidate = intent as Readonly<Record<string, unknown>>;
              return candidate.id === pending.id
                && candidate.intentHash === pending.intentHash;
            });
            const reconciliation = reconcilePendingEffect({
              effect: pending as unknown as Parameters<
                typeof reconcilePendingEffect
              >[0]['effect'],
              proof: durableEffect?.result,
              execute: () => undefined,
            });
            if (reconciliation.disposition === 'completed') {
              await dependencies.runStore.commitEffectTransition({
                runId: run.runId,
                expectedVersion: run.version,
                nextState: { ...state, pendingEffect: null },
                audit: {
                  sequence: run.audit.length + 1,
                  type: 'EffectCompletionReconciled',
                  effectId: String(pending.id),
                },
              });
              results.push({
                runId: run.runId,
                status: String(state.status ?? 'Running'),
              });
              continue;
            }
            const interrupted = await dependencies.runStore.commitEffectTransition({
              runId: run.runId,
              expectedVersion: run.version,
              nextState: {
                ...state,
                status: 'Interrupted',
                activeActivationId: null,
                pendingEffect: null,
              },
              audit: {
                sequence: run.audit.length + 1,
                type: orphanTerminated
                  ? 'OrphanProcessTerminated'
                  : 'RecoveryEvidenceIncomplete',
              },
            });
            results.push({
              runId: interrupted.runId,
              status: 'Interrupted',
            });
          } else {
            results.push(await dependencies.orchestrator.runUntilStable({
              runId: run.runId,
            }));
          }
        } finally {
          await dependencies.runStore.releaseRunLease?.({
            runId: run.runId,
            ownerId: command.utilityOwnerId,
            ...(lease?.leaseToken === undefined
              ? {}
              : { leaseToken: lease.leaseToken }),
            ...(lease?.generation === undefined
              ? {}
              : { generation: lease.generation }),
          });
        }
      }
      return results;
    },
  };
}
