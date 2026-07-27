import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  createManagedProcessController,
  SqliteRunStore,
  superviseProcess,
} from '../../packages/adapters/src/index.js';
import {
  createRunCommandService,
} from '../../packages/application/src/index.js';

const stores: SqliteRunStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function storeFixture(runId: string) {
  const root = await mkdtemp(join(tmpdir(), 'm3-production-control-'));
  const store = new SqliteRunStore(join(root, 'runs.sqlite'));
  stores.push(store);
  store.initialize();
  await store.createRun({
    commandId: `command:prepare:${runId}`,
    runId,
    utilityOwnerId: 'utility:production-control',
    snapshot: {
      schemaVersion: '1',
      utilityOwnerId: 'utility:production-control',
    },
    state: {
      status: 'Running',
      currentNodeId: 'implementation',
      activeActivationId: 'activation:implementation:1',
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    audit: { sequence: 1, type: 'RunPrepared' },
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
      decisionPoints: {},
      decisionResponses: [],
      openDecisionPoint: null,
    },
  });
  return { root, store };
}

describe('M3 production SQLite human-decision facts', () => {
  test('reads and resolves one open point transactionally through RunCommandService', async () => {
    const runId = 'run:sqlite-decision';
    const { store } = await storeFixture(runId);
    const point = {
      schemaVersion: '1' as const,
      id: 'decision:sqlite',
      runId,
      reason: 'contract_conflict' as const,
      options: [
        { id: 'option:continue', action: 'continue' as const, input: 'required_text' as const },
        { id: 'option:cancel', action: 'cancel' as const, input: 'none' as const },
      ],
      openedAtSequence: 2,
      responsibleActivationId: 'activation:implementation:1',
      checkpoint: {
        effectId: 'effect:checkpoint:sqlite',
        commit: '2'.repeat(40),
      },
    };
    const current = await store.getRun(runId);
    await store.commitEffectTransition({
      runId,
      expectedVersion: current!.version,
      nextState: {
        ...(current!.state as Record<string, unknown>),
        status: 'WaitingForUser',
      },
      records: {
        ...(current!.records as Record<string, unknown>),
        openDecisionPoint: point,
        decisionPoints: { [point.id]: point },
        decisionResponses: [],
      },
      audit: {
        sequence: 2,
        type: 'HumanDecisionOpened',
        decisionPointId: point.id,
      },
    });
    const service = createRunCommandService({
      runStore: store,
      decisionStore: store,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(async () => ({ runId, status: 'Running' })),
      },
    });
    const command = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:decision:sqlite',
      runId,
      utilityOwnerId: 'utility:production-control',
      response: {
        schemaVersion: '1' as const,
        decisionPointId: point.id,
        optionId: 'option:continue',
        input: 'Continue with the frozen contract.',
        idempotencyKey: 'response:decision:sqlite',
      },
    };

    await expect(service.submitHumanDecision(command)).resolves.toEqual({
      runId,
      status: 'Running',
    });
    await expect(service.submitHumanDecision(structuredClone(command))).resolves.toEqual({
      runId,
      status: 'Running',
    });

    const persisted = await store.getRun(runId);
    expect(persisted).toMatchObject({
      state: {
        status: 'Running',
        activeActivationId: 'activation:implementation:1',
      },
      records: {
        openDecisionPoint: null,
        decisionResponses: [{
          decisionPointId: point.id,
          optionId: 'option:continue',
        }],
      },
    });
    expect(persisted!.audit.filter((entry) =>
      Reflect.get(entry as object, 'type') === 'HumanDecisionResolved'))
      .toHaveLength(1);
  });
});

describe('M3 production process cancellation facts', () => {
  test('persists the spawned process before completion and cancels its real process tree with zero survivors', async () => {
    const runId = 'run:real-process-cancel';
    const effectId = 'effect:start:real-process';
    const { root, store } = await storeFixture(runId);
    const beforeIntent = await store.getRun(runId);
    const intent = {
      schemaVersion: '1',
      id: effectId,
      kind: 'start_process',
      intentHash: `sha256:${'a'.repeat(64)}`,
      activationId: 'activation:implementation:1',
      attemptId: 'attempt:implementation:1',
      createdAtSequence: 2,
      createdAt: '2026-07-27T04:00:00.000Z',
    };
    await store.commitEffectTransition({
      runId,
      expectedVersion: beforeIntent!.version,
      nextState: {
        ...(beforeIntent!.state as Record<string, unknown>),
        pendingEffect: intent,
      },
      audit: {
        sequence: 2,
        type: 'EffectIntentRecorded',
        effectId,
      },
      effectIntent: intent,
    });
    const controller = createManagedProcessController({
      recordProcessStarted: async (fact) => await store.recordProcessStarted(fact),
      requestCancellation: async (input) => await store.requestCancellation(input),
    });
    const execution = controller.begin({
      runId,
      effectId,
      activationId: 'activation:implementation:1',
      attemptId: 'attempt:implementation:1',
    });
    const processResult = superviseProcess({
      executable: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: root,
      env: { PATH: process.env.PATH ?? '' },
      stdin: '',
      transport: 'pipe',
      timeoutMs: 20_000,
    }, {
      signal: execution.signal,
      killGraceMs: 50,
      onSpawn: execution.onSpawn,
    }).then(
      (result) => {
        execution.complete(result);
        return result;
      },
      (error: unknown) => {
        execution.fail(error);
        throw error;
      },
    );

    await execution.started;
    expect(await store.getRun(runId)).toMatchObject({
      records: {
        activeProcess: {
          effectId,
          processId: expect.stringMatching(/^process:/u),
          processGroupId: expect.any(Number),
        },
      },
    });

    const service = createRunCommandService({
      runStore: store,
      processCancellation: controller,
      orchestrator: {
        advanceRun: vi.fn(),
        runUntilStable: vi.fn(),
      },
    });
    await expect(service.cancelRun({
      schemaVersion: '1',
      idempotencyKey: 'command:cancel:real-process',
      runId,
      utilityOwnerId: 'utility:production-control',
    })).resolves.toEqual({
      runId,
      status: 'Cancelled',
    });

    await expect(processResult).resolves.toMatchObject({
      cancelled: true,
      survivingProcessIds: [],
    });
    const persisted = await store.getRun(runId);
    expect(persisted).toMatchObject({
      state: {
        status: 'Cancelled',
        pendingEffect: null,
        activeActivationId: null,
      },
      records: {
        activeProcess: null,
        cancellationRequested: false,
      },
    });
    expect(persisted!.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ProcessStarted', effectId }),
      expect.objectContaining({ type: 'RunCancelled', processTreeAlive: false }),
    ]));
  }, 15_000);
});
