import { describe, expect, test } from 'vitest';

import {
  orchestrateCollaborationAdmission,
  orchestrateCollaborationHardCheck,
} from '../src/index.js';

const startHead = '1'.repeat(40);
const checkpointCommit = '2'.repeat(40);

function issue() {
  return {
    schemaVersion: '1' as const,
    classification: 'test_fixture_defect' as const,
    reproduction: { failingIds: ['fixture regression'] },
    expected: 'the fixture represents the approved contract',
    actual: 'the fixture still represents the old contract',
    evidence: [],
    workspace: { startHead, currentHead: startHead },
    requestedAction: 'repair the fixture',
  };
}

// A Proxy that only exposes the declared read-only members. Any attempt to
// reach for a commit-creating capability (or anything else undeclared) fails
// loudly instead of silently succeeding, proving the hard check is read-only
// regardless of what method name an implementation might reach for.
function readOnlyWorkspace(
  inspect: () => Promise<Record<string, unknown>>,
): { inspect(): Promise<Record<string, unknown>> } {
  const target = { inspect };
  return new Proxy(target, {
    get(current, property, receiver) {
      if (Reflect.has(current, property)) return Reflect.get(current, property, receiver);
      throw new Error(
        `collaboration hard check must not access workspace.${String(property)}`,
      );
    },
  }) as { inspect(): Promise<Record<string, unknown>> };
}

function hardCheckCommand() {
  return {
    frameId: 'frame-1',
    requester: {
      nodeId: 'implementation',
      role: 'mainline' as const,
    },
    currentNodeId: 'implementation',
    authorizedTarget: {
      requesterNodeId: 'implementation',
      collaboratorNodeId: 'test',
      maxRounds: 2,
      onLimit: 'wait_for_user' as const,
    },
    requestedTargetNodeId: 'test',
    completedMainlineNodeIds: ['test'],
    nextRound: 1,
    issue: issue(),
    startHead,
    writeScope: ['packages/**/src/**'],
  };
}

function hardCheckFixture(options?: {
  readonly head?: string;
  readonly staged?: boolean;
  readonly changes?: readonly { readonly kind: string; readonly path: string; readonly oldPath?: string }[];
  readonly externalModification?: boolean;
  readonly sensitiveHit?: boolean;
}) {
  const calls: string[] = [];
  const workspace = readOnlyWorkspace(async () => {
    calls.push('inspect');
    return {
      head: options?.head ?? startHead,
      staged: options?.staged ?? false,
      changes: options?.changes ?? [{ kind: 'modified', path: 'packages/a/src/a.ts' }],
      ...(options?.externalModification === undefined
        ? {}
        : { externalModification: options.externalModification }),
      ...(options?.sensitiveHit === undefined
        ? {}
        : { sensitiveHit: options.sensitiveHit }),
    };
  });
  return { calls, dependencies: { workspace } };
}

