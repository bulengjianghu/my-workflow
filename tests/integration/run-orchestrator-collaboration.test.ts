import {
  mkdtemp,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  applyWorkflowEvent,
  assertWorkflowInvariants,
} from '../../packages/core/src/index.js';
import {
  GitWorkspaceAdapter,
} from '../../packages/adapters/src/index.js';
import {
  createRunOrchestrator,
  orchestrateCollaborationHardCheck,
} from '../../packages/application/src/index.js';
import { createRepository, head } from './_helpers/git.js';

function issueFixture(startHead: string) {
  return {
    schemaVersion: '1' as const,
    classification: 'test_fixture_defect' as const,
    reproduction: { failingIds: ['fixture-round-1'] },
    expected: 'the historical test fixture matches the approved behavior',
    actual: 'the requester found stale fixture behavior',
    evidence: [],
    workspace: { startHead, currentHead: startHead },
    requestedAction: 'repair the fixture',
  };
}

function hardCheckCommand(input: {
  readonly startHead: string;
  readonly requesterNodeId?: string;
  readonly issueCurrentHead?: string;
}) {
  const issue = issueFixture(input.startHead);
  if (input.issueCurrentHead !== undefined) {
    issue.workspace.currentHead = input.issueCurrentHead;
  }
  return {
    frameId: 'frame-1',
    requester: {
      nodeId: input.requesterNodeId ?? 'implementation',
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
    issue,
    startHead: input.startHead,
    writeScope: ['tracked.txt'],
  };
}

describe('S3 collaboration hard check through a real WorkspacePort', () => {
  test('rejects a requester that is not the current mainline activation before touching the workspace', async () => {
    const repository = await createRepository('s3-hard-check-requester-');
    const directory = await mkdtemp(join(tmpdir(), 's3-hard-check-requester-state-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({
      repository,
      managedRoot: join(directory, 'worktrees'),
    });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare',
      runId: 'run-1',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    });
    const worktreeHead = await head(created.worktreeRealpath);

    await expect(orchestrateCollaborationHardCheck({ workspace }, hardCheckCommand({
      startHead: worktreeHead,
      requesterNodeId: 'someone-else',
    }))).rejects.toThrow(/requester|mainline|current/i);

    expect(await head(created.worktreeRealpath)).toBe(worktreeHead);
  });

  test('rejects an issue whose recorded HEAD does not match the real Activation/Workspace startHead fact before touching the workspace', async () => {
    const repository = await createRepository('s3-hard-check-head-');
    const directory = await mkdtemp(join(tmpdir(), 's3-hard-check-head-state-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({
      repository,
      managedRoot: join(directory, 'worktrees'),
    });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare',
      runId: 'run-1',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    });
    const worktreeHead = await head(created.worktreeRealpath);

    await expect(orchestrateCollaborationHardCheck({ workspace }, hardCheckCommand({
      startHead: worktreeHead,
      issueCurrentHead: 'f'.repeat(40),
    }))).rejects.toThrow(/workspace|head/i);

    expect(await head(created.worktreeRealpath)).toBe(worktreeHead);
  });

  test('a hard-check write-scope violation leaves the real HEAD unchanged and produces no checkpoint commit', async () => {
    const repository = await createRepository('s3-hard-check-scope-');
    const directory = await mkdtemp(join(tmpdir(), 's3-hard-check-scope-state-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({
      repository,
      managedRoot: join(directory, 'worktrees'),
    });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare',
      runId: 'run-1',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    });
    const worktreeHead = await head(created.worktreeRealpath);
    await writeFile(
      join(created.worktreeRealpath, 'outside-write-scope.txt'),
      'a write outside the frozen allowlist\n',
    );

    await expect(orchestrateCollaborationHardCheck({ workspace }, hardCheckCommand({
      startHead: worktreeHead,
    }))).rejects.toThrow(/scope|allowlist|outside/i);

    expect(await head(created.worktreeRealpath)).toBe(worktreeHead);
  });
});

