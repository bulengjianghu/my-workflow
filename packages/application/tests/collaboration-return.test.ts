import { describe, expect, test } from 'vitest';

import { orchestrateCollaborationReturn } from '../src/index.js';

const requesterStartHead = '1'.repeat(40);
const checkpointHead = '2'.repeat(40);
const collaborationHead = '3'.repeat(40);
const definitionContentHash = `sha256:${'a'.repeat(64)}`;

function command(round = 1) {
  return {
    runId: 'run-1',
    frame: {
      id: `frame-${round}`,
      round,
      requesterNodeId: 'implementation',
      requesterActivationId: `activation-implementation-${round}`,
      collaboratorNodeId: 'test',
    },
    currentNodeId: 'implementation',
    requesterWorkspace: {
      activationStartHead: requesterStartHead,
      checkpointCommit: checkpointHead,
    },
    collaborator: {
      activationId: `activation-test-collaboration-${round}`,
      startHead: checkpointHead,
      writeScope: ['packages/**/tests/**'],
      output: {
        summary: `fixture repaired in round ${round}`,
        data: { round },
      },
    },
    deliveryEffectId: `effect-collaboration-delivery-${round}`,
    gateEffectId: `effect-collaboration-gate-${round}`,
    definitionContentHash,
    gate: {
      schemaVersion: '1',
      id: 'gate:unit',
      required: true,
      executable: 'pnpm',
      args: ['test:unit'],
      acceptedExitCodes: [0],
      timeoutMs: 60_000,
      onFailure: 'fail',
    },
  };
}

function fixture(round = 1) {
  const calls: string[] = [];
  const persisted: unknown[] = [];
  const dependencies = {
    workspace: {
      inspect: async () => {
        calls.push('inspect-collaborator-diff');
        return {
          head: checkpointHead,
          staged: false,
          changes: [{
            kind: 'modified',
            path: 'packages/application/tests/fixture.ts',
          }],
        };
      },
      createCommit: async () => {
        calls.push('collaboration-delivery');
        return collaborationHead;
      },
    },
    gateExecution: {
      execute: async (input: Readonly<Record<string, unknown>>) => {
        calls.push('gate');
        expect(input).toMatchObject({
          commit: collaborationHead,
          effectId: `effect-collaboration-gate-${round}`,
        });
        return {
          schemaVersion: '1' as const,
          gateId: 'gate:unit',
          effectId: `effect-collaboration-gate-${round}`,
          definitionContentHash,
          commit: collaborationHead,
          status: 'passed' as const,
          exitCode: 0,
          signal: null,
          timedOut: false,
          startedAt: '2026-07-24T01:00:00.000Z',
          finishedAt: '2026-07-24T01:00:01.000Z',
          evidence: [],
        };
      },
    },
    runStore: {
      appendCollaborationFact: async (fact: unknown) => {
        calls.push(`persist:${String(Reflect.get(fact as object, 'type'))}`);
        persisted.push(structuredClone(fact));
      },
    },
    idGenerator: (kind: 'activation' | 'attempt') =>
      `${kind}-implementation-return-${round}`,
  };
  return { calls, dependencies, persisted };
}

describe('M2.2 collaboration delivery, gate, and return orchestration', () => {
  test('persists a gated collaboration delivery before closing the frame with a fresh requester activation', async () => {
    const input = command();
    const original = structuredClone(input);
    const { calls, dependencies, persisted } = fixture();

    const result = await orchestrateCollaborationReturn(dependencies, input);

    expect(input).toEqual(original);
    expect(calls).toEqual([
      'inspect-collaborator-diff',
      'collaboration-delivery',
      'persist:collaboration_delivery',
      'gate',
      'persist:collaboration_gate',
      'persist:collaboration_return',
    ]);
    expect(persisted.slice(0, 2)).toEqual([
      expect.objectContaining({
        type: 'collaboration_delivery',
        frameId: 'frame-1',
        activationId: 'activation-test-collaboration-1',
        commit: collaborationHead,
        requiredGatesPassed: false,
        currentNodeId: 'implementation',
      }),
      expect.objectContaining({
        type: 'collaboration_gate',
        frameId: 'frame-1',
        commit: collaborationHead,
        status: 'passed',
        currentNodeId: 'implementation',
      }),
    ]);
    expect(result).toMatchObject({
      currentNodeId: 'implementation',
      activeCollaborationFrame: null,
      collaborationDelivery: {
        frameId: 'frame-1',
        activationId: 'activation-test-collaboration-1',
        commit: collaborationHead,
        requiredGatesPassed: true,
      },
      returnedActivation: {
        id: 'activation-implementation-return-1',
        nodeId: 'implementation',
        role: 'mainline',
        cause: 'collaboration_return',
        collaborationFrameId: 'frame-1',
      },
      returnedAttempt: {
        id: 'attempt-implementation-return-1',
        activationId: 'activation-implementation-return-1',
        number: 1,
        status: 'running',
      },
    });
  });

  test('keeps requester WIP, collaborator diff, and return input distinct across a second round', async () => {
    const first = fixture(1);
    const second = fixture(2);

    const firstResult = await orchestrateCollaborationReturn(
      first.dependencies,
      command(1),
    );
    const secondResult = await orchestrateCollaborationReturn(
      second.dependencies,
      command(2),
    );

    expect(firstResult.returnContext).toEqual({
      requesterActivationStartHead: requesterStartHead,
      requesterCheckpointCommit: checkpointHead,
      collaboratorDeliveryCommit: collaborationHead,
      collaboratorOutput: {
        summary: 'fixture repaired in round 1',
        data: { round: 1 },
      },
    });
    expect(secondResult.returnContext).toEqual({
      requesterActivationStartHead: requesterStartHead,
      requesterCheckpointCommit: checkpointHead,
      collaboratorDeliveryCommit: collaborationHead,
      collaboratorOutput: {
        summary: 'fixture repaired in round 2',
        data: { round: 2 },
      },
    });
    expect(secondResult.returnedActivation.id).not.toBe(
      firstResult.returnedActivation.id,
    );
    expect(secondResult.returnedActivation.collaborationFrameId).toBe('frame-2');
  });

  test('a diff-free collaborator delivery references the current HEAD and never creates an empty commit', async () => {
    const { calls, dependencies, persisted } = fixture();
    dependencies.workspace.inspect = async () => {
      calls.push('inspect-collaborator-diff');
      return { head: checkpointHead, staged: false, changes: [] };
    };
    dependencies.workspace.createCommit = async () => {
      calls.push('collaboration-delivery');
      throw new Error('a diff-free collaboration delivery must not create a commit');
    };
    dependencies.gateExecution.execute = async (input: Readonly<Record<string, unknown>>) => {
      calls.push('gate');
      expect(input).toMatchObject({ commit: checkpointHead });
      return {
        schemaVersion: '1' as const,
        gateId: 'gate:unit',
        effectId: 'effect-collaboration-gate-1',
        definitionContentHash,
        commit: checkpointHead,
        status: 'passed' as const,
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: '2026-07-24T01:00:00.000Z',
        finishedAt: '2026-07-24T01:00:01.000Z',
        evidence: [],
      };
    };

    const result = await orchestrateCollaborationReturn(dependencies, command());

    expect(calls).not.toContain('collaboration-delivery');
    expect(persisted[0]).toEqual(expect.objectContaining({
      type: 'collaboration_delivery',
      commit: checkpointHead,
      changed: false,
    }));
    expect(result.collaborationDelivery.commit).toBe(checkpointHead);
  });
});
