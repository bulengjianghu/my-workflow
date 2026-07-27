import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { SqliteRunStore } from '../../packages/adapters/src/index.js';
import {
  createRunCommandService,
  createRunRecoveryService,
} from '../../packages/application/src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const commit = (character: string): string => character.repeat(40);

const openedStores: SqliteRunStore[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of openedStores.splice(0)) store.close();
});

async function sqliteFixture(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const databasePath = join(directory, 'runs.sqlite');
  const store = new SqliteRunStore(databasePath);
  openedStores.push(store);
  store.initialize();
  await store.createRun({
    commandId: `command:create:${prefix}`,
    runId: 'run:recovery-hardening',
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:recovery-hardening',
      utilityOwnerId: 'utility:recovery',
      definitionContentHash: digest('a'),
    },
    state: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation:test:1',
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    audit: { sequence: 1, type: 'RunStarted' },
  });
  return { databasePath, store };
}

function startIntent(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    schemaVersion: '1' as const,
    id: 'effect:start:1',
    kind: 'start_process' as const,
    intentHash: digest('b'),
    createdAtSequence: 2,
    ...overrides,
  };
}

async function recordPendingIntent(
  store: SqliteRunStore,
  intent = startIntent(),
): Promise<void> {
  await store.commitEffectTransition({
    runId: 'run:recovery-hardening',
    expectedVersion: 0,
    nextState: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation:test:1',
      activeCollaborationFrame: null,
      pendingEffect: intent,
    },
    audit: {
      sequence: 2,
      type: 'EffectIntentRecorded',
      effectId: intent.id,
    },
    effectIntent: intent,
  });
}