describe('S3 nested collaboration is refused by the workflow scheduler', () => {
  test('a collaborator activation cannot itself request a new collaboration frame', () => {
    const run = {
      revision: {
        id: 'revision-1',
        contentHash: `sha256:${'a'.repeat(64)}`,
        linearOrder: ['test', 'implementation'],
        nextNodeById: { test: 'implementation', implementation: null },
        collaborationByRequester: {
          implementation: {
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            maxRounds: 2,
            onLimit: 'wait_for_user',
          },
        },
      },
      state: {
        status: 'Running',
        currentNodeId: 'implementation',
        activeActivationId: 'activation-test-collaboration-1',
        activeCollaborationFrame: {
          id: 'frame-1',
          requesterActivationId: 'activation-implementation-1',
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          round: 1,
        },
        collaborationRounds: { implementation: 1 },
        pendingEffect: null,
      },
      activations: [
        {
          id: 'activation-test-collaboration-1',
          nodeId: 'test',
          role: 'collaborator',
          cause: 'collaboration_target',
          collaborationFrameId: 'frame-1',
          status: 'active',
          startHead: '2'.repeat(40),
        },
      ],
      attempts: [
        {
          id: 'attempt-test-collaboration-1',
          activationId: 'activation-test-collaboration-1',
          number: 1,
          status: 'completed',
        },
      ],
      records: {
        outcomeByActivation: {},
        retryApprovedActivationIds: [],
        restoredActivationIds: [],
        deliveryByActivation: {},
        requiredGatePassedActivationIds: [],
        collaborationRequestByFrame: {},
        hardCheckPassedFrameIds: [],
        checkpointByFrame: { 'frame-1': { commit: '2'.repeat(40) } },
        roleReviewByFrame: {},
        admissionByFrame: {},
        collaborationDeliveryByFrame: {},
      },
    };

    expect(() =>
      applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId: 'frame-2',
        collaboratorNodeId: 'test',
      }),
    ).toThrowError(expect.objectContaining({ code: 'NESTED_COLLABORATION' }));
  });
});

function twoNodeRevision() {
  return {
    id: 'revision-1',
    contentHash: `sha256:${'a'.repeat(64)}`,
    linearOrder: ['test', 'implementation'],
    nextNodeById: { test: 'implementation', implementation: null },
    collaborationByRequester: {
      implementation: {
        requesterNodeId: 'implementation',
        collaboratorNodeId: 'test',
        maxRounds: 2,
        onLimit: 'wait_for_user',
      },
    },
  };
}

describe('S3 two-round return keeps exactly one frame and one active activation', () => {
  test('after each of two full collaboration rounds, the run never holds more than one active Activation or one active frame', () => {
    let run = {
      revision: twoNodeRevision(),
      state: {
        status: 'Running',
        currentNodeId: 'implementation',
        activeActivationId: 'activation-implementation-1',
        activeCollaborationFrame: null,
        collaborationRounds: {},
        pendingEffect: null,
      },
      activations: [{
        id: 'activation-test-mainline',
        nodeId: 'test',
        role: 'mainline',
        cause: 'flow_start',
        status: 'inactive',
        startHead: '1'.repeat(40),
      }, {
        id: 'activation-implementation-1',
        nodeId: 'implementation',
        role: 'mainline',
        cause: 'flow_next',
        status: 'active',
        startHead: '1'.repeat(40),
      }],
      attempts: [{
        id: 'attempt-implementation-1',
        activationId: 'activation-implementation-1',
        number: 1,
        status: 'completed',
      }],
      records: {
        outcomeByActivation: {
          'activation-test-mainline': {
            schemaVersion: '1',
            type: 'completed',
            output: { summary: 'historical completion', data: {} },
          },
          'activation-implementation-1': {
            schemaVersion: '1',
            type: 'collaboration_requested',
            issue: {
              schemaVersion: '1',
              classification: 'test_fixture_defect',
              reproduction: { steps: ['run the failing test'] },
              expected: 'fixture is valid',
              actual: 'fixture fails',
              evidence: [],
              workspace: { startHead: '1'.repeat(40), currentHead: '1'.repeat(40) },
              requestedAction: 'repair the fixture',
            },
          },
        },
        retryApprovedActivationIds: [],
        restoredActivationIds: [],
        deliveryByActivation: {
          'activation-test-mainline': { commit: '1'.repeat(40) },
        },
        requiredGatePassedActivationIds: ['activation-test-mainline'],
        collaborationRequestByFrame: {},
        hardCheckPassedFrameIds: [],
        checkpointByFrame: {},
        roleReviewByFrame: {},
        admissionByFrame: {},
        collaborationDeliveryByFrame: {},
      },
    };

    for (const round of [1, 2]) {
      const frameId = `frame-${round}`;
      const collaboratorActivationId = `activation-test-collaboration-${round}`;
      const returnActivationId = `activation-implementation-return-${round}`;

      run = applyWorkflowEvent(run, {
        type: 'collaboration_requested',
        frameId,
        collaboratorNodeId: 'test',
      });
      run.records.hardCheckPassedFrameIds.push(frameId);
      run.records.checkpointByFrame[frameId] = { commit: '2'.repeat(40) };
      run.records.admissionByFrame[frameId] = { disposition: 'admit' };
      assertWorkflowInvariants(run);
      expect(run.activations.filter(({ status }) => status === 'active')).toHaveLength(1);
      expect(
        Array.isArray(run.state.activeCollaborationFrame)
          ? run.state.activeCollaborationFrame.length
          : run.state.activeCollaborationFrame === null ? 0 : 1,
      ).toBe(1);

      run = applyWorkflowEvent(run, {
        type: 'collaborator_activated',
        frameId,
        activationId: collaboratorActivationId,
        attemptId: `attempt-test-collaboration-${round}`,
        startHead: '2'.repeat(40),
      });
      assertWorkflowInvariants(run);
      expect(run.activations.filter(({ status }) => status === 'active')).toHaveLength(1);

      run.records.outcomeByActivation[collaboratorActivationId] = {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: `fixture repaired round ${round}`, data: {} },
      };
      run = applyWorkflowEvent(run, {
        type: 'attempt_completed',
        activationId: collaboratorActivationId,
      });
      run.records.collaborationDeliveryByFrame[frameId] = {
        activationId: collaboratorActivationId,
        commit: '3'.repeat(40),
        requiredGatesPassed: true,
      };

      run = applyWorkflowEvent(run, {
        type: 'returned_to_current',
        frameId,
        activationId: returnActivationId,
        attemptId: `attempt-implementation-return-${round}`,
        startHead: '3'.repeat(40),
      });
      assertWorkflowInvariants(run);
      expect(run.activations.filter(({ status }) => status === 'active')).toHaveLength(1);
      expect(run.state.activeCollaborationFrame).toBeNull();
      expect(run.state.currentNodeId).toBe('implementation');

      // Prepare the freshly-returned mainline activation to request the
      // next round's collaboration in the same way the first one did.
      run.records.outcomeByActivation[returnActivationId] = {
        schemaVersion: '1',
        type: 'collaboration_requested',
        issue: {
          schemaVersion: '1',
          classification: 'test_fixture_defect',
          reproduction: { steps: ['run the failing test again'] },
          expected: 'fixture is valid',
          actual: 'fixture fails again',
          evidence: [],
          workspace: { startHead: '3'.repeat(40), currentHead: '3'.repeat(40) },
          requestedAction: 'repair the fixture again',
        },
      };
    }

    expect(new Set(run.activations.map(({ id }) => id)).size).toBe(run.activations.length);
  });
});

