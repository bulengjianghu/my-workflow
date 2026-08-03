import { describe, expect, test, vi } from 'vitest';

import { createRunOrchestrator } from '../../packages/application/src/index.js';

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
      if (Array.isArray(input.additionalAudit)) {
        for (const entry of input.additionalAudit) {
          facts.audit.push(clone(entry as Record<string, unknown>));
        }
      }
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

// A single mainline node "build" gated by two required Gates. The bootstrap
// definition below is frozen at snapshot time and must stay bound to the
// activation's full startHead everywhere a worktree is materialized.
function mainlineFacts(): Facts {
  const definition = {
    id: 'revision:mainline',
    contentHash: digest('a'),
    linearOrder: ['build'],
    nextNodeById: { build: null },
    collaborationByRequester: {},
    nodes: [
      {
        id: 'build',
        gateIds: ['gate:A', 'gate:B'],
      },
    ],
    gates: {
      'gate:A': { id: 'gate:A', required: true },
      'gate:B': { id: 'gate:B', required: true },
    },
  };
  const bootstrapDefinitionId = 'bootstrap:mainline';
  return {
    runId: 'run:mainline',
    version: 1,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:mainline',
      definitionContentHash: digest('a'),
      definition: clone(definition),
      workspace: {
        repositoryUrl: 'https://example.invalid/mainline.git',
        defaultBranch: 'main',
      },
      bootstrapDefinitionId,
      bootstrapDefinitions: {
        [bootstrapDefinitionId]: {
          id: bootstrapDefinitionId,
          contentHash: digest('b'),
          steps: [],
        },
      },
    },
    revision: clone(definition),
    state: {
      status: 'Running',
      currentNodeId: 'build',
      activeActivationId: 'activation:build:1',
      activeCollaborationFrame: null,
      collaborationRounds: {},
      pendingEffect: null,
    },
    activations: [
      {
        id: 'activation:build:1',
        nodeId: 'build',
        role: 'mainline',
        cause: 'flow_start',
        status: 'active',
        startHead: commit('a'),
      },
    ],
    attempts: [
      {
        id: 'attempt:build:1',
        activationId: 'activation:build:1',
        number: 1,
        status: 'running',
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
      checkpointByFrame: {},
      roleReviewByFrame: {},
      admissionByFrame: {},
      collaborationDeliveryByFrame: {},
      runBootstrapByCommit: {},
      validationBootstrapByGateCommit: {},
      gateCompletionFacts: {},
    },
    audit: [{ sequence: 1, type: 'RunStarted' }],
    effects: [],
  };
}

const deliveryCommit = commit('d');