describe('M3 recovery hardening: durable effect identity', () => {
  test.each([
    {
      label: 'kind',
      mutateResult: (intent: ReturnType<typeof startIntent>) => ({
        effectId: intent.id,
        kind: 'gate',
        intentHash: intent.intentHash,
      }),
    },
    {
      label: 'intentHash',
      mutateResult: (intent: ReturnType<typeof startIntent>) => ({
        effectId: intent.id,
        kind: intent.kind,
        intentHash: digest('f'),
      }),
    },
  ])(
    'rejects a result whose $label conflicts with the current pending intent and rolls back the whole transaction',
    async ({ mutateResult }) => {
      const { store } = await sqliteFixture('m3-effect-identity-');
      const intent = startIntent();
      await recordPendingIntent(store, intent);
      const before = await store.getRun('run:recovery-hardening');

      await expect(store.commitEffectTransition({
        runId: 'run:recovery-hardening',
        expectedVersion: 1,
        nextState: {
          status: 'Running',
          currentNodeId: 'test',
          activeActivationId: 'activation:test:1',
          activeCollaborationFrame: null,
          pendingEffect: null,
        },
        audit: {
          sequence: 3,
          type: 'EffectResultRecorded',
          effectId: intent.id,
        },
        effectResult: {
          schemaVersion: '1',
          status: 'completed',
          ...mutateResult(intent),
        },
      })).rejects.toThrow(/effect|intent|hash|kind|pending|conflict/i);

      expect(await store.getRun('run:recovery-hardening')).toEqual(before);
    },
  );

  test('rejects a result for a historical effect when another effect is current and rolls back state, audit and version', async () => {
    const { store } = await sqliteFixture('m3-effect-current-pending-');
    const historical = startIntent();
    await recordPendingIntent(store, historical);
    const current = startIntent({
      id: 'effect:start:2',
      intentHash: digest('c'),
      createdAtSequence: 3,
    });
    await store.commitEffectTransition({
      runId: 'run:recovery-hardening',
      expectedVersion: 1,
      nextState: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: 'activation:test:1',
        activeCollaborationFrame: null,
        pendingEffect: current,
      },
      audit: {
        sequence: 3,
        type: 'PendingEffectRestored',
        effectId: current.id,
      },
    });
    const before = await store.getRun('run:recovery-hardening');

    await expect(store.commitEffectTransition({
      runId: 'run:recovery-hardening',
      expectedVersion: 2,
      nextState: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: 'activation:test:1',
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      audit: {
        sequence: 4,
        type: 'EffectResultRecorded',
        effectId: historical.id,
      },
      effectResult: {
        schemaVersion: '1',
        effectId: historical.id,
        kind: historical.kind,
        intentHash: historical.intentHash,
        status: 'completed',
        started: true,
        terminalFact: { exitCode: 0, signal: null },
      },
    })).rejects.toThrow(/current|pending|effect|intent|conflict/i);

    expect(await store.getRun('run:recovery-hardening')).toEqual(before);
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

type EffectKind = typeof effectKinds[number];

function completionProof(kind: EffectKind) {
  const shared = {
    schemaVersion: '1',
    effectId: `effect:${kind}`,
    intentHash: digest('b'),
    kind,
  };
  switch (kind) {
    case 'prepare_worktree':
      return {
        ...shared,
        worktreeRealpath: '/managed/run-recovery',
        branch: 'my-workflow/run-recovery',
        baselineCommit: commit('1'),
      };
    case 'start_process':
      return {
        ...shared,
        started: true,
        terminalFact: { exitCode: 0, signal: null },
      };
    case 'cancel_process':
      return {
        ...shared,
        cancelRequested: true,
        signals: ['SIGTERM'],
        survivingProcessIds: [],
      };
    case 'write_artifact':
      return {
        ...shared,
        finalPath: '/managed/run-recovery/result.json',
        sizeBytes: 7,
        contentHash: digest('c'),
      };
    case 'checkpoint':
      return {
        ...shared,
        commit: commit('2'),
        parent: commit('1'),
        ownershipEffectId: shared.effectId,
      };
    case 'collaboration_delivery':
      return {
        ...shared,
        commit: commit('2'),
        parent: commit('1'),
        frameId: 'frame:1',
        activationId: 'activation:test:2',
        ownershipEffectId: shared.effectId,
      };
    case 'delivery':
      return {
        ...shared,
        commit: commit('2'),
        parent: commit('1'),
        activationId: 'activation:test:1',
        proposalHash: digest('d'),
        ownershipEffectId: shared.effectId,
      };
    case 'gate':
      return {
        ...shared,
        gateId: 'gate:required',
        definitionContentHash: digest('a'),
        commit: commit('2'),
        gateResultEffectId: shared.effectId,
      };
    case 'finalize':
      return {
        ...shared,
        runResultId: 'result:recovery',
        terminalAuditSequence: 42,
        committedAtomically: true,
      };
  }
}

function recoveryFacts(
  kind: EffectKind,
  result: Readonly<Record<string, unknown>>,
) {
  const intent = {
    schemaVersion: '1',
    id: `effect:${kind}`,
    kind,
    intentHash: digest('b'),
    createdAtSequence: 2,
  };
  return {
    runId: `run:${kind}`,
    version: 1,
    snapshot: { schemaVersion: '1', definitionContentHash: digest('a') },
    state: {
      status: kind === 'finalize' ? 'Finalizing' : 'Running',
      currentNodeId: 'test',
      activeActivationId: kind === 'finalize' ? null : 'activation:test:1',
      activeCollaborationFrame: null,
      pendingEffect: intent,
    },
    audit: [{ sequence: 1, type: 'EffectIntentRecorded' }],
    effects: [{ intent, result }],
  };
}

function recoveryFixture(
  facts: ReturnType<typeof recoveryFacts>,
) {
  let stored = structuredClone(facts);
  const orchestrator = {
    advanceRun: vi.fn(),
    runUntilStable: vi.fn(async () => {
      throw new Error('a reconciled effect must not be executed again');
    }),
  };
  const runStore = {
    listRecoverableRuns: vi.fn(async () => [structuredClone(stored)]),
    acquireRunLease: vi.fn(async (input: {
      ownerId: string;
      expiresAt: string;
    }) => ({
      acquired: true,
      ownerId: input.ownerId,
      expiresAt: input.expiresAt,
      leaseToken: 'lease:recovery',
      generation: 1,
    })),
    releaseRunLease: vi.fn(async () => ({ released: true })),
    getRun: vi.fn(async () => structuredClone(stored)),
    commitEffectTransition: vi.fn(async (input: {
      expectedVersion: number;
      nextState: typeof stored.state;
      audit: Record<string, unknown>;
    }) => {
      stored = {
        ...stored,
        version: input.expectedVersion + 1,
        state: structuredClone(input.nextState),
        audit: [...stored.audit, structuredClone(input.audit)],
      };
      return structuredClone(stored);
    }),
  };
  const service = createRunRecoveryService({
    runStore,
    orchestrator,
    clock: () => new Date('2026-07-24T09:00:00.000Z'),
  });
  return { orchestrator, runStore, service };
}

describe('M3 recovery hardening: effect-specific completion proof', () => {
  test.each(effectKinds)(
    'reconciles a complete %s proof without executing the effect again',
    async (kind) => {
      const fixture = recoveryFixture(recoveryFacts(kind, completionProof(kind)));

      await expect(fixture.service.resumeInterruptedRuns({
        utilityOwnerId: 'utility:recovery',
        leaseTtlMs: 30_000,
      })).resolves.toEqual([
        expect.objectContaining({
          runId: `run:${kind}`,
          status: expect.not.stringMatching(/^Interrupted$/u),
        }),
      ]);

      expect(fixture.orchestrator.runUntilStable).not.toHaveBeenCalled();
      expect(fixture.runStore.commitEffectTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          nextState: expect.objectContaining({ pendingEffect: null }),
          audit: expect.objectContaining({
            type: 'EffectCompletionReconciled',
            effectId: `effect:${kind}`,
          }),
        }),
      );
    },
  );

  test.each(effectKinds)(
    'maps an unknown or incomplete %s proof to Interrupted instead of guessing completion',
    async (kind) => {
      const incompleteProof = {
        schemaVersion: '1',
        effectId: `effect:${kind}`,
        intentHash: digest('b'),
        kind,
        status: 'unknown',
      };
      const fixture = recoveryFixture(recoveryFacts(kind, incompleteProof));

      await expect(fixture.service.resumeInterruptedRuns({
        utilityOwnerId: 'utility:recovery',
        leaseTtlMs: 30_000,
      })).resolves.toEqual([{
        runId: `run:${kind}`,
        status: 'Interrupted',
      }]);

      expect(fixture.orchestrator.runUntilStable).not.toHaveBeenCalled();
      expect(fixture.runStore.commitEffectTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          nextState: expect.objectContaining({
            status: 'Interrupted',
            pendingEffect: null,
          }),
          audit: expect.objectContaining({
            type: 'RecoveryEvidenceIncomplete',
          }),
        }),
      );
    },
  );
});