// S4: a collaborator node frozen with two required Gates (gate:A, gate:B)
// must clear each Gate as its own independent completion — driven through
// the real production loop (createRunOrchestrator + an in-memory store),
// never short-circuited by a stale boolean on collaborationDeliveryByFrame.
function s4Digest(character: string): string {
  return `sha256:${character.repeat(64)}`;
}

function s4Commit(character: string): string {
  return character.repeat(40);
}

function s4MultiGateFacts(input: { readonly runId: string }) {
  const frame = {
    id: 'frame:1',
    requesterActivationId: 'activation:impl:1',
    requesterNodeId: 'impl',
    collaboratorNodeId: 'test',
    round: 1,
  };
  const staleDeliveryCommit = s4Commit('9');
  const currentDeliveryCommit = s4Commit('3');
  return {
    runId: input.runId,
    version: 9,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:s4',
      definitionContentHash: s4Digest('a'),
      definition: {
        id: 'revision:s4',
        contentHash: s4Digest('a'),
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
      id: 'revision:s4',
      contentHash: s4Digest('a'),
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
      nodes: [
        {
          id: 'test',
          type: 'agent',
          executorId: 'executor:test',
          inputIds: [],
          gateIds: ['gate:A', 'gate:B'],
          writeScope: [],
        },
        {
          id: 'impl',
          type: 'agent',
          executorId: 'executor:impl',
          inputIds: [],
          gateIds: [],
          writeScope: [],
        },
      ],
    },
    state: {
      status: 'Running',
      currentNodeId: 'impl',
      activeActivationId: 'activation:test:collab',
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
        startHead: s4Commit('0'),
      },
      {
        id: 'activation:impl:1',
        nodeId: 'impl',
        role: 'mainline',
        cause: 'flow_next',
        status: 'inactive',
        startHead: s4Commit('1'),
      },
      {
        id: 'activation:test:collab',
        nodeId: 'test',
        role: 'collaborator',
        cause: 'collaboration_target',
        collaborationFrameId: 'frame:1',
        status: 'active',
        startHead: s4Commit('2'),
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
      {
        id: 'attempt:test:collab',
        activationId: 'activation:test:collab',
        number: 1,
        status: 'completed',
      },
    ],
    records: {
      outcomeByActivation: {
        'activation:test:mainline': {
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'historical completion', data: {} },
        },
        'activation:impl:1': {
          schemaVersion: '1',
          type: 'collaboration_requested',
          issue: issueFixture(s4Commit('1')),
        },
        'activation:test:collab': {
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'fixture repaired under two Gates', data: {} },
        },
      },
      retryApprovedActivationIds: [],
      restoredActivationIds: [],
      deliveryByActivation: {
        'activation:test:mainline': { commit: s4Commit('1') },
      },
      requiredGatePassedActivationIds: ['activation:test:mainline'],
      collaborationRequestByFrame: {
        'frame:1': {
          schemaVersion: '1',
          type: 'collaboration_requested',
          issue: issueFixture(s4Commit('1')),
        },
      },
      hardCheckPassedFrameIds: ['frame:1'],
      checkpointByFrame: {
        'frame:1': { commit: s4Commit('2') },
      },
      roleReviewByFrame: {},
      admissionByFrame: {
        'frame:1': { disposition: 'admit' },
      },
      // A prior run left a single stale boolean on the frame's collaboration
      // delivery, bound to an older commit than the collaborator's current
      // delivery — this must never be trusted as a completion proof for
      // either frozen Gate.
      collaborationDeliveryByFrame: {
        'frame:1': {
          activationId: 'activation:test:collab',
          commit: currentDeliveryCommit,
          requiredGatesPassed: true,
          staleBoundCommit: staleDeliveryCommit,
        },
      },
      // Forward-looking per-Gate completion ledger: empty until each of
      // gate:A and gate:B is independently proven against the current
      // collaboration delivery commit.
      gateCompletionFacts: {},
    },
    audit: Array.from({ length: 9 }, (_, index) => ({
      sequence: index + 1,
      type: 'FixtureFact',
    })),
    effects: [],
  };
}

