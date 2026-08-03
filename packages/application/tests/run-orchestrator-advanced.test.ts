import { describe, expect, test, vi } from 'vitest';

import {
  createRunCommandService,
  createRunOrchestrator,
} from '../src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const commit = (character: string): string => character.repeat(40);

type Facts = {
  runId: string;
  version: number;
  snapshot: Record<string, unknown>;
  revision: Record<string, unknown>;
  state: Record<string, unknown>;
  activations: Array<Record<string, unknown>>;
  attempts: Array<Record<string, unknown>>;
  records: Record<string, unknown>;
  audit: Array<Record<string, unknown>>;
  effects: Array<{
    intent: Record<string, unknown>;
    result: Record<string, unknown> | null;
  }>;
  runResult?: unknown;
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

function memoryStore(initial: Facts) {
  const facts = clone(initial);
  const transitions: Array<Record<string, unknown>> = [];
  return {
    facts,
    transitions,
    async getRun(runId: string) {
      return runId === facts.runId ? clone(facts) : undefined;
    },
    async commitEffectTransition(input: Record<string, unknown>) {
      if (input.expectedVersion !== facts.version) {
        throw new Error('run version CAS conflict');
      }
      transitions.push(clone(input));
      facts.state = clone(input.nextState as Record<string, unknown>);
      if (Array.isArray(input.activations)) {
        facts.activations = clone(input.activations);
      }
      if (Array.isArray(input.attempts)) {
        facts.attempts = clone(input.attempts);
      }
      if (input.records !== undefined) {
        facts.records = clone(input.records as Record<string, unknown>);
      }
      facts.audit.push(clone(input.audit as Record<string, unknown>));
      if (input.effectIntent !== undefined) {
        facts.effects.push({
          intent: clone(input.effectIntent as Record<string, unknown>),
          result: null,
        });
      }
      if (input.effectResult !== undefined) {
        const result = input.effectResult as Record<string, unknown>;
        const stored = facts.effects.find(({ intent }) =>
          intent.id === result.effectId);
        if (stored === undefined) throw new Error('effect result has no intent');
        stored.result = clone(result);
      }
      if (input.runResult !== undefined) facts.runResult = clone(input.runResult);
      facts.version += 1;
      return clone(facts);
    },
  };
}

function completeIssue(round: number) {
  return {
    schemaVersion: '1',
    classification: 'test_fixture_defect',
    reproduction: { failingIds: [`fixture-round-${round}`] },
    expected: 'The frozen contract remains satisfied.',
    actual: `The fixture is stale in round ${round}.`,
    evidence: [],
    workspace: {
      startHead: commit('1'),
      currentHead: commit('2'),
    },
    requestedAction: 'Repair the test fixture without changing production scope.',
  };
}

function collaborationFacts(): Facts {
  const frame = {
    id: 'frame:1',
    requesterActivationId: 'activation:impl:1',
    requesterNodeId: 'impl',
    collaboratorNodeId: 'test',
    round: 1,
  };
  return {
    runId: 'run:collaboration',
    version: 8,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:collaboration',
      definitionContentHash: digest('a'),
      definition: {
        id: 'revision:collaboration',
        contentHash: digest('a'),
        linearOrder: ['test', 'impl'],
        nextNodeById: { test: 'impl', impl: null },
        collaborationByRequester: {
          impl: {
            requesterNodeId: 'impl',
            collaboratorNodeId: 'test',
            maxRounds: 2,
            onLimit: 'wait_for_user',
          },
        },
      },
    },
    revision: {
      id: 'revision:collaboration',
      contentHash: digest('a'),
      linearOrder: ['test', 'impl'],
      nextNodeById: { test: 'impl', impl: null },
      collaborationByRequester: {
        impl: {
          requesterNodeId: 'impl',
          collaboratorNodeId: 'test',
          maxRounds: 2,
          onLimit: 'wait_for_user',
        },
      },
    },
    state: {
      status: 'Running',
      currentNodeId: 'impl',
      activeActivationId: 'activation:impl:1',
      activeCollaborationFrame: frame,
      collaborationRounds: { impl: 1 },
      pendingEffect: null,
    },
    activations: [
      {
        id: 'activation:test:mainline',
        nodeId: 'test',
        role: 'mainline',
        cause: 'flow_start',
        status: 'inactive',
        // Sourced from the Run's frozen baseline commit.
        startHead: commit('0'),
      },
      {
        id: 'activation:impl:1',
        nodeId: 'impl',
        role: 'mainline',
        cause: 'flow_next',
        status: 'active',
        // Sourced from the delivering predecessor's own delivery commit
        // recorded below in deliveryByActivation['activation:test:mainline'].
        startHead: commit('1'),
      },
    ],
    attempts: [
      {
        id: 'attempt:test:mainline',
        activationId: 'activation:test:mainline',
        number: 1,
        status: 'completed',
      },
      {
        id: 'attempt:impl:1',
        activationId: 'activation:impl:1',
        number: 1,
        status: 'completed',
      },
    ],
    records: {
      outcomeByActivation: {
        'activation:test:mainline': {
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'initial RED', data: {} },
        },
        'activation:impl:1': {
          schemaVersion: '1',
          type: 'collaboration_requested',
          issue: completeIssue(1),
        },
      },
      retryApprovedActivationIds: [],
      restoredActivationIds: [],
      deliveryByActivation: {
        'activation:test:mainline': { commit: commit('1') },
      },
      requiredGatePassedActivationIds: ['activation:test:mainline'],
      collaborationRequestByFrame: {
        'frame:1': {
          schemaVersion: '1',
          type: 'collaboration_requested',
          issue: completeIssue(1),
        },
      },
      hardCheckPassedFrameIds: ['frame:1'],
      checkpointByFrame: {
        'frame:1': { commit: commit('2') },
      },
      roleReviewByFrame: {},
      admissionByFrame: {
        'frame:1': { disposition: 'admit' },
      },
      collaborationDeliveryByFrame: {},
    },
    audit: Array.from({ length: 8 }, (_, index) => ({
      sequence: index + 1,
      type: 'FixtureFact',
    })),
    effects: [],
  };
}

