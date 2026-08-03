import { describe, expect, test } from 'vitest';

import { reduceRunFacts } from '../src/index.js';

const commit = (character: string): string => character.repeat(40);

function baseRecords(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

function gateEffect(input: {
  effectId: string;
  activationId: string;
  gateId: string;
  commit: string;
  status: 'passed' | 'failed' | 'cancelled' | 'error';
}) {
  return {
    intent: {
      schemaVersion: '1',
      id: input.effectId,
      kind: 'gate',
      activationId: input.activationId,
    },
    result: {
      schemaVersion: '1',
      effectId: input.effectId,
      kind: 'gate',
      activationId: input.activationId,
      gateId: input.gateId,
      gateResult: {
        schemaVersion: '1',
        gateId: input.gateId,
        effectId: input.effectId,
        commit: input.commit,
        status: input.status,
      },
    },
  };
}

function mainlineRun(input: {
  runId: string;
  activationId: string;
  records: Record<string, unknown>;
  effects: Array<{ intent: unknown; result: unknown | null }>;
}) {
  return {
    runId: input.runId,
    version: 1,
    snapshot: {
      schemaVersion: '1',
      definition: {
        id: `revision:${input.runId}`,
        linearOrder: ['impl'],
        nextNodeById: { impl: null },
        collaborationByRequester: {},
      },
    },
    state: {
      status: 'Running',
      currentNodeId: 'impl',
      activeActivationId: input.activationId,
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    activations: [{
      id: input.activationId,
      nodeId: 'impl',
      role: 'mainline',
      cause: 'flow_start',
      status: 'active',
    }],
    attempts: [{
      id: `attempt:${input.activationId}`,
      activationId: input.activationId,
      number: 1,
      status: 'completed',
    }],
    records: input.records,
    audit: [],
    effects: input.effects,
  };
}

describe('S4 GateCompletionFact identity (activationId + gateId + deliveryCommit)', () => {
  test('projects exactly one gateCompletionFacts entry for a passing GateResult, bound to its exact activation/gate/commit', () => {
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:single-gate',
      activationId: 'activation:impl:1',
      records: baseRecords({
        outcomeByActivation: {
          'activation:impl:1': {
            schemaVersion: '1',
            type: 'completed',
            output: { summary: 'done', data: {} },
          },
        },
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [
        gateEffect({
          effectId: 'effect:gate-1',
          activationId: 'activation:impl:1',
          gateId: 'gate:test',
          commit: commit('1'),
          status: 'passed',
        }),
      ],
    }));

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:test',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-1',
        status: 'passed',
      },
    ]);
  });

  test('a passing Gate A never completes Gate B for the same activation, and a failing Gate B keeps its own structured fact', () => {
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:two-gates',
      activationId: 'activation:impl:1',
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [
        gateEffect({
          effectId: 'effect:gate-a',
          activationId: 'activation:impl:1',
          gateId: 'gate:A',
          commit: commit('1'),
          status: 'passed',
        }),
        gateEffect({
          effectId: 'effect:gate-b',
          activationId: 'activation:impl:1',
          gateId: 'gate:B',
          commit: commit('1'),
          status: 'failed',
        }),
      ],
    }));

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:A',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-a',
        status: 'passed',
      },
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:B',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-b',
        status: 'failed',
      },
    ]);
  });

  test('a Gate pass bound to a stale delivery commit does not satisfy a later redelivery of the same activation', () => {
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:redelivered',
      activationId: 'activation:impl:1',
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [
        gateEffect({
          effectId: 'effect:gate-1',
          activationId: 'activation:impl:1',
          gateId: 'gate:test',
          commit: commit('1'),
          status: 'passed',
        }),
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:redelivery',
            kind: 'delivery',
            activationId: 'activation:impl:1',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:redelivery',
            kind: 'delivery',
            activationId: 'activation:impl:1',
            commit: commit('2'),
            changed: true,
          },
        },
      ],
    }));

    expect(
      (reduced.records.deliveryByActivation as Record<string, unknown>)[
        'activation:impl:1'
      ],
    ).toMatchObject({
      commit: commit('2'),
    });
    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:test',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-1',
        status: 'passed',
      },
    ]);
  });

  test('a Gate completion cannot be reused by a different activation, even for the same gate and commit', () => {
    const reduced = reduceRunFacts({
      runId: 'run:distinct-activations',
      version: 1,
      snapshot: {
        schemaVersion: '1',
        definition: {
          id: 'revision:distinct-activations',
          linearOrder: ['impl'],
          nextNodeById: { impl: null },
          collaborationByRequester: {},
        },
      },
      state: {
        status: 'Running',
        currentNodeId: 'impl',
        activeActivationId: 'activation:impl:2',
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      activations: [
        {
          id: 'activation:impl:1',
          nodeId: 'impl',
          role: 'mainline',
          cause: 'flow_start',
          status: 'inactive',
        },
        {
          id: 'activation:impl:2',
          nodeId: 'impl',
          role: 'mainline',
          cause: 'flow_start',
          status: 'active',
        },
      ],
      attempts: [
        {
          id: 'attempt:impl:1',
          activationId: 'activation:impl:1',
          number: 1,
          status: 'completed',
        },
        {
          id: 'attempt:impl:2',
          activationId: 'activation:impl:2',
          number: 1,
          status: 'completed',
        },
      ],
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
          'activation:impl:2': { commit: commit('1') },
        },
      }),
      audit: [],
      effects: [
        gateEffect({
          effectId: 'effect:gate-1',
          activationId: 'activation:impl:1',
          gateId: 'gate:test',
          commit: commit('1'),
          status: 'passed',
        }),
      ],
    });

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:test',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-1',
        status: 'passed',
      },
    ]);
  });

  test('a failing optional Gate keeps its own structured completion fact instead of being dropped or marked passed', () => {
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:optional-gate-failed',
      activationId: 'activation:impl:1',
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [
        gateEffect({
          effectId: 'effect:gate-optional',
          activationId: 'activation:impl:1',
          gateId: 'gate:optional',
          commit: commit('1'),
          status: 'failed',
        }),
      ],
    }));

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:optional',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-optional',
        status: 'failed',
      },
    ]);
  });

  test('replaying the same effect does not duplicate its gateCompletionFacts entry', () => {
    const effect = gateEffect({
      effectId: 'effect:gate-1',
      activationId: 'activation:impl:1',
      gateId: 'gate:test',
      commit: commit('1'),
      status: 'passed',
    });
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:replayed-effect',
      activationId: 'activation:impl:1',
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [effect, effect],
    }));

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:test',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-1',
        status: 'passed',
      },
    ]);
  });

  test('a second result that conflicts with an already-recorded identity is rejected rather than producing a contradicting fact', () => {
    const reduced = reduceRunFacts(mainlineRun({
      runId: 'run:conflicting-identity',
      activationId: 'activation:impl:1',
      records: baseRecords({
        deliveryByActivation: {
          'activation:impl:1': { commit: commit('1') },
        },
      }),
      effects: [
        gateEffect({
          effectId: 'effect:gate-first',
          activationId: 'activation:impl:1',
          gateId: 'gate:test',
          commit: commit('1'),
          status: 'passed',
        }),
        gateEffect({
          effectId: 'effect:gate-second',
          activationId: 'activation:impl:1',
          gateId: 'gate:test',
          commit: commit('1'),
          status: 'failed',
        }),
      ],
    }));

    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:impl:1',
        gateId: 'gate:test',
        deliveryCommit: commit('1'),
        gateResultEffectId: 'effect:gate-first',
        status: 'passed',
      },
    ]);
  });
});