function s4MemoryStore(initial: ReturnType<typeof s4MultiGateFacts>) {
  const facts = structuredClone(initial);
  const transitions: Array<Record<string, unknown>> = [];
  return {
    facts,
    transitions,
    async getRun(runId: string) {
      return runId === facts.runId ? structuredClone(facts) : undefined;
    },
    async commitEffectTransition(commit: Record<string, unknown>) {
      if (commit.expectedVersion !== facts.version) {
        throw new Error('run version CAS conflict');
      }
      transitions.push(structuredClone(commit));
      facts.state = structuredClone(commit.nextState as Record<string, unknown>);
      if (Array.isArray(commit.activations)) {
        facts.activations = structuredClone(commit.activations) as typeof facts.activations;
      }
      if (Array.isArray(commit.attempts)) {
        facts.attempts = structuredClone(commit.attempts) as typeof facts.attempts;
      }
      if (commit.records !== undefined) {
        facts.records = structuredClone(commit.records as Record<string, unknown>);
      }
      (facts.audit as unknown[]).push(structuredClone(commit.audit));
      if (commit.effectIntent !== undefined) {
        (facts.effects as unknown[]).push({
          intent: structuredClone(commit.effectIntent),
          result: null,
        });
      }
      if (commit.effectResult !== undefined) {
        const result = commit.effectResult as Record<string, unknown>;
        const stored = (facts.effects as Array<{
          intent: Record<string, unknown>;
          result: unknown;
        }>).find(({ intent }) => intent.id === result.effectId);
        if (stored === undefined) throw new Error('effect result has no intent');
        stored.result = structuredClone(result);
      }
      if (commit.runResult !== undefined) {
        (facts as Record<string, unknown>).runResult = structuredClone(commit.runResult);
      }
      facts.version += 1;
      return structuredClone(facts);
    },
  };
}