describe('M3 orchestration T3 collaboration through the production loop', () => {
  test('supports two returns to the same historical target without moving current', async () => {
    const store = memoryStore(collaborationFacts());
    let nextId = 0;
    let requesterReturnCount = 0;
    const currentObservedDuringEffects: unknown[] = [];
    const execute = vi.fn(async (input: {
      run: Facts;
      effect: Record<string, unknown>;
      decision: Record<string, unknown>;
    }) => {
      currentObservedDuringEffects.push(input.run.state.currentNodeId);
      const effectId = String(input.effect.id);
      const kind = String(input.effect.kind);
      const activation = input.run.activations.find(({ id }) =>
        id === input.run.state.activeActivationId);
      if (kind === 'start_process') {
        if (activation?.role === 'collaborator') {
          return {
            schemaVersion: '1',
            effectId,
            kind,
            activationId: activation.id,
            outcome: {
              schemaVersion: '1',
              type: 'completed',
              output: { summary: 'fixture repaired', data: {} },
            },
          };
        }
        requesterReturnCount += 1;
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          outcome: requesterReturnCount === 1
            ? {
                schemaVersion: '1',
                type: 'collaboration_requested',
                issue: completeIssue(2),
              }
            : {
                schemaVersion: '1',
                type: 'completed',
                output: { summary: 'implementation complete', data: {} },
              },
        };
      }
      if (kind === 'collaboration_delivery') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          frameId: input.effect.frameId
            ?? (input.run.state.activeCollaborationFrame as Record<string, unknown>).id,
          activationId: activation?.id,
          commit: commit(requesterReturnCount === 0 ? '3' : '4'),
          changed: true,
          requiredGatesPassed: true,
        };
      }
      if (
        kind === 'write_artifact'
        && input.decision.type === 'request_collaboration_check'
      ) {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          frameId: input.decision.frameId,
          hardCheck: 'passed',
          disposition: 'admit',
        };
      }
      if (kind === 'checkpoint') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          frameId: (input.run.state.activeCollaborationFrame as Record<string, unknown>).id,
          commit: commit('4'),
        };
      }
      if (kind === 'delivery') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          commit: commit('5'),
          changed: true,
        };
      }
      if (kind === 'gate') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          gateResult: { status: 'passed' },
        };
      }
      if (kind === 'finalize') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          runResult: {
            schemaVersion: '1',
            id: 'result:collaboration',
            runId: input.run.runId,
            status: 'Completed',
            finalHead: commit('5'),
          },
        };
      }
      throw new Error(`unexpected effect ${kind}`);
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `generated:${++nextId}`,
      clock: () => new Date('2026-07-24T08:00:00.000Z'),
    });

    await expect(orchestrator.runUntilStable({
      runId: 'run:collaboration',
      maxSteps: 40,
    })).resolves.toMatchObject({
      runId: 'run:collaboration',
      status: 'Completed',
    });

    expect(currentObservedDuringEffects).toEqual(
      expect.arrayContaining(['impl']),
    );
    expect(new Set(currentObservedDuringEffects)).toEqual(new Set(['impl']));
    expect(store.facts.state).toMatchObject({
      status: 'Completed',
      currentNodeId: 'impl',
      activeActivationId: null,
      activeCollaborationFrame: null,
      collaborationRounds: { impl: 2 },
    });
    const collaboratorActivations = store.facts.activations.filter(
      ({ role }) => role === 'collaborator',
    );
    const returnedActivations = store.facts.activations.filter(
      ({ cause }) => cause === 'collaboration_return',
    );
    expect(collaboratorActivations).toHaveLength(2);
    expect(returnedActivations).toHaveLength(2);
    expect(new Set([
      ...collaboratorActivations,
      ...returnedActivations,
    ].map(({ id }) => id)).size).toBe(4);
    for (const activation of [
      ...collaboratorActivations,
      ...returnedActivations,
    ]) {
      expect(store.facts.attempts).toContainEqual(expect.objectContaining({
        activationId: activation.id,
        number: 1,
      }));
    }
    // The fixture already carries frame:1's checkpoint as a fact committed
    // before this run starts, so runUntilStable only ever needs to newly
    // schedule the checkpoint for the second round's frame:2 — never a
    // second effect for frame:1, and never a replay of the pre-existing one.
    const checkpointCalls = execute.mock.calls.filter(([input]) =>
      input.effect.kind === 'checkpoint');
    expect(checkpointCalls).toHaveLength(1);
    const [[checkpointCall]] = checkpointCalls;
    const newFrameId = String(checkpointCall.effect.frameId);
    expect(newFrameId).not.toBe('frame:1');
    expect(new Set(checkpointCalls.map(([input]) => input.effect.id)).size).toBe(1);
    const checkpointByFrame = (store.facts.records as {
      checkpointByFrame: Record<string, unknown>;
    }).checkpointByFrame;
    expect(Object.keys(checkpointByFrame)).toHaveLength(2);
    expect(checkpointByFrame).toMatchObject({
      'frame:1': { commit: commit('2') },
      [newFrameId]: { commit: commit('4') },
    });
  });
});

