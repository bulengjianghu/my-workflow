import { describe, expect, test } from 'vitest';

import { orchestrateCollaborationAdmission } from '../src/index.js';

const startHead = '1'.repeat(40);
const checkpointHead = '2'.repeat(40);

const issue = {
  schemaVersion: '1' as const,
  classification: 'test_fixture_defect' as const,
  reproduction: { failingIds: ['fixture regression'] },
  expected: 'the fixture represents the approved contract',
  actual: 'the fixture still represents the old contract',
  evidence: [],
  workspace: { startHead, currentHead: startHead },
  requestedAction: 'repair the fixture',
};

function command() {
  return {
    frameId: 'frame-1',
    requester: {
      nodeId: 'implementation',
      activationId: 'activation-implementation-1',
      role: 'mainline' as const,
    },
    currentNodeId: 'implementation',
    authorizedTarget: {
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      maxRounds: 2,
      onLimit: 'wait_for_user' as const,
      roleReviewPolicyId: 'review:test-role',
    },
    requestedTargetNodeId: 'test',
    completedMainlineNodeIds: ['test'],
    nextRound: 1,
    issue: structuredClone(issue),
    startHead,
    writeScope: ['packages/**/src/**'],
    ownership: {
      runId: 'run-1',
      activationId: 'activation-implementation-1',
      effectId: 'effect-checkpoint-1',
    },
  };
}

function fixture(options?: {
  readonly changes?: readonly { readonly kind: string; readonly path: string }[];
  readonly review?: 'admit' | 'return_to_requester' | 'wait_for_user' | 'throw';
}) {
  const calls: string[] = [];
  const dependencies = {
    workspace: {
      inspect: async () => {
        calls.push('hard-check');
        return {
          head: startHead,
          staged: false,
          changes: options?.changes ?? [{ kind: 'modified', path: 'packages/a/src/a.ts' }],
        };
      },
      createCommit: async () => {
        calls.push('checkpoint');
        return checkpointHead;
      },
    },
    roleReview: {
      review: async () => {
        calls.push('role-review');
        if (options?.review === 'throw') throw new Error('review unavailable');
        return {
          disposition: options?.review ?? 'admit',
          evidence: [],
        };
      },
    },
  };
  return { calls, dependencies };
}

describe('M2.1 collaboration request admission', () => {
  test.each([
    ['requester identity', (input: ReturnType<typeof command>) => {
      input.requester.nodeId = 'test';
    }],
    ['frozen target', (input: ReturnType<typeof command>) => {
      input.requestedTargetNodeId = 'other';
    }],
    ['completed mainline history', (input: ReturnType<typeof command>) => {
      input.completedMainlineNodeIds = [];
    }],
    ['round limit', (input: ReturnType<typeof command>) => {
      input.nextRound = 3;
    }],
  ])('rejects an invalid %s before any workspace effect', async (_name, mutate) => {
    const input = command();
    mutate(input);
    const { calls, dependencies } = fixture();

    await expect(orchestrateCollaborationAdmission(dependencies, input)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test('requires a schema-valid structured issue before any workspace effect', async () => {
    const input = command();
    Reflect.deleteProperty(input.issue, 'requestedAction');
    const { calls, dependencies } = fixture();

    await expect(orchestrateCollaborationAdmission(dependencies, input)).rejects.toThrow(
      /issue|requestedAction|schema/i,
    );
    expect(calls).toEqual([]);
  });

  test('runs hard write-scope and Git checks before checkpoint and never reviews a violation', async () => {
    const { calls, dependencies } = fixture({
      changes: [{ kind: 'modified', path: 'outside/a.ts' }],
    });

    await expect(
      orchestrateCollaborationAdmission(dependencies, command()),
    ).rejects.toThrow(/scope|allowlist|outside/i);
    expect(calls).toEqual(['hard-check']);
  });

  test.each([
    'admit',
    'return_to_requester',
    'wait_for_user',
  ] as const)('checkpoints before mapping the read-only review disposition %s', async (disposition) => {
    const { calls, dependencies } = fixture({ review: disposition });

    await expect(orchestrateCollaborationAdmission(dependencies, command())).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
      disposition,
      reviewEvidence: [],
    });
    expect(calls).toEqual(['hard-check', 'checkpoint', 'role-review']);
  });

  test('defaults a role-review execution failure to wait_for_user after checkpoint', async () => {
    const { calls, dependencies } = fixture({ review: 'throw' });

    await expect(orchestrateCollaborationAdmission(dependencies, command())).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
      disposition: 'wait_for_user',
    });
    expect(calls).toEqual(['hard-check', 'checkpoint', 'role-review']);
  });
});
