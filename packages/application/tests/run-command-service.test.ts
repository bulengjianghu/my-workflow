import { describe, expect, test, vi } from 'vitest';

import { createRunCommandService } from '../src/index.js';

function serviceFixture() {
  const calls: string[] = [];
  const commandResults = new Map<string, unknown>();
  const claims = new Map<string, string>();
  const advanceRun = vi.fn(async ({ runId }: { readonly runId: string }) => {
    calls.push(`advance:${runId}`);
    return { runId, status: 'WaitingForUser' };
  });
  const dependencies = {
    runStore: {
      claimCommand: async (input: {
        readonly commandId: string;
        readonly requestHash: string;
      }) => {
        const priorHash = claims.get(input.commandId);
        if (priorHash !== undefined && priorHash !== input.requestHash) {
          throw new Error('idempotency command conflict');
        }
        if (commandResults.has(input.commandId)) {
          return {
            disposition: 'replay' as const,
            result: structuredClone(commandResults.get(input.commandId)),
          };
        }
        if (priorHash !== undefined) {
          return {
            disposition: 'wait' as const,
            result: Promise.resolve(commandResults.get(input.commandId)),
          };
        }
        claims.set(input.commandId, input.requestHash);
        return {
          disposition: 'execute' as const,
          effectId: `effect:command:${input.commandId}`,
        };
      },
      getCommandResult: async (commandId: string) =>
        structuredClone(commandResults.get(commandId)),
      completeCommand: async (input: {
        readonly commandId: string;
        readonly result: unknown;
      }) => {
        commandResults.set(input.commandId, structuredClone(input.result));
      },
      getRunOwnership: async (runId: string) =>
        runId === 'run:owned'
          ? { runId, utilityOwnerId: 'utility:1' }
          : undefined,
    },
    orchestrator: {
      advanceRun,
      runUntilStable: advanceRun,
    },
    prepareRun: vi.fn(async () => ({ runId: 'run:prepared' })),
    cancelRun: vi.fn(async () => ({ runId: 'run:owned', status: 'Cancelled' })),
    submitHumanDecision: vi.fn(async () => ({
      runId: 'run:owned',
      status: 'Running',
    })),
    recoverInterruptedRuns: vi.fn(async () => ['run:recovered']),
  };
  return {
    advanceRun,
    dependencies,
    service: createRunCommandService(dependencies),
  };
}