function gateFailureFacts(): Facts {
  const facts = collaborationFacts();
  facts.runId = 'run:gate-failure';
  facts.version = 3;
  facts.state = {
    status: 'Running',
    currentNodeId: 'impl',
    activeActivationId: 'activation:impl:delivery',
    activeCollaborationFrame: null,
    collaborationRounds: {},
    pendingEffect: null,
  };
  facts.activations = [{
    id: 'activation:impl:delivery',
    nodeId: 'impl',
    role: 'mainline',
    cause: 'flow_next',
    status: 'active',
    // Sourced from the predecessor 'test' node's delivery commit under the
    // same ['test', 'impl'] linear order this fixture inherits.
    startHead: commit('1'),
  }];
  facts.attempts = [{
    id: 'attempt:impl:delivery',
    activationId: 'activation:impl:delivery',
    number: 1,
    status: 'completed',
  }];
  facts.records = {
    outcomeByActivation: {
      'activation:impl:delivery': {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'implementation complete', data: {} },
      },
    },
    retryApprovedActivationIds: [],
    restoredActivationIds: [],
    deliveryByActivation: {
      'activation:impl:delivery': { commit: commit('5') },
    },
    requiredGatePassedActivationIds: [],
    collaborationRequestByFrame: {},
    hardCheckPassedFrameIds: [],
    checkpointByFrame: {},
    roleReviewByFrame: {},
    admissionByFrame: {},
    collaborationDeliveryByFrame: {},
  };
  facts.audit = [
    { sequence: 1, type: 'RunStarted' },
    { sequence: 2, type: 'AttemptCompleted' },
    { sequence: 3, type: 'DeliveryCompleted' },
  ];
  facts.effects = [];
  return facts;
}

