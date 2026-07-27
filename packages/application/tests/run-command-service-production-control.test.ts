import { describe, expect, test, vi } from 'vitest';

import { createRunCommandService } from '../src/index.js';

type Json = Record<string, unknown>;

function commandStoreFixture(status: 'Running' | 'WaitingForUser') {
  const run = {
    runId: 'run:production-control',
    version: 3,
    snapshot: {
      schemaVersion: '1',
      utilityOwnerId: 'utility:control',
    },
    state: {
      status,
      currentNodeId: 'implementation',
      activeActivationId: 'activation:implementation:1',
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    audit: [
      { sequence: 1, type: 'RunPrepared' },
      { sequence: 2, type: 'RunStarted' },
      { sequence: 3, type: status === 'WaitingForUser'
        ? 'HumanDecisionOpened'
        : 'ProcessStarted' },
    ],
    records: {
      activeProcess: status === 'Running'
        ? {
            processId: 'process:implementation:1',
            effectId: 'effect:start:implementation:1',
            processGroupId: 4123,
          }
        : null,
    },
  };
  const commandResults = new Map<string, unknown>();
  const commandHashes = new Map<string, string>();
  const commitEffectTransition = vi.fn(async (input: Json) => {
    if (input.expectedVersion !== run.version) {
      throw new Error('run version CAS conflict');
    }
    run.version += 1;
    run.state = structuredClone(input.nextState as typeof run.state);
    run.audit.push(structuredClone(input.audit as never));
    return structuredClone(run);
  });
  return {
    run,
    runStore: {
      getRun: async (runId: string) =>
        runId === run.runId ? structuredClone(run) : undefined,
      getRunOwnership: async (runId: string) =>
        runId === run.runId
          ? { runId, utilityOwnerId: 'utility:control' }
          : undefined,
      claimCommand: async (input: {
        commandId: string;
        requestHash: string;
      }) => {
        const priorHash = commandHashes.get(input.commandId);
        if (priorHash !== undefined && priorHash !== input.requestHash) {
          throw new Error('idempotency command conflict');
        }
        if (commandResults.has(input.commandId)) {
          return {
            disposition: 'replay' as const,
            result: structuredClone(commandResults.get(input.commandId)),
          };
        }
        commandHashes.set(input.commandId, input.requestHash);
        return {
          disposition: 'execute' as const,
          effectId: `effect:command:${input.commandId}`,
        };
      },
      getCommandResult: async (commandId: string) =>
        structuredClone(commandResults.get(commandId)),
      completeCommand: async (input: {
        commandId: string;
        result: unknown;
      }) => {
        commandResults.set(input.commandId, structuredClone(input.result));
      },
      failCommand: async () => undefined,
      commitEffectTransition,
    },
  };
}

function cancellationCommand() {
  return {
    schemaVersion: '1' as const,
    idempotencyKey: 'command:cancel:production',
    runId: 'run:production-control',
    utilityOwnerId: 'utility:control',
    reason: 'user_requested',
  };
}

describe('M3 production RunCommandService cancellation composition', () => {
  test('persists Cancelled only after the owned process tree has zero survivors', async () => {
    const fixture = commandStoreFixture('Running');
    const terminateProcessTree = vi.fn(async () => ({
      schemaVersion: '1' as const,
      processId: 'process:implementation:1',
      effectId: 'effect:start:implementation:1',
      signals: ['SIGTERM'],
      survivingProcessIds: [] as number[],
      ownershipConfirmed: true,
    }));
    const service = createRunCommandService({
      runStore: fixture.runStore,
      processCancellation: { terminateProcessTree },
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(),
      },
    });

    const first = await service.cancelRun(cancellationCommand());
    const replay = await service.cancelRun(structuredClone(cancellationCommand()));

    expect(first).toEqual({
      runId: 'run:production-control',
      status: 'Cancelled',
    });
    expect(replay).toEqual(first);
    expect(terminateProcessTree).toHaveBeenCalledOnce();
    expect(terminateProcessTree).toHaveBeenCalledWith({
      runId: 'run:production-control',
      processId: 'process:implementation:1',
      effectId: 'effect:start:implementation:1',
      processGroupId: 4123,
    });
    expect(fixture.run.state).toMatchObject({
      status: 'Cancelled',
      activeActivationId: null,
      pendingEffect: null,
    });
    expect(fixture.run.audit.at(-1)).toMatchObject({
      type: 'RunCancelled',
      processTreeAlive: false,
    });
  });

  test('does not persist a terminal cancellation while any descendant survives', async () => {
    const fixture = commandStoreFixture('Running');
    const terminateProcessTree = vi.fn(async () => ({
      schemaVersion: '1' as const,
      processId: 'process:implementation:1',
      effectId: 'effect:start:implementation:1',
      signals: ['SIGTERM', 'SIGKILL'],
      survivingProcessIds: [4199],
      ownershipConfirmed: true,
    }));
    const service = createRunCommandService({
      runStore: fixture.runStore,
      processCancellation: { terminateProcessTree },
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(),
      },
    });

    await expect(service.cancelRun(cancellationCommand())).rejects.toThrow(
      /process tree.*alive|surviv/i,
    );
    expect(terminateProcessTree).toHaveBeenCalledOnce();
    expect(fixture.run.state.status).toBe('Running');
    expect(fixture.runStore.commitEffectTransition).not.toHaveBeenCalled();
  });
});