describe('S4 production mainline loop (RED: no bootstrap/validation effects yet)', () => {
  test('a successful run bootstraps the Run worktree once, then replays a fresh validation worktree per required Gate', async () => {
    const store = memoryStore(mainlineFacts());
    let nextId = 0;
    const calls: Array<Record<string, unknown>> = [];
    const execute = vi.fn(async (input: {
      run: Facts;
      effect: Record<string, unknown>;
      decision: Record<string, unknown>;
    }) => {
      const effect = input.effect;
      const kind = String(effect.kind);
      calls.push({
        kind,
        decision: input.decision.type,
        gateId: effect.gateId ?? null,
        commit: effect.commit ?? null,
        target: effect.target ?? null,
      });
      const activation = input.run.activations.find(({ id }) =>
        id === input.run.state.activeActivationId);
      switch (kind) {
        case 'workspace_bootstrap':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            target: effect.target,
            gateId: effect.gateId ?? undefined,
            commit: effect.commit,
            bootstrapId: `bootstrap-result:${String(effect.id)}`,
          };
        case 'prepare_validation_worktree':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            gateId: effect.gateId,
            commit: effect.commit,
            worktreeId: `validation:${String(effect.gateId)}:${String(effect.commit)}`,
          };
        case 'cleanup_validation_worktree':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            gateId: effect.gateId,
            commit: effect.commit,
            cleaned: true,
          };
        case 'start_process':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            activationId: activation?.id,
            outcome: {
              schemaVersion: '1',
              type: 'completed',
              output: { summary: 'build complete', data: {} },
            },
          };
        case 'delivery':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            activationId: activation?.id,
            commit: deliveryCommit,
            changed: true,
          };
        case 'gate':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            activationId: activation?.id,
            gateId: effect.gateId,
            commit: effect.commit,
            required: true,
            gateResult: { status: 'passed' },
          };
        case 'finalize':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            runResult: {
              schemaVersion: '1',
              id: 'result:mainline',
              runId: input.run.runId,
              status: 'Completed',
              finalHead: deliveryCommit,
            },
          };
        default:
          throw new Error(`unexpected effect ${kind}`);
      }
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `generated:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    await orchestrator.runUntilStable({ runId: 'run:mainline', maxSteps: 40 });

    // The production loop must materialize the Run worktree exactly once,
    // via a workspace_bootstrap targeting the Run worktree and bound to the
    // frozen activation startHead, before the model is ever started.
    expect(calls[0]).toMatchObject({
      kind: 'workspace_bootstrap',
      target: 'run_worktree',
      commit: commit('a'),
    });

    // Exactly one delivery, immediately after the single model start.
    const startIndex = calls.findIndex(({ kind }) => kind === 'start_process');
    const deliveryIndex = calls.findIndex(({ kind }) => kind === 'delivery');
    expect(startIndex).toBeGreaterThanOrEqual(0);
    expect(deliveryIndex).toBeGreaterThan(startIndex);
    expect(calls.filter(({ kind }) => kind === 'start_process')).toHaveLength(1);
    expect(calls.filter(({ kind }) => kind === 'delivery')).toHaveLength(1);

    // Each required Gate must replay through its own fresh validation
    // worktree, bootstrapped at the delivery commit, then cleaned up — and
    // Gate B's completion may never be skipped once Gate A has completed.
    // Every lookup is scoped to that Gate's own calls so a later Gate can
    // never borrow an earlier Gate's prepare/cleanup effect.
    for (const gateId of ['gate:A', 'gate:B']) {
      const gateCalls = calls.filter((entry) => entry.gateId === gateId);
      const prepareIndex = gateCalls.findIndex((entry) =>
        entry.kind === 'prepare_validation_worktree');
      const validationBootstrapIndex = gateCalls.findIndex((entry) =>
        entry.kind === 'workspace_bootstrap'
        && entry.target === 'validation_worktree'
        && entry.commit === deliveryCommit);
      const gateIndex = gateCalls.findIndex((entry) => entry.kind === 'gate');
      const cleanupIndex = gateCalls.findIndex((entry) =>
        entry.kind === 'cleanup_validation_worktree');
      expect(prepareIndex).toBeGreaterThan(-1);
      expect(validationBootstrapIndex).toBeGreaterThan(prepareIndex);
      expect(gateIndex).toBeGreaterThan(validationBootstrapIndex);
      expect(cleanupIndex).toBeGreaterThan(gateIndex);
    }
    const gateAIndex = calls.findIndex((entry) =>
      entry.kind === 'gate' && entry.gateId === 'gate:A');
    const gateBIndex = calls.findIndex((entry) =>
      entry.kind === 'gate' && entry.gateId === 'gate:B');
    expect(gateBIndex).toBeGreaterThan(gateAIndex);

    const finalizeIndex = calls.findIndex(({ kind }) => kind === 'finalize');
    expect(finalizeIndex).toBeGreaterThan(gateBIndex);

    // Each Gate's completion must be an independently addressable durable
    // fact — never a single collapsed completion for both Gates. This
    // exercises the reducer's actual GateCompleted audit target, not an
    // assumed shape.
    const gateCompletions = store.facts.audit.filter((entry) =>
      entry.type === 'GateCompleted');
    expect(gateCompletions).toHaveLength(2);
    const [firstCompletion, secondCompletion] = gateCompletions;
    expect(firstCompletion?.gateId).toBe('gate:A');
    expect(secondCompletion?.gateId).toBe('gate:B');
    expect(firstCompletion?.effectId).not.toBe(secondCompletion?.effectId);

    // The Run worktree and the validation worktree it later checks out must
    // never leave the delivery HEAD polluted by a later Gate replay. This is
    // asserted mechanically off the recorded workspace effect calls/facts,
    // never by inspecting a live worktree.
    const runBootstrapCall = calls.find((entry) =>
      entry.kind === 'workspace_bootstrap' && entry.target === 'run_worktree');
    expect(runBootstrapCall?.commit).toBe(commit('a'));
    expect(store.facts.records.runWorktreeHead).toBe(deliveryCommit);
    expect(store.facts.records.validationWorktreeHead).toBeUndefined();
  });
});

function runNotYetBootstrappedFacts(): Facts {
  const facts = mainlineFacts();
  facts.runId = 'run:bootstrap-failed';
  return facts;
}

function validationBootstrapFailedFacts(): Facts {
  const facts = mainlineFacts();
  facts.runId = 'run:validation-bootstrap-failed';
  facts.state = {
    ...facts.state,
    activeActivationId: 'activation:build:1',
  };
  facts.records = {
    ...facts.records,
    outcomeByActivation: {
      'activation:build:1': {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'build complete', data: {} },
      },
    },
    deliveryByActivation: {
      'activation:build:1': { commit: deliveryCommit },
    },
    runBootstrapByCommit: {
      [commit('a')]: { bootstrapId: 'bootstrap-result:run', commit: commit('a') },
    },
  };
  facts.attempts = [{
    id: 'attempt:build:1',
    activationId: 'activation:build:1',
    number: 1,
    status: 'completed',
  }];
  return facts;
}

describe('S4 production mainline loop failure isolation (RED)', () => {
  test('a failed or unknown Run bootstrap never starts the model, delivers, or gates', async () => {
    const store = memoryStore(runNotYetBootstrappedFacts());
    const execute = vi.fn(async (input: { effect: Record<string, unknown> }) => {
      const kind = String(input.effect.kind);
      if (kind !== 'workspace_bootstrap') {
        throw new Error(`unexpected effect ${kind} before the Run worktree is bootstrapped`);
      }
      return {
        schemaVersion: '1',
        effectId: input.effect.id,
        kind,
        target: input.effect.target,
        status: 'unknown',
        error: 'run worktree bootstrap failed',
      };
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => 'effect:run-bootstrap',
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    let terminalStatus: string | undefined;
    try {
      const result = await orchestrator.runUntilStable({
        runId: 'run:bootstrap-failed',
        maxSteps: 10,
      });
      terminalStatus = String(result.status);
    } catch {
      const current = await store.getRun('run:bootstrap-failed');
      terminalStatus = String(current?.state && (current.state as Record<string, unknown>).status);
    }

    expect(['Failed', 'Interrupted']).toContain(terminalStatus);
    const forbiddenKinds = execute.mock.calls.filter(([input]) =>
      ['start_process', 'delivery', 'gate'].includes(String(input.effect.kind)));
    expect(forbiddenKinds).toHaveLength(0);
  });

  test('a failed validation worktree bootstrap for Gate A still cleans up and never runs its Gate, Gate B, or finalize', async () => {
    const store = memoryStore(validationBootstrapFailedFacts());
    const calls: string[] = [];
    const execute = vi.fn(async (input: { effect: Record<string, unknown> }) => {
      const kind = String(input.effect.kind);
      calls.push(kind);
      if (kind === 'prepare_validation_worktree') {
        return {
          schemaVersion: '1',
          effectId: input.effect.id,
          kind,
          gateId: input.effect.gateId,
          commit: input.effect.commit,
          worktreeId: `validation:${String(input.effect.gateId)}`,
        };
      }
      if (kind === 'workspace_bootstrap' && input.effect.target === 'validation_worktree') {
        return {
          schemaVersion: '1',
          effectId: input.effect.id,
          kind,
          target: 'validation_worktree',
          gateId: input.effect.gateId,
          commit: input.effect.commit,
          status: 'unknown',
          error: 'validation worktree bootstrap failed',
        };
      }
      if (kind === 'cleanup_validation_worktree') {
        return {
          schemaVersion: '1',
          effectId: input.effect.id,
          kind,
          gateId: input.effect.gateId,
          commit: input.effect.commit,
          cleaned: true,
        };
      }
      if (kind === 'gate') {
        return {
          schemaVersion: '1',
          effectId: input.effect.id,
          kind,
          gateId: input.effect.gateId,
          commit: input.effect.commit,
          required: true,
          gateResult: { status: 'passed' },
        };
      }
      throw new Error(`unexpected effect ${kind} after validation bootstrap failure`);
    });
    let nextId = 0;
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `effect:validation-bootstrap:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    await orchestrator.runUntilStable({
      runId: 'run:validation-bootstrap-failed',
      maxSteps: 10,
    });

    // Target contract: the production loop must prepare and bootstrap a
    // fresh validation worktree for Gate A before ever running its Gate
    // effect. When that bootstrap fails, the worktree must still be cleaned
    // up, and the Gate itself, Gate B, and finalize must never execute.
    expect(calls).toContain('prepare_validation_worktree');
    expect(calls).toContain('workspace_bootstrap');
    expect(calls).toContain('cleanup_validation_worktree');
    expect(calls).not.toContain('gate');
    expect(calls).not.toContain('finalize');
    expect(String((store.facts.state as Record<string, unknown>).status))
      .not.toBe('Completed');
  });
});