describe('M3 orchestration T6 required Gate safety stop', () => {
  test('records one failed required Gate and never finalizes or reruns it', async () => {
    const store = memoryStore(gateFailureFacts());
    const execute = vi.fn(async (input: {
      effect: Record<string, unknown>;
    }) => {
      const kind = String(input.effect.kind);
      if (kind === 'finalize') {
        throw new Error('finalization must not run after required Gate failure');
      }
      return {
        schemaVersion: '1',
        effectId: input.effect.id,
        kind,
        activationId: 'activation:impl:delivery',
        required: true,
        onFailure: 'fail',
        gateResult: {
          schemaVersion: '1',
          gateId: 'gate:required',
          effectId: input.effect.id,
          definitionContentHash: digest('a'),
          commit: commit('5'),
          status: 'failed',
          exitCode: 1,
          signal: null,
          timedOut: false,
          startedAt: '2026-07-24T08:00:00.000Z',
          finishedAt: '2026-07-24T08:00:01.000Z',
          evidence: [],
        },
      };
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => 'effect:required-gate',
      clock: () => new Date('2026-07-24T08:00:00.000Z'),
    });

    await expect(orchestrator.runUntilStable({
      runId: 'run:gate-failure',
      maxSteps: 5,
    })).resolves.toMatchObject({
      runId: 'run:gate-failure',
      status: 'Failed',
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(store.facts.runResult).toBeUndefined();
    expect(store.facts.state).toMatchObject({
      status: 'Failed',
      activeActivationId: null,
      pendingEffect: null,
    });
  });
});

describe('M3 orchestration retry Attempt lifecycle', () => {
  test('persists retry_started with Attempt #2 before starting its process exactly once', async () => {
    const retry = gateFailureFacts();
    retry.runId = 'run:retry';
    retry.version = 6;
    retry.revision = {
      id: 'revision:retry',
      contentHash: digest('a'),
      linearOrder: ['impl'],
      nextNodeById: { impl: null },
      collaborationByRequester: {},
      failurePolicyByNode: {
        impl: {
          schemaVersion: '1',
          maxAttempts: 2,
          retryApproval: 'human',
          onExhausted: 'fail',
        },
      },
    };
    retry.state = {
      status: 'Running',
      currentNodeId: 'impl',
      activeActivationId: 'activation:impl:retry',
      activeCollaborationFrame: null,
      collaborationRounds: {},
      pendingEffect: null,
    };
    retry.activations = [{
      id: 'activation:impl:retry',
      nodeId: 'impl',
      role: 'mainline',
      cause: 'flow_start',
      status: 'active',
      // Sourced from this fixture's frozen Run baseline.
      startHead: commit('0'),
    }];
    retry.attempts = [{
      id: 'attempt:impl:1',
      activationId: 'activation:impl:retry',
      number: 1,
      status: 'failed',
    }];
    retry.records = {
      outcomeByActivation: {},
      retryApprovedActivationIds: ['activation:impl:retry'],
      restoredActivationIds: ['activation:impl:retry'],
      deliveryByActivation: {},
      requiredGatePassedActivationIds: [],
      collaborationRequestByFrame: {},
      hardCheckPassedFrameIds: [],
      checkpointByFrame: {},
      roleReviewByFrame: {},
      admissionByFrame: {},
      collaborationDeliveryByFrame: {},
    };
    retry.audit = Array.from({ length: 6 }, (_, index) => ({
      sequence: index + 1,
      type: 'RetryFixtureFact',
    }));
    retry.effects = [];
    const store = memoryStore(retry);
    const generatedIds = [
      'attempt:impl:2',
      'effect:start:attempt:impl:2',
    ];
    const execute = vi.fn(async (input: {
      effect: Record<string, unknown>;
    }) => ({
      schemaVersion: '1',
      effectId: input.effect.id,
      kind: 'start_process',
      activationId: 'activation:impl:retry',
      outcome: {
        schemaVersion: '1',
        type: 'failed',
        code: 'EXPECTED_RETRY_RED',
        message: 'Keep the run bounded after proving one process start.',
      },
    }));
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => {
        const id = generatedIds.shift();
        if (id === undefined) throw new Error('unexpected duplicate retry allocation');
        return id;
      },
      clock: () => new Date('2026-07-24T08:30:00.000Z'),
    });

    await orchestrator.advanceRun({ runId: 'run:retry' });

    expect(execute).not.toHaveBeenCalled();
    expect(store.facts.attempts).toEqual([
      expect.objectContaining({
        id: 'attempt:impl:1',
        number: 1,
        status: 'failed',
      }),
      {
        id: 'attempt:impl:2',
        activationId: 'activation:impl:retry',
        number: 2,
        status: 'running',
      },
    ]);
    expect(store.transitions.at(-1)?.audit).toMatchObject({
      type: 'WorkflowTransitionApplied',
      event: {
        type: 'retry_started',
        activationId: 'activation:impl:retry',
        attemptId: 'attempt:impl:2',
      },
    });

    await orchestrator.advanceRun({ runId: 'run:retry' });

    expect(execute).toHaveBeenCalledOnce();
    expect(store.transitions.find(({ effectIntent }) =>
      effectIntent !== undefined)?.effectIntent).toMatchObject({
      id: 'effect:start:attempt:impl:2',
      kind: 'start_process',
      activationId: 'activation:impl:retry',
      attemptId: 'attempt:impl:2',
    });
    expect(store.facts.effects).toHaveLength(1);
  });
});