function decisionPoint() {
  return {
    schemaVersion: '1' as const,
    id: 'decision:production-control',
    runId: 'run:production-control',
    reason: 'contract_conflict' as const,
    responsibleActivationId: 'activation:implementation:1',
    openedAtSequence: 3,
    options: [
      { id: 'option:continue', action: 'continue' as const, input: 'none' as const },
      { id: 'option:terminate', action: 'cancel' as const, input: 'none' as const },
    ],
  };
}

function decisionCommand(optionId: 'option:continue' | 'option:terminate') {
  return {
    schemaVersion: '1' as const,
    idempotencyKey: `command:decision:${optionId}`,
    runId: 'run:production-control',
    utilityOwnerId: 'utility:control',
    response: {
      schemaVersion: '1' as const,
      decisionPointId: 'decision:production-control',
      optionId,
      idempotencyKey: `response:${optionId}`,
    },
  };
}

describe('M3 production RunCommandService human-decision composition', () => {
  test('persists continue once and resumes the responsible run once', async () => {
    const fixture = commandStoreFixture('WaitingForUser');
    const persistedResponses: unknown[] = [];
    const decisionStore = {
      getDecisionContext: vi.fn(async () => ({
        point: decisionPoint(),
        priorResponses: structuredClone(persistedResponses),
        runVersion: fixture.run.version,
      })),
      commitDecisionResolution: vi.fn(async (input: Json) => {
        persistedResponses.push(structuredClone(input.response));
        fixture.run.version += 1;
        fixture.run.state.status = String(
          Reflect.get(input.resolution as object, 'status'),
        ) as 'WaitingForUser';
        fixture.run.audit.push({
          sequence: fixture.run.audit.length + 1,
          type: 'HumanDecisionResolved',
          response: structuredClone(input.response),
        });
        return structuredClone(fixture.run);
      }),
    };
    const runUntilStable = vi.fn(async () => ({
      runId: fixture.run.runId,
      status: 'Running',
    }));
    const service = createRunCommandService({
      runStore: fixture.runStore,
      decisionStore,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable,
      },
    });

    const first = await service.submitHumanDecision(
      decisionCommand('option:continue'),
    );
    const replay = await service.submitHumanDecision(
      structuredClone(decisionCommand('option:continue')),
    );

    expect(replay).toEqual(first);
    expect(decisionStore.commitDecisionResolution).toHaveBeenCalledOnce();
    expect(persistedResponses).toHaveLength(1);
    expect(runUntilStable).toHaveBeenCalledOnce();
    expect(fixture.run.audit.at(-1)).toMatchObject({
      type: 'HumanDecisionResolved',
      response: {
        decisionPointId: 'decision:production-control',
        optionId: 'option:continue',
      },
    });
  });

  test('persists terminate once and never resumes a terminal run', async () => {
    const fixture = commandStoreFixture('WaitingForUser');
    const persistedResponses: unknown[] = [];
    const decisionStore = {
      getDecisionContext: vi.fn(async () => ({
        point: decisionPoint(),
        priorResponses: structuredClone(persistedResponses),
        runVersion: fixture.run.version,
      })),
      commitDecisionResolution: vi.fn(async (input: Json) => {
        persistedResponses.push(structuredClone(input.response));
        fixture.run.version += 1;
        fixture.run.state.status = 'Cancelled';
        fixture.run.state.activeActivationId = null;
        fixture.run.audit.push({
          sequence: fixture.run.audit.length + 1,
          type: 'HumanDecisionResolved',
          response: structuredClone(input.response),
        });
        return structuredClone(fixture.run);
      }),
    };
    const runUntilStable = vi.fn();
    const service = createRunCommandService({
      runStore: fixture.runStore,
      decisionStore,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable,
      },
    });

    const first = await service.submitHumanDecision(
      decisionCommand('option:terminate'),
    );
    const replay = await service.submitHumanDecision(
      structuredClone(decisionCommand('option:terminate')),
    );

    expect(first).toEqual({
      runId: 'run:production-control',
      status: 'Cancelled',
    });
    expect(replay).toEqual(first);
    expect(decisionStore.commitDecisionResolution).toHaveBeenCalledOnce();
    expect(persistedResponses).toHaveLength(1);
    expect(runUntilStable).not.toHaveBeenCalled();
  });
});