describe('M3 recovery hardening: fenced renewable leases', () => {
  test('renews a lease while a long orchestration effect is still running', async () => {
    vi.useFakeTimers();
    let finishRun!: (result: Record<string, unknown>) => void;
    const running = new Promise<Record<string, unknown>>((resolve) => {
      finishRun = resolve;
    });
    const renewRunLease = vi.fn(async () => ({
      renewed: true,
      expiresAt: '2026-07-24T10:00:00.060Z',
      leaseToken: 'lease:long-running',
      generation: 1,
    }));
    const runStore = {
      claimCommand: vi.fn(async () => ({
        disposition: 'execute' as const,
        effectId: 'effect:command:start',
      })),
      getCommandResult: vi.fn(),
      completeCommand: vi.fn(),
      getRunOwnership: vi.fn(async () => ({
        runId: 'run:long-running',
        utilityOwnerId: 'utility:recovery',
      })),
      acquireRunLease: vi.fn(async () => ({
        acquired: true,
        ownerId: 'utility:recovery',
        expiresAt: '2026-07-24T10:00:00.030Z',
        leaseToken: 'lease:long-running',
        generation: 1,
      })),
      renewRunLease,
      releaseRunLease: vi.fn(async () => ({ released: true })),
    };
    const service = createRunCommandService({
      runStore,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(async () => await running),
      },
      clock: () => new Date(Date.now()),
      leaseTtlMs: 30,
    });

    vi.setSystemTime(new Date('2026-07-24T10:00:00.000Z'));
    const started = service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:long-running',
      runId: 'run:long-running',
      utilityOwnerId: 'utility:recovery',
    });
    await vi.advanceTimersByTimeAsync(20);

    expect(renewRunLease).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'run:long-running',
      ownerId: 'utility:recovery',
      leaseToken: 'lease:long-running',
      generation: 1,
    }));

    finishRun({ runId: 'run:long-running', status: 'Completed' });
    await expect(started).resolves.toMatchObject({ status: 'Completed' });
  });

  test('gives same-owner concurrent acquisitions distinct fencing semantics and only one winner', async () => {
    const { databasePath, store: first } = await sqliteFixture(
      'm3-lease-same-owner-',
    );
    const second = new SqliteRunStore(databasePath);
    openedStores.push(second);
    second.initialize();
    const request = {
      runId: 'run:recovery-hardening',
      ownerId: 'utility:shared',
      acquiredAt: '2026-07-24T11:00:00.000Z',
      expiresAt: '2026-07-24T11:00:30.000Z',
    };

    const acquisitions = await Promise.all([
      first.acquireRunLease(request),
      second.acquireRunLease(request),
    ]);

    expect(acquisitions.filter(({ acquired }) => acquired)).toHaveLength(1);
    const winner = acquisitions.find(({ acquired }) => acquired);
    expect(winner).toEqual(expect.objectContaining({
      acquired: true,
      leaseToken: expect.any(String),
      generation: expect.any(Number),
    }));
  });

  test('rejects stale renew and release after an expired same-owner lease is fenced by a new generation', async () => {
    const { store } = await sqliteFixture('m3-lease-fencing-');
    const first = await store.acquireRunLease({
      runId: 'run:recovery-hardening',
      ownerId: 'utility:shared',
      acquiredAt: '2026-07-24T12:00:00.000Z',
      expiresAt: '2026-07-24T12:00:30.000Z',
    }) as {
      acquired: boolean;
      expiresAt: string;
      leaseToken?: string;
      generation?: number;
    };
    const takeover = await store.acquireRunLease({
      runId: 'run:recovery-hardening',
      ownerId: 'utility:shared',
      acquiredAt: '2026-07-24T12:01:00.000Z',
      expiresAt: '2026-07-24T12:01:30.000Z',
    }) as {
      acquired: boolean;
      expiresAt: string;
      leaseToken?: string;
      generation?: number;
    };

    expect(takeover).toEqual(expect.objectContaining({
      acquired: true,
      leaseToken: expect.any(String),
      generation: expect.any(Number),
    }));
    expect(takeover.leaseToken).not.toBe(first.leaseToken);
    expect(takeover.generation).toBeGreaterThan(first.generation ?? 0);

    await expect((store.renewRunLease as unknown as (input: {
      runId: string;
      ownerId: string;
      leaseToken: string;
      generation: number;
      expectedExpiresAt: string;
      renewedAt: string;
      expiresAt: string;
    }) => Promise<{ renewed: boolean }>)({
      runId: 'run:recovery-hardening',
      ownerId: 'utility:shared',
      leaseToken: first.leaseToken ?? '',
      generation: first.generation ?? 0,
      expectedExpiresAt: first.expiresAt,
      renewedAt: '2026-07-24T12:01:10.000Z',
      expiresAt: '2026-07-24T12:01:40.000Z',
    })).resolves.toEqual(expect.objectContaining({ renewed: false }));
    await expect((store.releaseRunLease as unknown as (input: {
      runId: string;
      ownerId: string;
      leaseToken: string;
      generation: number;
    }) => Promise<{ released: boolean }>)({
      runId: 'run:recovery-hardening',
      ownerId: 'utility:shared',
      leaseToken: first.leaseToken ?? '',
      generation: first.generation ?? 0,
    })).resolves.toEqual({ released: false });
  });
});

