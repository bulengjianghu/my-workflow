import { describe, expect, test, vi } from 'vitest';

import { createRunOrchestrator } from '../src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;

function runnableRun() {
  return {
    runId: 'run:orchestrator',
    version: 4,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:orchestrator',
      definitionContentHash: digest('a'),
    },
    revision: {
      id: 'revision:orchestrator',
      contentHash: digest('a'),
      linearOrder: ['test'],
      nextNodeById: { test: null },
      collaborationByRequester: {},
    },
    state: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation:test:1',
      activeCollaborationFrame: null,
      collaborationRounds: {},
      pendingEffect: null,
    },
    activations: [{
      id: 'activation:test:1',
      nodeId: 'test',
      role: 'mainline',
      cause: 'flow_start',
      status: 'active',
    }],
    attempts: [{
      id: 'attempt:test:1',
      activationId: 'activation:test:1',
      number: 1,
      status: 'running',
    }],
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
    audit: [
      { sequence: 1, type: 'RunPrepared' },
      { sequence: 2, type: 'RunStarted' },
      { sequence: 3, type: 'ActivationStarted' },
      { sequence: 4, type: 'AttemptCreated' },
    ],
    effects: [],
  };
}

function fixture() {
  const stored = structuredClone(runnableRun());
  const order: string[] = [];
  const runStore = {
    getRun: vi.fn(async () => structuredClone(stored)),
    commitEffectTransition: vi.fn(async (input: Readonly<Record<string, unknown>>) => {
      const expectedVersion = Number(input.expectedVersion);
      if (expectedVersion !== stored.version) throw new Error('run version CAS conflict');
      const effectIntent = input.effectIntent as
        | Readonly<Record<string, unknown>>
        | undefined;
      const effectResult = input.effectResult as
        | Readonly<Record<string, unknown>>
        | undefined;
      if (effectIntent !== undefined) {
        order.push('intent');
        stored.state.pendingEffect = structuredClone(effectIntent) as never;
        stored.effects.push({ intent: structuredClone(effectIntent) } as never);
      }
      if (effectResult !== undefined) {
        order.push('result');
        stored.state.pendingEffect = null;
        const effect = stored.effects.find(({ intent }) =>
          Reflect.get(intent, 'id') === effectResult.effectId);
        if (effect === undefined) throw new Error('effect result has no intent');
        Object.assign(effect, { result: structuredClone(effectResult) });
        stored.records.outcomeByActivation['activation:test:1'] = {
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'RED established', data: {} },
        };
      }
      stored.version += 1;
      return structuredClone(stored);
    }),
  };
  const execute = vi.fn(async (input: Readonly<Record<string, unknown>>) => {
    order.push('execute');
    return {
      schemaVersion: '1',
      effectId: Reflect.get(input.effect, 'id'),
      kind: 'start_process',
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'RED established', data: {} },
      },
    };
  });
  const orchestrator = createRunOrchestrator({
    runStore,
    effectExecutor: { execute },
    idGenerator: () => 'effect:start:attempt:test:1',
    clock: () => new Date('2026-07-24T06:07:08.009Z'),
  });
  return { execute, orchestrator, order, runStore };
}

describe('M3 backfill RunOrchestrator', () => {
  test('advances exactly one legal step and durably surrounds the first Attempt effect', async () => {
    const { execute, orchestrator, order, runStore } = fixture();

    await orchestrator.advanceRun({ runId: 'run:orchestrator' });

    expect(execute).toHaveBeenCalledOnce();
    expect(order).toEqual(['intent', 'execute', 'result']);
    expect(runStore.commitEffectTransition).toHaveBeenCalledTimes(2);
    expect(runStore.commitEffectTransition.mock.calls[0]?.[0]).toMatchObject({
      runId: 'run:orchestrator',
      expectedVersion: 4,
      effectIntent: {
        schemaVersion: '1',
        id: 'effect:start:attempt:test:1',
        kind: 'start_process',
      },
    });
    expect(runStore.commitEffectTransition.mock.calls[1]?.[0]).toMatchObject({
      runId: 'run:orchestrator',
      expectedVersion: 5,
      effectResult: {
        effectId: 'effect:start:attempt:test:1',
        kind: 'start_process',
      },
    });
  });

  test('does not launch a second Attempt while the durable intent is pending', async () => {
    const run = runnableRun();
    run.version = 5;
    run.state.pendingEffect = {
      schemaVersion: '1',
      id: 'effect:start:attempt:test:1',
      kind: 'start_process',
      intentHash: digest('b'),
      createdAtSequence: 5,
    };
    const execute = vi.fn();
    const commitEffectTransition = vi.fn();
    const orchestrator = createRunOrchestrator({
      runStore: {
        getRun: async () => run,
        commitEffectTransition,
      },
      effectExecutor: { execute },
      idGenerator: () => 'effect:must-not-be-created',
      clock: () => new Date('2026-07-24T06:07:08.009Z'),
    });

    await expect(orchestrator.advanceRun({
      runId: 'run:orchestrator',
      maxSteps: 1,
    })).resolves.toBeDefined();

    expect(execute).not.toHaveBeenCalled();
    expect(commitEffectTransition).not.toHaveBeenCalled();
  });

  test('a CAS loser never starts the first Attempt external effect', async () => {
    const runStore = {
      getRun: vi.fn(async () => runnableRun()),
      commitEffectTransition: vi.fn(async () => {
        throw new Error('run version CAS conflict');
      }),
    };
    const execute = vi.fn();
    const orchestrator = createRunOrchestrator({
      runStore,
      effectExecutor: { execute },
      idGenerator: () => 'effect:loser',
      clock: () => new Date('2026-07-24T06:07:08.009Z'),
    });

    await expect(orchestrator.advanceRun({
      runId: 'run:orchestrator',
    })).rejects.toThrow(/CAS|version|conflict/i);
    expect(execute).not.toHaveBeenCalled();
  });

  test('returns without an effect for WaitingForUser and closed terminal states', async () => {
    for (const status of ['WaitingForUser', 'Completed'] as const) {
      const run = runnableRun();
      run.state.status = status;
      if (status === 'Completed') {
        run.state.activeActivationId = null;
        run.activations[0]!.status = 'inactive';
      }
      const commitEffectTransition = vi.fn();
      const execute = vi.fn();
      const orchestrator = createRunOrchestrator({
        runStore: {
          getRun: async () => run,
          commitEffectTransition,
        },
        effectExecutor: { execute },
        idGenerator: () => 'effect:not-allowed',
        clock: () => new Date('2026-07-24T06:07:08.009Z'),
      });

      await expect(orchestrator.advanceRun({ runId: run.runId }))
        .resolves.toBeDefined();
      expect(commitEffectTransition).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    }
  });
});