describe('M3 collaboration facts reduced from production effects', () => {
  test('marks the matching collaboration delivery gate-complete after its Gate passes, projected precisely by frame delivery commit and gateId', () => {
    const reduced = reduceRunFacts({
      runId: 'run:collaboration-gate',
      version: 9,
      snapshot: {
        schemaVersion: '1',
        definition: {
          id: 'revision:collaboration-gate',
          linearOrder: ['test', 'implementation'],
          nextNodeById: { test: 'implementation', implementation: null },
          collaborationByRequester: {},
        },
      },
      state: {
        status: 'Running',
        currentNodeId: 'implementation',
        activeActivationId: 'activation:test:collaborator',
        activeCollaborationFrame: {
          id: 'frame:1',
          requesterActivationId: 'activation:implementation:1',
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          round: 1,
        },
        pendingEffect: null,
      },
      activations: [{
        id: 'activation:test:collaborator',
        nodeId: 'test',
        role: 'collaborator',
        cause: 'collaboration_target',
        collaborationFrameId: 'frame:1',
        status: 'active',
      }],
      attempts: [{
        id: 'attempt:test:collaborator',
        activationId: 'activation:test:collaborator',
        number: 1,
        status: 'completed',
      }],
      records: {
        outcomeByActivation: {
          'activation:test:collaborator': {
            schemaVersion: '1',
            type: 'completed',
            output: { summary: 'fixture repaired', data: {} },
          },
        },
        retryApprovedActivationIds: [],
        restoredActivationIds: [],
        deliveryByActivation: {},
        requiredGatePassedActivationIds: [],
        collaborationRequestByFrame: {},
        hardCheckPassedFrameIds: ['frame:1'],
        checkpointByFrame: {
          'frame:1': { commit: '1'.repeat(40) },
        },
        roleReviewByFrame: {},
        admissionByFrame: {
          'frame:1': { disposition: 'admit' },
        },
        collaborationDeliveryByFrame: {},
      },
      audit: [],
      effects: [
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:collaboration-delivery',
            kind: 'collaboration_delivery',
            activationId: 'activation:test:collaborator',
            frameId: 'frame:1',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:collaboration-delivery',
            kind: 'collaboration_delivery',
            activationId: 'activation:test:collaborator',
            frameId: 'frame:1',
            commit: '2'.repeat(40),
            changed: true,
            requiredGatesPassed: false,
          },
        },
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:collaborator-gate',
            kind: 'gate',
            activationId: 'activation:test:collaborator',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:collaborator-gate',
            kind: 'gate',
            activationId: 'activation:test:collaborator',
            gateId: 'gate:test',
            gateResult: {
              schemaVersion: '1',
              gateId: 'gate:test',
              effectId: 'effect:collaborator-gate',
              commit: '2'.repeat(40),
              status: 'passed',
            },
          },
        },
      ],
    });

    expect(reduced.records).toMatchObject({
      requiredGatePassedActivationIds: ['activation:test:collaborator'],
      collaborationDeliveryByFrame: {
        'frame:1': {
          activationId: 'activation:test:collaborator',
          commit: '2'.repeat(40),
          requiredGatesPassed: true,
        },
      },
    });
    expect(reduced.records.gateCompletionFacts).toEqual([
      {
        schemaVersion: '1',
        activationId: 'activation:test:collaborator',
        gateId: 'gate:test',
        deliveryCommit: '2'.repeat(40),
        gateResultEffectId: 'effect:collaborator-gate',
        status: 'passed',
      },
    ]);
  });
});
