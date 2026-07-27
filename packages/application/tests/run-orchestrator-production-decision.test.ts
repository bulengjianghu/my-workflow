import { describe, expect, test, vi } from 'vitest';

import {
  createRunOrchestrator,
  queryRunDetail,
} from '../src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const commit = (character: string): string => character.repeat(40);

function waitingFixture() {
  const policy = {
    schemaVersion: '1',
    id: 'decision:collaboration-limit',
    reason: 'collaboration_limit',
    options: [
      { id: 'option:continue', action: 'continue', input: 'required_text' },
      { id: 'option:cancel', action: 'cancel', input: 'none' },
    ],
  };
  const facts = {
    runId: 'run:decision-production',
    version: 7,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:decision-production',
      runId: 'run:decision-production',
      definitionContentHash: digest('a'),
      definition: {
        id: 'revision:decision-production',
        contentHash: digest('a'),
        nodes: [{
          id: 'implementation',
          decisionPolicyIds: [policy.id],
        }],
        linearOrder: ['test', 'implementation'],
        nextNodeById: { test: 'implementation', implementation: null },
        collaborationByRequester: {},
        decisionPolicies: { [policy.id]: policy },
      },
    },
    revision: {
      id: 'revision:decision-production',
      contentHash: digest('a'),
      nodes: [{
        id: 'implementation',
        decisionPolicyIds: [policy.id],
      }],
      linearOrder: ['test', 'implementation'],
      nextNodeById: { test: 'implementation', implementation: null },
      collaborationByRequester: {},
      decisionPolicies: { [policy.id]: policy },
    },
    state: {
      status: 'Running',
      currentNodeId: 'implementation',
      activeActivationId: 'activation:implementation:1',
      activeCollaborationFrame: {
        id: 'frame:decision:1',
        requesterActivationId: 'activation:implementation:1',
        requesterNodeId: 'implementation',
        collaboratorNodeId: 'test',
        round: 1,
      },
      collaborationRounds: { implementation: 1 },
      pendingEffect: null,
    },
    activations: [{
      id: 'activation:implementation:1',
      nodeId: 'implementation',
      role: 'mainline',
      cause: 'flow_next',
      status: 'active',
    }],
    attempts: [{
      id: 'attempt:implementation:1',
      activationId: 'activation:implementation:1',
      number: 1,
      status: 'completed',
    }],
    records: {
      outcomeByActivation: {},
      retryApprovedActivationIds: [],
      restoredActivationIds: [],
      deliveryByActivation: {},
      requiredGatePassedActivationIds: [],
      collaborationRequestByFrame: {},
      hardCheckPassedFrameIds: ['frame:decision:1'],
      checkpointByFrame: {
        'frame:decision:1': {
          effectId: 'effect:checkpoint:decision',
          commit: commit('2'),
        },
      },
      roleReviewByFrame: {},
      admissionByFrame: {
        'frame:decision:1': { disposition: 'wait_for_user' },
      },
      collaborationDeliveryByFrame: {},
    },
    audit: Array.from({ length: 7 }, (_, index) => ({
      sequence: index + 1,
      type: 'FixtureFact',
    })),
    effects: [],
  };
  const commitEffectTransition = vi.fn(async (input: {
    readonly expectedVersion: number;
    readonly nextState: typeof facts.state;
    readonly records?: typeof facts.records;
    readonly audit: Readonly<Record<string, unknown>>;
  }) => {
    expect(input.expectedVersion).toBe(facts.version);
    facts.version += 1;
    facts.state = structuredClone(input.nextState);
    if (input.records !== undefined) {
      facts.records = structuredClone(input.records);
    }
    facts.audit.push(structuredClone(input.audit));
    return structuredClone(facts);
  });
  return { facts, commitEffectTransition };
}

describe('production HumanDecisionPoint opening', () => {
  test('atomically persists a frozen open point when scheduling waits for the user', async () => {
    const fixture = waitingFixture();
    const orchestrator = createRunOrchestrator({
      runStore: {
        getRun: async () => structuredClone(fixture.facts),
        commitEffectTransition: fixture.commitEffectTransition as never,
      },
      effectExecutor: { execute: vi.fn() },
      idGenerator: () => 'unused:effect',
      clock: () => new Date('2026-07-27T04:00:00.000Z'),
    });

    await expect(orchestrator.advanceRun({
      runId: fixture.facts.runId,
    })).resolves.toMatchObject({
      status: 'WaitingForUser',
      decisionPoint: {
        reason: 'collaboration_limit',
        responsibleActivationId: 'activation:implementation:1',
        options: [
          { id: 'option:continue' },
          { id: 'option:cancel' },
        ],
      },
    });

    expect(fixture.commitEffectTransition).toHaveBeenCalledOnce();
    expect(fixture.facts.state.status).toBe('WaitingForUser');
    expect(fixture.facts.records).toMatchObject({
      openDecisionPoint: {
        reason: 'collaboration_limit',
        checkpoint: {
          effectId: 'effect:checkpoint:decision',
          commit: commit('2'),
        },
      },
      decisionPoints: expect.any(Object),
      decisionResponses: [],
    });
    expect(fixture.facts.audit.at(-1)).toMatchObject({
      type: 'HumanDecisionOpened',
      source: 'machine',
      decisionPointId: expect.stringMatching(/^decision:/u),
    });
  });

  test('projects the currently open point from the same run record', async () => {
    const fixture = waitingFixture();
    const point = {
      schemaVersion: '1',
      id: 'decision:open',
      runId: fixture.facts.runId,
      reason: 'collaboration_limit',
      options: [
        { id: 'option:continue', action: 'continue', input: 'required_text' },
      ],
      openedAtSequence: 8,
      responsibleActivationId: 'activation:implementation:1',
      checkpoint: {
        effectId: 'effect:checkpoint:decision',
        commit: commit('2'),
      },
    };

    const detail = await queryRunDetail({
      readRunPort: {
        async readRunRecord() {
          return {
            snapshot: fixture.facts.snapshot,
            state: { ...fixture.facts.state, status: 'WaitingForUser' },
            records: fixture.facts.audit,
            control: { openDecisionPoint: point },
          };
        },
      },
      artifactReadPort: { async getArtifactMetadata() { return undefined; } },
      commitReadPort: { async getCommit() { return undefined; } },
    }, { runId: fixture.facts.runId });

    expect(detail).toMatchObject({
      runId: fixture.facts.runId,
      decisionPoint: point,
    });
  });
});