const staleOldCommit = commit('1');
const staleFreshCommit = commit('2');

function staleGateCompletionFacts(): Facts {
  const facts = mainlineFacts();
  facts.runId = 'run:stale-validation-proof';
  facts.records = {
    ...facts.records,
    outcomeByActivation: {
      'activation:build:1': {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'second pass', data: {} },
      },
    },
    // The current delivery is already the fresh commit — no retry attempt
    // or new delivery effect is needed to exercise the staleness check.
    deliveryByActivation: {
      'activation:build:1': {
        commit: staleFreshCommit,
        changed: true,
        effectId: 'effect:delivery:fresh',
      },
    },
    runBootstrapByCommit: {
      [staleOldCommit]: { bootstrapId: 'bootstrap-result:old', commit: staleOldCommit },
    },
    validationBootstrapByGateCommit: {
      'gate:A': {
        [staleOldCommit]: { bootstrapId: 'validation-bootstrap-result:gate:A:old', commit: staleOldCommit },
      },
      'gate:B': {
        [staleOldCommit]: { bootstrapId: 'validation-bootstrap-result:gate:B:old', commit: staleOldCommit },
      },
    },
    gateCompletionFacts: {
      'gate:A': { commit: staleOldCommit, status: 'passed' },
      'gate:B': { commit: staleOldCommit, status: 'passed' },
    },
    requiredGatePassedActivationIds: ['activation:build:1'],
  };
  facts.attempts = [{
    id: 'attempt:build:1',
    activationId: 'activation:build:1',
    number: 1,
    status: 'completed',
  }];
  return facts;
}

