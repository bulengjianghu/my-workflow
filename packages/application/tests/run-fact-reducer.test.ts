import { describe, expect, test } from 'vitest';

import { reduceRunFacts } from '../src/index.js';

describe('M3 collaboration facts reduced from production effects', () => {
  test('marks the matching collaboration delivery gate-complete after its Gate passes', () => {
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
  });
});