describe('M2.1 collaboration hard check (read-only, no checkpoint)', () => {
  test.each([
    ['requester identity', (input: ReturnType<typeof hardCheckCommand>) => {
      input.requester.nodeId = 'test';
    }],
    ['collaborator attempting a nested collaboration request', (
      input: ReturnType<typeof hardCheckCommand>,
    ) => {
      (input.requester as { role: string }).role = 'collaborator';
    }],
    ['frozen target', (input: ReturnType<typeof hardCheckCommand>) => {
      input.requestedTargetNodeId = 'other';
    }],
    ['completed mainline history', (input: ReturnType<typeof hardCheckCommand>) => {
      input.completedMainlineNodeIds = [];
    }],
    ['round limit', (input: ReturnType<typeof hardCheckCommand>) => {
      input.nextRound = 3;
    }],
  ])('rejects an invalid %s before any workspace read', async (_name, mutate) => {
    const command = hardCheckCommand();
    mutate(command);
    const { calls, dependencies } = hardCheckFixture();

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test('requires a schema-valid structured issue before any workspace read', async () => {
    const command = hardCheckCommand();
    Reflect.deleteProperty(command.issue, 'requestedAction');
    const { calls, dependencies } = hardCheckFixture();

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /issue|requestedAction|schema/i,
    );
    expect(calls).toEqual([]);
  });

  test('rejects an issue whose recorded start/current HEAD does not match the Activation startHead fact', async () => {
    const command = hardCheckCommand();
    command.issue.workspace.currentHead = 'f'.repeat(40);
    const { calls, dependencies } = hardCheckFixture();

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /workspace|head|activation/i,
    );
    expect(calls).toEqual([]);
  });

  test('rejects real workspace HEAD drift discovered only by inspecting the workspace', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({ head: 'e'.repeat(40) });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /head|drift/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('rejects staged changes discovered only by inspecting the workspace', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({ staged: true });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /stag/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('rejects a changed path outside the frozen write-scope allowlist', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({
      changes: [{ kind: 'modified', path: 'outside/a.ts' }],
    });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /scope|allowlist|outside/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('rejects a renamed path whose original location is outside the frozen write-scope allowlist', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({
      changes: [{
        kind: 'renamed',
        path: 'packages/a/src/renamed.ts',
        oldPath: 'outside/original.ts',
      }],
    });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /scope|allowlist|outside/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('rejects a workspace fact reporting modification from outside the owning process', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({ externalModification: true });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /external/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('rejects a workspace fact reporting a sensitive-content hit', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture({ sensitiveHit: true });

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).rejects.toThrow(
      /sensitive/i,
    );
    expect(calls).toEqual(['inspect']);
  });

  test('passes a clean in-scope diff and returns a structured hard-check fact without ever creating a commit', async () => {
    const command = hardCheckCommand();
    const { calls, dependencies } = hardCheckFixture();

    await expect(orchestrateCollaborationHardCheck(dependencies, command)).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
    });
    expect(calls).toEqual(['inspect']);
  });
});

function admissionCommand() {
  return {
    frameId: 'frame-1',
    hardCheck: { schemaVersion: '1' as const, frameId: 'frame-1', hardCheck: 'passed' as const },
    checkpointCommit,
    requesterNodeId: 'implementation',
    collaboratorNodeId: 'test',
    roleReviewPolicyId: 'review:test-role' as string | undefined,
    issue: issue(),
  };
}

function admissionFixture(options?: {
  readonly review?: 'admit' | 'return_to_requester' | 'wait_for_user' | 'throw';
}) {
  const calls: string[] = [];
  const reviewCalls: unknown[] = [];
  const dependencies = {
    roleReview: {
      review: async (input: unknown) => {
        calls.push('role-review');
        reviewCalls.push(input);
        if (options?.review === 'throw') throw new Error('review unavailable');
        return {
          disposition: options?.review ?? 'admit',
          evidence: [],
        };
      },
    },
  };
  return { calls, reviewCalls, dependencies };
}

describe('M2.1 collaboration admission (checkpoint already created by the scheduler)', () => {
  test('rejects a hard-check fact that has not passed', async () => {
    const command = admissionCommand();
    (command.hardCheck as { hardCheck: string }).hardCheck = 'pending';
    const { calls, dependencies } = admissionFixture();

    await expect(orchestrateCollaborationAdmission(dependencies, command)).rejects.toThrow(
      /hardCheck|passed/i,
    );
    expect(calls).toEqual([]);
  });

  test('rejects a hard-check fact recorded for a different frame', async () => {
    const command = admissionCommand();
    command.hardCheck = {
      schemaVersion: '1',
      frameId: 'frame-other',
      hardCheck: 'passed',
    };
    const { calls, dependencies } = admissionFixture();

    await expect(orchestrateCollaborationAdmission(dependencies, command)).rejects.toThrow(
      /frame/i,
    );
    expect(calls).toEqual([]);
  });

  test('rejects a malformed scheduler checkpoint commit', async () => {
    const command = admissionCommand();
    command.checkpointCommit = 'not-a-full-sha';
    const { calls, dependencies } = admissionFixture();

    await expect(orchestrateCollaborationAdmission(dependencies, command)).rejects.toThrow(
      /commit|sha/i,
    );
    expect(calls).toEqual([]);
  });

  test('never gains access to any workspace inspect or commit capability', async () => {
    const command = admissionCommand();
    const { dependencies } = admissionFixture();

    expect(Reflect.has(dependencies, 'workspace')).toBe(false);

    await orchestrateCollaborationAdmission(dependencies, command);
  });

  test('admits without invoking role review when the authorization carries no review policy', async () => {
    const command = admissionCommand();
    command.roleReviewPolicyId = undefined;
    const { calls, dependencies } = admissionFixture();

    await expect(orchestrateCollaborationAdmission(dependencies, command)).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
      disposition: 'admit',
    });
    expect(calls).toEqual([]);
  });

  test.each([
    'admit',
    'return_to_requester',
    'wait_for_user',
  ] as const)('maps the read-only review disposition %s using exactly the scheduler checkpoint commit', async (disposition) => {
    const command = admissionCommand();
    const { calls, reviewCalls, dependencies } = admissionFixture({ review: disposition });

    await expect(orchestrateCollaborationAdmission(dependencies, command)).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
      disposition,
      reviewEvidence: [],
    });
    expect(calls).toEqual(['role-review']);
    expect(reviewCalls).toEqual([
      expect.objectContaining({
        policyId: 'review:test-role',
        frameId: 'frame-1',
        requesterNodeId: 'implementation',
        collaboratorNodeId: 'test',
        checkpointCommit,
      }),
    ]);
  });

  test('defaults a role-review execution failure to wait_for_user', async () => {
    const command = admissionCommand();
    const { calls, dependencies } = admissionFixture({ review: 'throw' });

    await expect(orchestrateCollaborationAdmission(dependencies, command)).resolves.toEqual({
      schemaVersion: '1',
      frameId: 'frame-1',
      hardCheck: 'passed',
      disposition: 'wait_for_user',
    });
    expect(calls).toEqual(['role-review']);
  });
});