describe('M3 backfill RunCommandService production composition', () => {
  test('exposes only use-case-named production commands needed by Utility', () => {
    const { service } = serviceFixture();

    expect(service).toEqual(expect.objectContaining({
      prepareRun: expect.any(Function),
      startRun: expect.any(Function),
      cancelRun: expect.any(Function),
      submitHumanDecision: expect.any(Function),
      resumeInterruptedRuns: expect.any(Function),
      getRunOwnership: expect.any(Function),
    }));
  });

  test('replays the same start command without advancing or launching twice', async () => {
    const { advanceRun, service } = serviceFixture();
    const command = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:start:1',
      runId: 'run:owned',
      utilityOwnerId: 'utility:1',
    };

    const first = await service.startRun(command);
    const replay = await service.startRun(structuredClone(command));

    expect(replay).toEqual(first);
    expect(advanceRun).toHaveBeenCalledOnce();
  });

  test('rejects a reused command key with different content', async () => {
    const { advanceRun, service } = serviceFixture();
    await service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:conflict',
      runId: 'run:owned',
      utilityOwnerId: 'utility:1',
    });

    await expect(service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:conflict',
      runId: 'run:different',
      utilityOwnerId: 'utility:1',
    })).rejects.toThrow(/idempot|conflict/i);
    expect(advanceRun).toHaveBeenCalledOnce();
  });

  test('enforces persisted Utility ownership before start or human response', async () => {
    const { advanceRun, dependencies, service } = serviceFixture();

    await expect(service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:not-owned',
      runId: 'run:not-owned',
      utilityOwnerId: 'utility:1',
    })).rejects.toThrow(/ownership|owner/i);
    await expect(service.submitHumanDecision({
      schemaVersion: '1',
      idempotencyKey: 'command:decision:not-owned',
      runId: 'run:owned',
      utilityOwnerId: 'utility:other',
      response: {
        schemaVersion: '1',
        decisionPointId: 'decision:1',
        optionId: 'option:continue',
        idempotencyKey: 'decision-response:1',
      },
    })).rejects.toThrow(/ownership|owner/i);

    expect(advanceRun).not.toHaveBeenCalled();
    expect(dependencies.submitHumanDecision).not.toHaveBeenCalled();
  });

  test('delegates recovery through the production recovery entrypoint', async () => {
    const { dependencies, service } = serviceFixture();

    await expect(service.resumeInterruptedRuns({
      schemaVersion: '1',
      utilityOwnerId: 'utility:1',
      leaseTtlMs: 30_000,
    })).resolves.toEqual(['run:recovered']);
    expect(dependencies.recoverInterruptedRuns).toHaveBeenCalledOnce();
  });

  test('continues WaitingForUser once and replays the same response without advancing twice', async () => {
    const { advanceRun, dependencies, service } = serviceFixture();
    const command = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:decision:continue',
      runId: 'run:owned',
      utilityOwnerId: 'utility:1',
      response: {
        schemaVersion: '1' as const,
        decisionPointId: 'decision:continue',
        optionId: 'option:continue',
        idempotencyKey: 'decision-response:continue',
      },
    };

    const first = await service.submitHumanDecision(command);
    const replay = await service.submitHumanDecision(structuredClone(command));

    expect(replay).toEqual(first);
    expect(dependencies.submitHumanDecision).toHaveBeenCalledOnce();
    expect(advanceRun).toHaveBeenCalledOnce();
  });

  test('returns a terminal cancel decision without resuming the stopped run', async () => {
    const { advanceRun, dependencies, service } = serviceFixture();
    dependencies.submitHumanDecision.mockResolvedValueOnce({
      runId: 'run:owned',
      status: 'Cancelled',
    });
    const command = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:decision:cancel',
      runId: 'run:owned',
      utilityOwnerId: 'utility:1',
      response: {
        schemaVersion: '1' as const,
        decisionPointId: 'decision:cancel',
        optionId: 'option:cancel',
        idempotencyKey: 'decision-response:cancel',
      },
    };

    await expect(service.submitHumanDecision(command)).resolves.toEqual({
      runId: 'run:owned',
      status: 'Cancelled',
    });
    await expect(service.submitHumanDecision(structuredClone(command))).resolves.toEqual({
      runId: 'run:owned',
      status: 'Cancelled',
    });
    expect(dependencies.submitHumanDecision).toHaveBeenCalledOnce();
    expect(advanceRun).not.toHaveBeenCalled();
  });

  test('shares one delayed cancellation effect across concurrent command replays', async () => {
    let resolveCancellation!: (value: unknown) => void;
    const cancellation = new Promise<unknown>((resolve) => {
      resolveCancellation = resolve;
    });
    const commandResults = new Map<string, unknown>();
    const pending = new Map<string, {
      hash: string;
      promise: Promise<unknown>;
    }>();
    const cancelRun = vi.fn(async () => await cancellation);
    const runStore = {
      getRunOwnership: async () => ({
        runId: 'run:owned',
        utilityOwnerId: 'utility:1',
      }),
      claimCommand: async (input: {
        commandId: string;
        requestHash: string;
      }) => {
        const completed = commandResults.get(input.commandId);
        if (completed !== undefined) {
          return { disposition: 'replay' as const, result: completed };
        }
        const existing = pending.get(input.commandId);
        if (existing !== undefined) {
          if (existing.hash !== input.requestHash) {
            throw new Error('idempotency command conflict');
          }
          return { disposition: 'wait' as const, result: existing.promise };
        }
        let resolveClaim!: (value: unknown) => void;
        const promise = new Promise<unknown>((resolve) => {
          resolveClaim = resolve;
        });
        pending.set(input.commandId, { hash: input.requestHash, promise });
        Reflect.set(promise, 'resolveClaim', resolveClaim);
        return {
          disposition: 'execute' as const,
          effectId: `effect:${input.commandId}`,
        };
      },
      getCommandResult: async (commandId: string) => commandResults.get(commandId),
      completeCommand: async (input: {
        commandId: string;
        result: unknown;
      }) => {
        commandResults.set(input.commandId, input.result);
        const claim = pending.get(input.commandId);
        const resolveClaim = claim === undefined
          ? undefined
          : Reflect.get(claim.promise, 'resolveClaim') as
            | ((value: unknown) => void)
            | undefined;
        resolveClaim?.(input.result);
      },
    };
    const service = createRunCommandService({
      runStore,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(),
      },
      cancelRun,
    });
    const command = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:cancel:delayed',
      runId: 'run:owned',
      utilityOwnerId: 'utility:1',
      reason: 'user_requested',
    };

    const first = service.cancelRun(command);
    const replay = service.cancelRun(structuredClone(command));
    await vi.waitFor(() => {
      expect(cancelRun).toHaveBeenCalledOnce();
    });
    resolveCancellation({
      runId: 'run:owned',
      status: 'Cancelled',
      processTreeAlive: false,
    });

    await expect(Promise.all([first, replay])).resolves.toEqual([
      {
        runId: 'run:owned',
        status: 'Cancelled',
        processTreeAlive: false,
      },
      {
        runId: 'run:owned',
        status: 'Cancelled',
        processTreeAlive: false,
      },
    ]);
    expect(cancelRun).toHaveBeenCalledOnce();
  });
});