describe('S4 multi-Gate collaboration production loop', () => {
  test('drives gate:A then gate:B as independent completions against the current delivery before returning to the requester', async () => {
    const store = s4MemoryStore(s4MultiGateFacts({ runId: 'run:s4-two-gates' }));
    let nextId = 0;
    const execute = vi.fn(async (input: {
      run: Record<string, unknown>;
      effect: Record<string, unknown>;
    }) => {
      const activations = (input.run as { activations: Array<Record<string, unknown>> }).activations;
      const state = input.run.state as Record<string, unknown>;
      const activation = activations.find(({ id }) => id === state.activeActivationId);
      const kind = String(input.effect.kind);
      const effectId = String(input.effect.id);
      if (kind === 'gate') {
        const gateId = String(input.effect.gateId ?? 'gate:A');
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          gateId,
          commit: input.effect.commit,
          required: true,
          onFailure: 'fail',
          gateResult: {
            schemaVersion: '1',
            gateId,
            effectId,
            definitionContentHash: s4Digest('a'),
            commit: String(input.effect.commit ?? ''),
            status: 'passed',
            exitCode: 0,
            signal: null,
            timedOut: false,
            startedAt: '2026-07-29T08:00:00.000Z',
            finishedAt: '2026-07-29T08:00:01.000Z',
            evidence: [],
          },
        };
      }
      if (kind === 'start_process') {
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          outcome: {
            schemaVersion: '1',
            type: 'failed',
            code: 'EXPECTED_S4_RED_BOUND',
            message: 'Bound the RED scenario after the requester return is proven.',
          },
        };
      }
      throw new Error(`unexpected effect for the multi-Gate RED: ${kind}`);
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `s4:generated:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    await orchestrator.runUntilStable({ runId: 'run:s4-two-gates', maxSteps: 40 });

    const gateCalls = execute.mock.calls.filter(([call]) => call.effect.kind === 'gate');
    expect(gateCalls).toHaveLength(2);
    expect(gateCalls.map(([call]) => String(call.effect.gateId))).toEqual([
      'gate:A',
      'gate:B',
    ]);
    for (const [call] of gateCalls) {
      expect(call.effect.activationId).toBe('activation:test:collab');
      expect(call.effect.commit).toBe(s4Commit('3'));
      expect(call.effect.commit).not.toBe(s4Commit('9'));
    }
    expect(new Set(gateCalls.map(([call]) => call.effect.id)).size).toBe(2);

    const firstGateResultIndex = execute.mock.calls.findIndex(
      ([call]) => call.effect.kind === 'gate',
    );
    const firstReturnAttemptIndex = execute.mock.calls.findIndex(
      ([call]) => call.effect.kind === 'start_process',
    );
    expect(firstReturnAttemptIndex).toBeGreaterThan(firstGateResultIndex + 1);

    const returnedActivations = store.facts.activations.filter(
      ({ cause }) => cause === 'collaboration_return',
    );
    expect(returnedActivations).toHaveLength(1);
  });

  test('a gate:B failure keeps gate:A pass as a fact, never returns to the requester, and stops per the frozen onFailure policy', async () => {
    const store = s4MemoryStore(s4MultiGateFacts({ runId: 'run:s4-gate-b-fails' }));
    let nextId = 0;
    const execute = vi.fn(async (input: {
      run: Record<string, unknown>;
      effect: Record<string, unknown>;
    }) => {
      const activations = (input.run as { activations: Array<Record<string, unknown>> }).activations;
      const state = input.run.state as Record<string, unknown>;
      const activation = activations.find(({ id }) => id === state.activeActivationId);
      const kind = String(input.effect.kind);
      const effectId = String(input.effect.id);
      if (kind === 'gate') {
        const gateId = String(input.effect.gateId ?? 'gate:A');
        const passed = gateId === 'gate:A';
        return {
          schemaVersion: '1',
          effectId,
          kind,
          activationId: activation?.id,
          gateId,
          commit: input.effect.commit,
          required: true,
          onFailure: 'fail',
          gateResult: {
            schemaVersion: '1',
            gateId,
            effectId,
            definitionContentHash: s4Digest('a'),
            commit: String(input.effect.commit ?? ''),
            status: passed ? 'passed' : 'failed',
            exitCode: passed ? 0 : 1,
            signal: null,
            timedOut: false,
            startedAt: '2026-07-29T08:00:00.000Z',
            finishedAt: '2026-07-29T08:00:01.000Z',
            evidence: [],
          },
        };
      }
      throw new Error(`unexpected effect for the multi-Gate RED: ${kind}`);
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `s4:generated:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    const result = await orchestrator.runUntilStable({
      runId: 'run:s4-gate-b-fails',
      maxSteps: 40,
    });

    expect(['Failed', 'WaitingForUser']).toContain(String(result.status));
    const returnedActivations = store.facts.activations.filter(
      ({ cause }) => cause === 'collaboration_return',
    );
    expect(returnedActivations).toHaveLength(0);
    const gateCalls = execute.mock.calls.filter(([call]) => call.effect.kind === 'gate');
    expect(gateCalls.map(([call]) => String(call.effect.gateId))).toEqual([
      'gate:A',
      'gate:B',
    ]);
    expect(new Set(gateCalls.map(([call]) => call.effect.id)).size).toBe(2);
  });
});
