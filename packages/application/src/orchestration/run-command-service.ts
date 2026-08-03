import { canonicalHash } from '@my-workflow/core';

import { resolveHumanDecision } from '../run/human-decision.js';
import { prepareRun as executePrepareRun } from '../run/prepare-run.js';
import type {
  CommandClaimStore,
  JsonObject,
  RunEffectExecutor,
  RunLeaseStore,
  RunOrchestrationStore,
  StoredRunFacts,
} from './ports.js';
import {
  createRunOrchestrator,
  type RunOrchestrator,
} from './run-orchestrator.js';
import { createRunRecoveryService } from './run-recovery-service.js';

interface RunCommand {
  readonly schemaVersion: '1';
  readonly idempotencyKey: string;
  readonly runId: string;
  readonly utilityOwnerId: string;
}

function assertCommand(command: RunCommand): void {
  if (
    command.schemaVersion !== '1'
    || command.idempotencyKey.length === 0
    || command.runId.length === 0
    || command.utilityOwnerId.length === 0
  ) {
    throw new Error('run command schema is invalid');
  }
}

function addMilliseconds(date: Date, milliseconds: number): string {
  return new Date(date.getTime() + milliseconds).toISOString();
}

type ServiceStore = CommandClaimStore & RunLeaseStore & Partial<RunOrchestrationStore>;
type PrepareDependencies = Parameters<typeof executePrepareRun>[0];
type DecisionInput = Parameters<typeof resolveHumanDecision>[0];