describe('M3 orchestration T5 restart reconciliation', () => {
  test('accepts owned completion proof without rerunning and interrupts unknown proof', async () => {
    const completed = gateFailureFacts();
    completed.runId = 'run:proof-completed';
    const completedIntent = {
      schemaVersion: '1',
      id: 'effect:proof-completed',
      kind: 'gate',
      intentHash: digest('b'),
      createdAtSequence: 4,
    };
    completed.state.pendingEffect = completedIntent;
    completed.effects = [{
      intent: completedIntent,
      result: {
        schemaVersion: '1',
        effectId: completedIntent.id,
        intentHash: completedIntent.intentHash,
        kind: 'gate',
        activationId: 'activation:impl:delivery',
        gateId: 'gate:required',
        definitionContentHash: digest('a'),
        commit: commit('5'),
        gateResultEffectId: completedIntent.id,
      },
    }];
    const unknown = clone(completed);
    unknown.runId = 'run:proof-unknown';
    unknown.state = {
      ...unknown.state,
      pendingEffect: {
        ...completedIntent,
        id: 'effect:proof-unknown',
      },
    };
    unknown.effects = [{
      intent: unknown.state.pendingEffect as Record<string, unknown>,
      result: null,
    }];
    const candidates = [completed, unknown];
    const executed = vi.fn();
    const runStore = {
      listRecoverableRuns: async () => clone(candidates),
      acquireRunLease: vi.fn(async (input: { ownerId: string; expiresAt: string }) => ({
        acquired: true,
        ownerId: input.ownerId,
        expiresAt: input.expiresAt,
      })),
      releaseRunLease: async () => ({ released: true }),
      getRun: async (runId: string) =>
        clone(candidates.find((candidate) => candidate.runId === runId)),
      commitEffectTransition: vi.fn(async (input: Record<string, unknown>) => ({
        ...(candidates.find(({ runId }) => runId === input.runId) as Facts),
        version: Number(input.expectedVersion) + 1,
        state: clone(input.nextState),
      })),
      claimCommand: vi.fn(),
      getCommandResult: vi.fn(),
      completeCommand: vi.fn(),
    };
    const service = createRunCommandService({
      runStore,
      effectExecutor: { execute: executed },
      idGenerator: () => 'effect:must-not-rerun',
      clock: () => new Date('2026-07-24T09:00:00.000Z'),
    });

    await expect(service.resumeInterruptedRuns({
      schemaVersion: '1',
      utilityOwnerId: 'utility:recovery',
      leaseTtlMs: 30_000,
    })).resolves.toEqual([
      expect.objectContaining({
        runId: 'run:proof-completed',
        status: expect.not.stringMatching(/^Interrupted$/u),
      }),
      {
        runId: 'run:proof-unknown',
        status: 'Interrupted',
      },
    ]);
    expect(executed).not.toHaveBeenCalled();
    expect(runStore.acquireRunLease).toHaveBeenCalledTimes(2);
  });
});