describe('S4 validation worktree replay per delivery (RED)', () => {
  test('a Gate already passed against a superseded commit cannot satisfy a fresh delivery without replaying its validation worktree', async () => {
    const store = memoryStore(staleGateCompletionFacts());
    let nextId = 0;
    const calls: Array<Record<string, unknown>> = [];
    const execute = vi.fn(async (input: {
      run: Facts;
      effect: Record<string, unknown>;
    }) => {
      const effect = input.effect;
      const kind = String(effect.kind);
      calls.push({
        kind,
        gateId: effect.gateId ?? null,
        commit: effect.commit ?? null,
        target: effect.target ?? null,
      });
      switch (kind) {
        case 'workspace_bootstrap':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            target: effect.target,
            gateId: effect.gateId ?? undefined,
            commit: effect.commit,
            bootstrapId: `bootstrap-result:${String(effect.id)}`,
          };
        case 'prepare_validation_worktree':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            gateId: effect.gateId,
            commit: effect.commit,
            worktreeId: `validation:${String(effect.gateId)}:${String(effect.commit)}`,
          };
        case 'cleanup_validation_worktree':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            gateId: effect.gateId,
            commit: effect.commit,
            cleaned: true,
          };
        case 'gate':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            gateId: effect.gateId,
            commit: effect.commit,
            required: true,
            gateResult: { status: 'passed' },
          };
        case 'finalize':
          return {
            schemaVersion: '1',
            effectId: effect.id,
            kind,
            runResult: {
              schemaVersion: '1',
              id: 'result:stale-validation-proof',
              runId: input.run.runId,
              status: 'Completed',
              finalHead: staleFreshCommit,
            },
          };
        default:
          throw new Error(`unexpected effect ${kind}`);
      }
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: { execute },
      idGenerator: () => `generated:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    await orchestrator.runUntilStable({
      runId: 'run:stale-validation-proof',
      maxSteps: 40,
    });

    // No retry work is required to prove the point: no new attempt or
    // delivery effect should ever be scheduled here.
    expect(calls.filter((entry) => entry.kind === 'start_process')).toHaveLength(0);
    expect(calls.filter((entry) => entry.kind === 'delivery')).toHaveLength(0);

    // Both Gates must re-bootstrap and replay their validation worktree
    // against the fresh commit — the durable pass against the superseded
    // commit can never be reused as-is.
    const freshCalls = calls.filter((entry) => entry.commit === staleFreshCommit);
    expect(freshCalls.filter((entry) => entry.kind === 'workspace_bootstrap'
      && entry.target === 'validation_worktree')).toHaveLength(2);
    expect(freshCalls.filter((entry) => entry.kind === 'gate')).toHaveLength(2);
    expect(calls.some((entry) => entry.commit === staleOldCommit)).toBe(false);
  });
});