export function createRunCommandService(dependencies: {
  readonly runStore: ServiceStore;
  readonly orchestrator?: RunOrchestrator;
  readonly effectExecutor?: RunEffectExecutor;
  readonly idGenerator?: () => string;
  readonly clock?: () => Date;
  readonly utilityOwnerId?: string;
  readonly leaseTtlMs?: number;
  readonly prepareRun?: (command: unknown) => Promise<unknown>;
  readonly cancelRun?: (command: unknown) => Promise<unknown>;
  readonly submitHumanDecision?: (command: unknown) => Promise<unknown>;
  readonly recoverInterruptedRuns?: (command: {
    readonly utilityOwnerId: string;
    readonly leaseTtlMs: number;
  }) => Promise<unknown>;
  readonly revisionReader?: PrepareDependencies['revisionReader'];
  readonly referenceValidator?: PrepareDependencies['referenceValidator'];
  readonly workspace?: PrepareDependencies['workspace'];
  readonly executionCatalog?: PrepareDependencies['executionCatalog'];
  readonly adapterRegistry?: PrepareDependencies['adapterRegistry'];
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
  readonly decisionStore?: {
    getDecisionContext(input: {
      readonly runId: string;
      readonly decisionPointId: string;
    }): Promise<{
      readonly point: DecisionInput['point'];
      readonly priorResponses: DecisionInput['priorResponses'];
      readonly runVersion: number;
    } | undefined>;
    commitDecisionResolution(input: {
      readonly runId: string;
      readonly expectedVersion: number;
      readonly point: DecisionInput['point'];
      readonly response: DecisionInput['response'];
      readonly resolution: ReturnType<typeof resolveHumanDecision>;
    }): Promise<StoredRunFacts>;
  };
}) {
  const clock = dependencies.clock ?? (() => new Date());
  const orchestrationStore = dependencies.runStore as RunOrchestrationStore & RunLeaseStore;
  const orchestrator = dependencies.orchestrator ?? createRunOrchestrator({
    runStore: orchestrationStore,
    effectExecutor: dependencies.effectExecutor
      ?? {
        execute: async () => {
          throw new Error('run effect executor is not configured');
        },
      },
    idGenerator: dependencies.idGenerator
      ?? (() => {
        throw new Error('run ID generator is not configured');
      }),
    clock,
  });
  const recovery = createRunRecoveryService({
    runStore: orchestrationStore,
    orchestrator,
    clock,
    ...(dependencies.processCancellation === undefined
      ? {}
      : { processCancellation: dependencies.processCancellation }),
  });

  const assertOwnership = async (
    runId: string,
    utilityOwnerId: string,
  ): Promise<void> => {
    const ownership = await dependencies.runStore.getRunOwnership?.(runId);
    if (
      ownership === undefined
      || ownership.utilityOwnerId !== utilityOwnerId
    ) {
      throw new Error('run ownership does not belong to this Utility writer');
    }
  };

  const idempotent = async (
    command: RunCommand,
    operation: () => Promise<unknown>,
  ): Promise<unknown> => {
    assertCommand(command);
    const requestHash = canonicalHash(command, '1');
    const claim = await dependencies.runStore.claimCommand({
      commandId: command.idempotencyKey,
      requestHash,
    });
    if (claim.disposition === 'replay') return structuredClone(claim.result);
    if (claim.disposition === 'wait') {
      const persisted = await dependencies.runStore.getCommandResult(
        command.idempotencyKey,
        requestHash,
      );
      return structuredClone(persisted ?? await claim.result);
    }
    try {
      const result = await operation();
      await dependencies.runStore.completeCommand({
        commandId: command.idempotencyKey,
        result,
      });
      return result;
    } catch (error) {
      await dependencies.runStore.failCommand?.({
        commandId: command.idempotencyKey,
      });
      throw error;
    }
  };

  return {
    async prepareRun(command: unknown) {
      if (dependencies.prepareRun !== undefined) {
        return await dependencies.prepareRun(command);
      }
      if (
        dependencies.revisionReader !== undefined
        && dependencies.referenceValidator !== undefined
        && dependencies.workspace !== undefined
        && dependencies.idGenerator !== undefined
      ) {
        return await executePrepareRun({
          revisionReader: dependencies.revisionReader,
          referenceValidator: dependencies.referenceValidator,
          workspace: dependencies.workspace,
          ...(dependencies.executionCatalog === undefined
            ? {}
            : { executionCatalog: dependencies.executionCatalog }),
          ...(dependencies.adapterRegistry === undefined
            ? {}
            : { adapterRegistry: dependencies.adapterRegistry }),
          runStore: dependencies.runStore as PrepareDependencies['runStore'],
          idGenerator: dependencies.idGenerator,
          clock,
        }, command as Parameters<typeof executePrepareRun>[1]);
      }
      throw new Error(
        `${executePrepareRun.name} dependencies are not configured in this composition`,
      );
    },

    async startRun(command: RunCommand) {
      return await idempotent(command, async () => {
        await assertOwnership(command.runId, command.utilityOwnerId);
        const now = clock();
        const ttl = dependencies.leaseTtlMs ?? 30_000;
        const lease = await dependencies.runStore.acquireRunLease?.({
          runId: command.runId,
          ownerId: command.utilityOwnerId,
          acquiredAt: now.toISOString(),
          expiresAt: addMilliseconds(now, ttl),
        });
        if (lease !== undefined && !lease.acquired) {
          throw new Error('run lease is owned by another Utility writer');
        }
        let expectedExpiresAt = lease?.expiresAt;
        let renewal: Promise<void> | undefined;
        let renewalError: unknown;
        const leaseToken = lease?.leaseToken;
        const leaseGeneration = lease?.generation;
        const renewalInterval = lease === undefined
          || dependencies.runStore.renewRunLease === undefined
          || leaseToken === undefined
          || leaseGeneration === undefined
          ? undefined
          : setInterval(() => {
            if (renewal !== undefined) return;
            const renewedAt = clock();
            const nextExpiresAt = addMilliseconds(renewedAt, ttl);
            renewal = dependencies.runStore.renewRunLease!({
              runId: command.runId,
              ownerId: command.utilityOwnerId,
              expectedExpiresAt: expectedExpiresAt!,
              renewedAt: renewedAt.toISOString(),
              expiresAt: nextExpiresAt,
              leaseToken,
              generation: leaseGeneration,
            }).then((result) => {
              if (!result.renewed) {
                throw new Error('run lease renewal lost its fencing token');
              }
              expectedExpiresAt = result.expiresAt;
            }).catch((error: unknown) => {
              renewalError = error;
            }).finally(() => {
              renewal = undefined;
            });
          }, Math.max(1, Math.floor(ttl * 2 / 3)));
        try {
          const result = await orchestrator.runUntilStable({ runId: command.runId });
          if (renewal !== undefined) await renewal;
          if (renewalError !== undefined) throw renewalError;
          return result;
        } finally {
          if (renewalInterval !== undefined) clearInterval(renewalInterval);
          if (renewal !== undefined) await renewal;
          await dependencies.runStore.releaseRunLease?.({
            runId: command.runId,
            ownerId: command.utilityOwnerId,
            ...(lease?.leaseToken === undefined
              ? {}
              : { leaseToken: lease.leaseToken }),
            ...(lease?.generation === undefined
              ? {}
              : { generation: lease.generation }),
          });
        }
      });
    },

    async cancelRun(command: RunCommand & JsonObject) {
      await assertOwnership(command.runId, command.utilityOwnerId);
      if (
        dependencies.cancelRun === undefined
        && dependencies.processCancellation === undefined
      ) {
        throw new Error('cancelRun effect composition is not configured');
      }
      return await idempotent(command, async () => {
        const before = await dependencies.runStore.getRun?.(command.runId);
        const result = dependencies.cancelRun === undefined
          ? await (async () => {
            if (before === undefined) {
              throw new Error(`run not found: ${command.runId}`);
            }
            const state = before.state as Readonly<Record<string, unknown>>;
            const records = before.records as Readonly<Record<string, unknown>> | undefined;
            const activeProcess = records?.activeProcess as
              | Readonly<Record<string, unknown>>
              | null
              | undefined;
            const pendingEffect = state.pendingEffect as
              | Readonly<Record<string, unknown>>
              | null
              | undefined;
            const processEffectId = activeProcess?.effectId
              ?? (
                pendingEffect?.kind === 'start_process'
                  ? pendingEffect.id
                  : undefined
              );
            if (typeof processEffectId === 'string') {
              await orchestrationStore.requestCancellation?.({
                runId: command.runId,
                effectId: processEffectId,
              });
              const proof = await dependencies.processCancellation!
                .terminateProcessTree({
                  runId: command.runId,
                  effectId: processEffectId,
                  ...(activeProcess === null || activeProcess === undefined
                    ? {}
                    : {
                      processId: String(activeProcess.processId),
                      processGroupId: Number(activeProcess.processGroupId),
                    }),
                });
              if (
                proof.ownershipConfirmed !== true
                || !Array.isArray(proof.survivingProcessIds)
                || proof.survivingProcessIds.length > 0
              ) {
                throw new Error(
                  'process tree is still alive or has surviving descendants',
                );
              }
            }
            const latest = await dependencies.runStore.getRun?.(command.runId);
            if (latest === undefined) {
              throw new Error(`run not found: ${command.runId}`);
            }
            const latestState = latest.state as Readonly<Record<string, unknown>>;
            if (latestState.status === 'Cancelled') {
              return { runId: command.runId, status: 'Cancelled' };
            }
            const persisted = await orchestrationStore.commitEffectTransition({
              runId: command.runId,
              expectedVersion: latest.version,
              nextState: {
                ...latestState,
                status: 'Cancelled',
                activeActivationId: null,
                activeCollaborationFrame: null,
                pendingEffect: null,
              },
              audit: {
                sequence: latest.audit.reduce<number>((maximum, value) => {
                  const candidate = typeof value === 'object' && value !== null
                    ? Reflect.get(value, 'sequence')
                    : undefined;
                  return typeof candidate === 'number'
                    ? Math.max(maximum, candidate)
                    : maximum;
                }, 0) + 1,
                type: 'RunCancelled',
                processTreeAlive: false,
              },
            });
            return {
              runId: persisted.runId,
              status: 'Cancelled',
            };
          })()
          : await dependencies.cancelRun(command);
        const pending = before === undefined
          ? undefined
          : Reflect.get(before.state as object, 'pendingEffect');
        if (
          dependencies.cancelRun !== undefined
          &&
          typeof pending === 'object'
          && pending !== null
          && Reflect.get(pending, 'kind') === 'start_process'
          && typeof result === 'object'
          && result !== null
          && Reflect.get(result, 'status') === 'Cancelled'
        ) {
          const proof = Reflect.get(result, 'cancellationProof');
          const survivors = typeof proof === 'object' && proof !== null
            ? Reflect.get(proof, 'survivingProcessIds')
            : undefined;
          if (!Array.isArray(survivors) || survivors.length > 0) {
            throw new Error(
              'process tree still has surviving processes; cancellation is not terminal',
            );
          }
        }
        return result;
      });
    },

    async submitHumanDecision(command: RunCommand & JsonObject) {
      await assertOwnership(command.runId, command.utilityOwnerId);
      if (
        dependencies.submitHumanDecision === undefined
        && dependencies.decisionStore === undefined
      ) {
        throw new Error('submitHumanDecision composition is not configured');
      }
      return await idempotent(command, async () => {
        const resolution = dependencies.submitHumanDecision === undefined
          ? await (async () => {
            const response = command.response as DecisionInput['response'];
            const decisionPointId = typeof response === 'object'
              && response !== null
              ? Reflect.get(response, 'decisionPointId')
              : undefined;
            if (typeof decisionPointId !== 'string') {
              throw new Error('human decision response schema is invalid');
            }
            const context = await dependencies.decisionStore!
              .getDecisionContext({
                runId: command.runId,
                decisionPointId,
              });
            if (context === undefined) {
              throw new Error('human decision point is not open');
            }
            const resolved = resolveHumanDecision({
              point: context.point,
              priorResponses: context.priorResponses,
              response,
            });
            await dependencies.decisionStore!.commitDecisionResolution({
              runId: command.runId,
              expectedVersion: context.runVersion,
              point: context.point,
              response: resolved.response,
              resolution: resolved,
            });
            return {
              runId: command.runId,
              status: resolved.status,
            };
          })()
          : await dependencies.submitHumanDecision(command);
        const status = String(
          typeof resolution === 'object' && resolution !== null
            ? Reflect.get(resolution, 'status')
            : '',
        );
        if (['Completed', 'Failed', 'Cancelled', 'Interrupted'].includes(status)) {
          return resolution;
        }
        return await orchestrator.runUntilStable({ runId: command.runId });
      });
    },

    async resumeInterruptedRuns(command: {
      readonly schemaVersion: '1';
      readonly utilityOwnerId: string;
      readonly leaseTtlMs: number;
    }) {
      if (command.schemaVersion !== '1') {
        throw new Error('recovery command schema is invalid');
      }
      return dependencies.recoverInterruptedRuns === undefined
        ? await recovery.resumeInterruptedRuns(command)
        : await dependencies.recoverInterruptedRuns(command);
    },

    async getRunOwnership(command: {
      readonly runId: string;
    }) {
      return await dependencies.runStore.getRunOwnership?.(command.runId);
    },
  };
}