describe('M3 recovery hardening: cancellation proof', () => {
  test('does not publish Cancelled for a pending start_process while its owned process tree still has survivors', async () => {
    const pending = startIntent();
    const cancelRun = vi.fn(async () => ({
      runId: 'run:cancel-pending-start',
      status: 'Cancelled',
      pendingEffectId: pending.id,
      cancellationProof: {
        schemaVersion: '1',
        effectId: pending.id,
        intentHash: pending.intentHash,
        kind: 'cancel_process',
        cancelRequested: true,
        ownershipConfirmed: true,
        signals: ['SIGTERM'],
        survivingProcessIds: [778],
      },
    }));
    const runStore = {
      claimCommand: vi.fn(async () => ({
        disposition: 'execute' as const,
        effectId: 'effect:command:cancel',
      })),
      getCommandResult: vi.fn(),
      completeCommand: vi.fn(),
      failCommand: vi.fn(),
      getRunOwnership: vi.fn(async () => ({
        runId: 'run:cancel-pending-start',
        utilityOwnerId: 'utility:recovery',
      })),
      getRun: vi.fn(async () => ({
        runId: 'run:cancel-pending-start',
        version: 1,
        snapshot: { schemaVersion: '1' },
        state: {
          status: 'Running',
          activeActivationId: 'activation:test:1',
          activeCollaborationFrame: null,
          pendingEffect: pending,
        },
        audit: [{ sequence: 1, type: 'EffectIntentRecorded' }],
        effects: [{ intent: pending, result: null }],
      })),
    };
    const service = createRunCommandService({
      runStore,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(),
      },
      cancelRun,
    });

    await expect(service.cancelRun({
      schemaVersion: '1',
      idempotencyKey: 'command:cancel:pending-start',
      runId: 'run:cancel-pending-start',
      utilityOwnerId: 'utility:recovery',
      reason: 'user_requested',
    })).rejects.toThrow(/process tree|surviv|terminal|cancel/i);

    expect(cancelRun).toHaveBeenCalledOnce();
    expect(runStore.completeCommand).not.toHaveBeenCalled();
    expect(runStore.failCommand).toHaveBeenCalledOnce();
  });

  test('serializes concurrent cancellation of one pending start_process and completes only after no process survives', async () => {
    let proveTerminated!: () => void;
    const terminated = new Promise<void>((resolve) => {
      proveTerminated = resolve;
    });
    const pending = startIntent();
    const cancelRun = vi.fn(async () => {
      await terminated;
      return {
        runId: 'run:cancel-serialized',
        status: 'Cancelled',
        pendingEffectId: pending.id,
        cancellationProof: {
          schemaVersion: '1',
          effectId: pending.id,
          intentHash: pending.intentHash,
          kind: 'cancel_process',
          cancelRequested: true,
          ownershipConfirmed: true,
          signals: ['SIGTERM'],
          survivingProcessIds: [],
        },
      };
    });
    let resolveClaim!: (value: unknown) => void;
    const sharedResult = new Promise<unknown>((resolve) => {
      resolveClaim = resolve;
    });
    let claimed = false;
    const runStore = {
      claimCommand: vi.fn(async () => {
        if (claimed) {
          return { disposition: 'wait' as const, result: sharedResult };
        }
        claimed = true;
        return {
          disposition: 'execute' as const,
          effectId: 'effect:command:cancel',
        };
      }),
      getCommandResult: vi.fn(async () => undefined),
      completeCommand: vi.fn(async ({ result }: { result: unknown }) => {
        resolveClaim(result);
      }),
      failCommand: vi.fn(),
      getRunOwnership: vi.fn(async () => ({
        runId: 'run:cancel-serialized',
        utilityOwnerId: 'utility:recovery',
      })),
      getRun: vi.fn(async () => ({
        runId: 'run:cancel-serialized',
        version: 1,
        snapshot: { schemaVersion: '1' },
        state: {
          status: 'Running',
          activeActivationId: 'activation:test:1',
          activeCollaborationFrame: null,
          pendingEffect: pending,
        },
        audit: [{ sequence: 1, type: 'EffectIntentRecorded' }],
        effects: [{ intent: pending, result: null }],
      })),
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
      idempotencyKey: 'command:cancel:serialized',
      runId: 'run:cancel-serialized',
      utilityOwnerId: 'utility:recovery',
      reason: 'user_requested',
    };

    const first = service.cancelRun(command);
    const replay = service.cancelRun(structuredClone(command));
    await vi.waitFor(() => {
      expect(cancelRun).toHaveBeenCalledOnce();
    });
    expect(runStore.completeCommand).not.toHaveBeenCalled();

    proveTerminated();
    await expect(Promise.all([first, replay])).resolves.toEqual([
      expect.objectContaining({ status: 'Cancelled' }),
      expect.objectContaining({ status: 'Cancelled' }),
    ]);
    expect(cancelRun).toHaveBeenCalledOnce();
    expect(runStore.completeCommand).toHaveBeenCalledOnce();
  });
});
