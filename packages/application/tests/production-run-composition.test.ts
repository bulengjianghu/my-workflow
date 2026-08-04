import { describe, expect, test, vi } from 'vitest';

import { createProductionRunEffectExecutor } from '../src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const commit = (character: string): string => character.repeat(40);

function runFacts(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    runId: 'run:production-composition',
    version: 7,
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:production-composition',
      definitionContentHash: digest('a'),
      definition: {
        nodes: [{
          id: 'test',
          type: 'agent',
          executorId: 'executor:test',
          gateIds: ['gate:required'],
          writeScope: ['tracked.txt'],
        }],
      },
      gateDefinitions: {
        'gate:required': {
          schemaVersion: '1',
          id: 'gate:required',
          required: true,
          executable: '/usr/bin/true',
          args: [],
          acceptedExitCodes: [0],
          timeoutMs: 10_000,
          onFailure: 'fail',
        },
      },
      workspace: {
        branch: 'my-workflow/run-production-composition',
        worktreeRealpath: '/managed/run-production-composition',
        baselineCommit: commit('1'),
      },
    },
    state: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation:test:1',
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    activations: [{
      id: 'activation:test:1',
      nodeId: 'test',
      role: 'mainline',
      cause: 'flow_start',
      status: 'active',
    }],
    attempts: [{
      id: 'attempt:test:1',
      activationId: 'activation:test:1',
      number: 1,
      status: 'running',
    }],
    records: {
      outcomeByActivation: {},
      deliveryByActivation: {},
      requiredGatePassedActivationIds: [],
    },
    audit: [],
    effects: [],
    ...overrides,
  };
}

function factoryFixture() {
  const executeAgentAttempt = vi.fn();
  const createBoundary = vi.fn();
  const inspect = vi.fn();
  const executeGate = vi.fn();
  return {
    createBoundary,
    executeAgentAttempt,
    executeGate,
    executor: createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: { createBoundary, inspect },
      gateExecution: { execute: executeGate },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    }),
    inspect,
  };
}

describe('M3 production RunEffectExecutor composition', () => {
  test('uses executeAgentAttempt but never accepts executor-supplied RunResult or GateResult', async () => {
    const { executeAgentAttempt, executor } = factoryFixture();
    executeAgentAttempt.mockResolvedValue({
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'RED established', data: {} },
        commitProposal: {
          schemaVersion: '1',
          subject: 'Deliver tests',
          expectedPaths: ['tracked.txt'],
        },
      },
      // These fields are deliberately hostile model/executor output.
      runResult: {
        status: 'Completed',
        finalHead: commit('f'),
      },
      gateResult: {
        status: 'passed',
        commit: commit('f'),
      },
    });

    const result = await executor.execute({
      run: runFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-process',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    });

    expect(executeAgentAttempt).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      effectId: 'effect:start-process',
      kind: 'start_process',
      outcome: expect.objectContaining({ type: 'completed' }),
    });
    expect(result).not.toHaveProperty('runResult');
    expect(result).not.toHaveProperty('gateResult');
  });

  test('normalizes completed Agent output without a CommitProposal to a known failure when the workspace has changes', async () => {
    const { executeAgentAttempt, executor, inspect } = factoryFixture();
    executeAgentAttempt.mockResolvedValue({
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'tests added', data: {} },
      },
    });
    inspect.mockResolvedValue({
      head: commit('1'),
      staged: false,
      changes: [{ path: 'tracked.txt', status: 'modified' }],
    });

    const result = await executor.execute({
      run: runFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-process',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    });

    expect(result).toMatchObject({
      effectId: 'effect:start-process',
      kind: 'start_process',
      outcome: {
        schemaVersion: '1',
        type: 'failed',
        code: 'COMMIT_PROPOSAL_REQUIRED',
      },
    });
  });

  test('delegates write_artifact to the control port and keeps only verified facts', async () => {
    const executeAgentAttempt = vi.fn();
    const createBoundary = vi.fn();
    const inspect = vi.fn();
    const executeGate = vi.fn();
    const executeControlEffect = vi.fn(async () => ({
      schemaVersion: '1',
      effectId: 'effect:forged',
      kind: 'finalize',
      intentHash: digest('f'),
      activationId: 'activation:forged',
      frameId: 'frame:forged',
      hardCheck: 'passed',
      disposition: 'admit',
      evidence: ['artifact:control-review'],
      runResult: {
        runId: 'run:forged',
        status: 'Completed',
      },
      gateResult: {
        status: 'passed',
        commit: commit('f'),
      },
    }));
    const executor = createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: { createBoundary, inspect },
      gateExecution: { execute: executeGate },
      controlEffectExecution: { execute: executeControlEffect },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    const run = runFacts();
    const effect = {
      schemaVersion: '1',
      id: 'effect:collaboration-check',
      kind: 'write_artifact',
      intentHash: digest('b'),
      activationId: 'activation:test:1',
      frameId: 'frame:trusted',
    };
    const decision = {
      type: 'request_collaboration_check',
      frameId: 'frame:trusted',
    };

    const result = await executor.execute({ run, effect, decision });

    expect(executeControlEffect).toHaveBeenCalledOnce();
    expect(executeControlEffect).toHaveBeenCalledWith({
      run,
      effect,
      decision,
    });
    expect(result).toEqual({
      schemaVersion: '1',
      effectId: 'effect:collaboration-check',
      kind: 'write_artifact',
      intentHash: digest('b'),
      activationId: 'activation:test:1',
      frameId: 'frame:trusted',
      hardCheck: 'passed',
      disposition: 'admit',
      evidence: ['artifact:control-review'],
    });
    expect(result).not.toHaveProperty('runResult');
    expect(result).not.toHaveProperty('gateResult');
  });

  test('rejects GateResult identity or commit that differs from the durable intent', async () => {
    const { executeGate, executor } = factoryFixture();
    executeGate.mockResolvedValue({
      schemaVersion: '1',
      gateId: 'gate:required',
      effectId: 'effect:forged',
      definitionContentHash: digest('a'),
      commit: commit('f'),
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: '2026-07-24T10:00:00.000Z',
      finishedAt: '2026-07-24T10:00:01.000Z',
      evidence: [],
    });
    const delivered = runFacts({
      records: {
        outcomeByActivation: {
          'activation:test:1': {
            schemaVersion: '1',
            type: 'completed',
            output: { summary: 'done', data: {} },
          },
        },
        deliveryByActivation: {
          'activation:test:1': { commit: commit('2') },
        },
        requiredGatePassedActivationIds: [],
      },
    });

    await expect(executor.execute({
      run: delivered,
      effect: {
        schemaVersion: '1',
        id: 'effect:gate',
        kind: 'gate',
        activationId: 'activation:test:1',
        commit: commit('2'),
        gateId: 'gate:required',
      },
      decision: {
        type: 'request_gate',
        activationId: 'activation:test:1',
      },
    })).rejects.toThrow(/effect|identity|commit|gate/i);
  });

  test('rejects a gate request when the decision gateId drifts from the effect gateId, even for a node with multiple gates', async () => {
    const { executeGate, executor } = factoryFixture();
    executeGate.mockResolvedValue({
      schemaVersion: '1',
      gateId: 'gate:B',
      effectId: 'effect:gate',
      definitionContentHash: digest('a'),
      commit: commit('9'),
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: '2026-07-24T10:00:00.000Z',
      finishedAt: '2026-07-24T10:00:01.000Z',
      evidence: [],
    });
    const run = runFacts({
      snapshot: {
        schemaVersion: '1',
        id: 'snapshot:production-composition',
        definitionContentHash: digest('a'),
        definition: {
          nodes: [{
            id: 'test',
            type: 'agent',
            executorId: 'executor:test',
            gateIds: ['gate:A', 'gate:B'],
            writeScope: ['tracked.txt'],
          }],
        },
        gateDefinitions: {
          'gate:A': {
            schemaVersion: '1',
            id: 'gate:A',
            required: true,
            executable: '/usr/bin/gate-a',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'exit_code',
          },
          'gate:B': {
            schemaVersion: '1',
            id: 'gate:B',
            required: true,
            executable: '/usr/bin/gate-b',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'exit_code',
          },
        },
        workspace: {
          branch: 'my-workflow/run-production-composition',
          worktreeRealpath: '/managed/run-production-composition',
          baselineCommit: commit('1'),
        },
      },
      records: {
        outcomeByActivation: {},
        deliveryByActivation: {
          'activation:test:1': { commit: commit('9') },
        },
        requiredGatePassedActivationIds: [],
      },
    });

    await expect(executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:gate',
        kind: 'gate',
        activationId: 'activation:test:1',
        gateId: 'gate:B',
        commit: commit('9'),
        deliveryCommit: commit('9'),
      },
      decision: {
        type: 'request_gate',
        activationId: 'activation:test:1',
        gateId: 'gate:A',
        deliveryCommit: commit('9'),
      },
    })).rejects.toThrow(/gate|identity|decision/i);
  });

  test('selects the frozen gate definition by explicit gateId, never gateIds[0], and returns explicit GateCompletionFact identity', async () => {
    const { executeGate, executor } = factoryFixture();
    executeGate.mockResolvedValue({
      schemaVersion: '1',
      gateId: 'gate:B',
      effectId: 'effect:gate',
      definitionContentHash: digest('a'),
      commit: commit('9'),
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: '2026-07-24T10:00:00.000Z',
      finishedAt: '2026-07-24T10:00:01.000Z',
      evidence: [],
    });
    const run = runFacts({
      snapshot: {
        schemaVersion: '1',
        id: 'snapshot:production-composition',
        definitionContentHash: digest('a'),
        definition: {
          nodes: [{
            id: 'test',
            type: 'agent',
            executorId: 'executor:test',
            gateIds: ['gate:A', 'gate:B'],
            writeScope: ['tracked.txt'],
          }],
        },
        gateDefinitions: {
          'gate:A': {
            schemaVersion: '1',
            id: 'gate:A',
            required: true,
            executable: '/usr/bin/gate-a',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'exit_code',
          },
          'gate:B': {
            schemaVersion: '1',
            id: 'gate:B',
            required: true,
            executable: '/usr/bin/gate-b',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'exit_code',
          },
        },
        workspace: {
          branch: 'my-workflow/run-production-composition',
          worktreeRealpath: '/managed/run-production-composition',
          baselineCommit: commit('1'),
        },
      },
      records: {
        outcomeByActivation: {},
        deliveryByActivation: {
          'activation:test:1': { commit: commit('9') },
        },
        requiredGatePassedActivationIds: [],
      },
    });

    const result = await executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:gate',
        kind: 'gate',
        activationId: 'activation:test:1',
        gateId: 'gate:B',
        commit: commit('9'),
        deliveryCommit: commit('9'),
      },
      decision: {
        type: 'request_gate',
        activationId: 'activation:test:1',
        gateId: 'gate:B',
        deliveryCommit: commit('9'),
      },
    });

    expect(executeGate).toHaveBeenCalledWith(
      expect.objectContaining({ gate: expect.objectContaining({ id: 'gate:B' }) }),
    );
    expect(result).toMatchObject({
      activationId: 'activation:test:1',
      gateId: 'gate:B',
      deliveryCommit: commit('9'),
    });
  });

  test('routes a dual_baseline gate to the injected dual-baseline execution port with clean=Activation.startHead and wip=deliveryCommit', async () => {
    const executeAgentAttempt = vi.fn();
    const createBoundary = vi.fn();
    const inspect = vi.fn();
    const executeGate = vi.fn();
    const dualBaselineExecute = vi.fn().mockResolvedValue({
      passed: true,
      observations: [],
    });
    const executor = createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: { createBoundary, inspect },
      gateExecution: { execute: executeGate },
      dualBaselineGateExecution: { execute: dualBaselineExecute },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    const run = runFacts({
      snapshot: {
        schemaVersion: '1',
        id: 'snapshot:production-composition',
        definitionContentHash: digest('a'),
        definition: {
          nodes: [{
            id: 'test',
            type: 'agent',
            executorId: 'executor:test',
            gateIds: ['gate:B'],
            writeScope: ['tracked.txt'],
          }],
        },
        gateDefinitions: {
          'gate:B': {
            schemaVersion: '1',
            id: 'gate:B',
            required: true,
            executable: '/usr/bin/dual',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'dual_baseline',
          },
        },
        workspace: {
          branch: 'my-workflow/run-production-composition',
          worktreeRealpath: '/managed/run-production-composition',
          baselineCommit: commit('1'),
        },
      },
      activations: [{
        id: 'activation:test:1',
        nodeId: 'test',
        role: 'mainline',
        cause: 'flow_start',
        status: 'active',
        startHead: commit('1'),
      }],
      effects: [{
        intent: {
          kind: 'prepare_validation_worktree',
          activationId: 'activation:test:1',
          gateId: 'gate:B',
          deliveryCommit: commit('9'),
        },
        result: {
          worktreeRealpath: '/managed/validation-gate-B',
          commit: commit('9'),
          status: 'passed',
        },
      }],
      records: {
        outcomeByActivation: {},
        deliveryByActivation: {
          'activation:test:1': { commit: commit('9') },
        },
        requiredGatePassedActivationIds: [],
      },
    });

    await executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:gate',
        kind: 'gate',
        activationId: 'activation:test:1',
        gateId: 'gate:B',
        commit: commit('9'),
        deliveryCommit: commit('9'),
      },
      decision: {
        type: 'request_gate',
        activationId: 'activation:test:1',
        gateId: 'gate:B',
        deliveryCommit: commit('9'),
      },
    });

    expect(dualBaselineExecute).toHaveBeenCalledOnce();
    expect(executeGate).not.toHaveBeenCalled();
    const [[input]] = dualBaselineExecute.mock.calls;
    const baselines = input.baselines ?? input.command?.baselines;
    expect(input.validationWorktreeRealpath).toBe('/managed/validation-gate-B');
    expect(baselines).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'clean', commit: commit('1') }),
      expect.objectContaining({ name: 'wip', commit: commit('9') }),
    ]));
  });

  test('prepares and cleans the durable validation worktree through the injected port', async () => {
    const prepare = vi.fn().mockResolvedValue({
      worktreeRealpath: '/managed/validation-gate',
      commit: commit('9'),
    });
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const executor = createProductionRunEffectExecutor({
      executeAgentAttempt: vi.fn(),
      workspace: { createBoundary: vi.fn(), inspect: vi.fn() },
      validationWorkspace: { prepare, cleanup },
      gateExecution: { execute: vi.fn() },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    const run = runFacts();
    const prepared = await executor.execute({
      run,
      effect: {
        id: 'effect:prepare-validation', kind: 'prepare_validation_worktree',
        activationId: 'activation:test:1', gateId: 'gate:required',
        deliveryCommit: commit('9'),
      },
      decision: { type: 'prepare_validation' },
    });
    expect(prepared).toMatchObject({
      status: 'passed', worktreeRealpath: '/managed/validation-gate',
    });

    await executor.execute({
      run: runFacts({ effects: [{
        intent: { kind: 'prepare_validation_worktree', activationId: 'activation:test:1' },
        result: prepared,
      }] }),
      effect: {
        id: 'effect:cleanup-validation', kind: 'cleanup_validation_worktree',
        activationId: 'activation:test:1', gateId: 'gate:required',
        deliveryCommit: commit('9'),
      },
      decision: { type: 'cleanup_validation' },
    });
    expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({
      worktreeRealpath: '/managed/validation-gate', commit: commit('9'),
    }));
  });

  test('delegates workspace_bootstrap effects to the injected bootstrap execution port and refuses to proceed when bootstrap is not ready', async () => {
    const executeAgentAttempt = vi.fn();
    const createBoundary = vi.fn();
    const inspect = vi.fn();
    const executeGate = vi.fn();
    const bootstrapExecute = vi.fn().mockResolvedValue({
      status: 'failed',
      message: 'workspace bootstrap failed',
    });
    const executor = createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: { createBoundary, inspect },
      gateExecution: { execute: executeGate },
      bootstrapExecution: { execute: bootstrapExecute },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    const run = runFacts();

    const result = await executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:bootstrap',
        kind: 'workspace_bootstrap',
        activationId: 'activation:test:1',
        target: 'test',
        worktreeRealpath: '/managed/run-production-composition',
        commit: commit('1'),
        environmentRefs: ['env:base'],
      },
      decision: {
        type: 'bootstrap_workspace',
        activationId: 'activation:test:1',
      },
    });

    expect(bootstrapExecute).toHaveBeenCalledWith(expect.objectContaining({
      target: 'test',
      worktreeRealpath: '/managed/run-production-composition',
      commit: commit('1'),
      environmentRefs: ['env:base'],
    }));
    expect(result).toMatchObject({ status: 'failed' });
    expect(executeAgentAttempt).not.toHaveBeenCalled();
    expect(executeGate).not.toHaveBeenCalled();
  });

  test('binds validation bootstrap to the worktree prepared by the durable preceding effect', async () => {
    const bootstrapExecute = vi.fn().mockResolvedValue({ status: 'passed' });
    const executor = createProductionRunEffectExecutor({
      executeAgentAttempt: vi.fn(),
      workspace: { createBoundary: vi.fn(), inspect: vi.fn() },
      gateExecution: { execute: vi.fn() },
      bootstrapExecution: { execute: bootstrapExecute },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    await executor.execute({
      run: runFacts({ effects: [{
        intent: { kind: 'prepare_validation_worktree', activationId: 'activation:test:1' },
        result: { worktreeRealpath: '/managed/validation-gate', status: 'passed' },
      }] }),
      effect: {
        id: 'effect:bootstrap-validation', kind: 'workspace_bootstrap',
        activationId: 'activation:test:1', target: 'validation_worktree',
        commit: commit('9'),
      },
      decision: { type: 'bootstrap_validation' },
    });
    expect(bootstrapExecute).toHaveBeenCalledWith(expect.objectContaining({
      target: 'validation_worktree',
      worktreeRealpath: '/managed/validation-gate',
    }));
  });

  test('finalizes only when every required Gate holds a passed completion for the final delivery commit and records optional continue failures as non-blocking facts', async () => {
    const { executor, inspect } = factoryFixture();
    const deliveryCommit = commit('9');
    inspect.mockResolvedValue({
      head: deliveryCommit,
      staged: false,
      changes: [],
    });
    const run = runFacts({
      snapshot: {
        schemaVersion: '1',
        id: 'snapshot:production-composition',
        definitionContentHash: digest('a'),
        definition: {
          nodes: [{
            id: 'test',
            type: 'agent',
            executorId: 'executor:test',
            gateIds: ['gate:A', 'gate:B'],
            writeScope: ['tracked.txt'],
          }],
        },
        gateDefinitions: {
          'gate:A': {
            schemaVersion: '1',
            id: 'gate:A',
            required: true,
            executable: '/usr/bin/gate-a',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'fail',
            strategy: 'exit_code',
          },
          'gate:B': {
            schemaVersion: '1',
            id: 'gate:B',
            required: false,
            executable: '/usr/bin/gate-b',
            args: [],
            acceptedExitCodes: [0],
            timeoutMs: 10_000,
            onFailure: 'continue',
            strategy: 'exit_code',
          },
        },
        workspace: {
          branch: 'my-workflow/run-production-composition',
          worktreeRealpath: '/managed/run-production-composition',
          baselineCommit: commit('1'),
        },
      },
      state: {
        status: 'Finalizing',
        currentNodeId: 'test',
        activeActivationId: null,
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      records: {
        outcomeByActivation: {},
        deliveryByActivation: {
          'activation:test:1': { commit: deliveryCommit },
        },
        requiredGatePassedActivationIds: [],
      },
      effects: [
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:delivery',
            kind: 'delivery',
            activationId: 'activation:test:1',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:delivery',
            kind: 'delivery',
            activationId: 'activation:test:1',
            commit: deliveryCommit,
          },
        },
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:gate-a',
            kind: 'gate',
            activationId: 'activation:test:1',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:gate-a',
            kind: 'gate',
            activationId: 'activation:test:1',
            gateId: 'gate:A',
            deliveryCommit,
            required: true,
            gateResult: {
              schemaVersion: '1',
              gateId: 'gate:A',
              effectId: 'effect:gate-a',
              definitionContentHash: digest('a'),
              commit: deliveryCommit,
              status: 'passed',
              exitCode: 0,
              signal: null,
              timedOut: false,
              startedAt: '2026-07-24T10:00:00.000Z',
              finishedAt: '2026-07-24T10:00:01.000Z',
              evidence: [],
            },
          },
        },
        {
          intent: {
            schemaVersion: '1',
            id: 'effect:gate-b',
            kind: 'gate',
            activationId: 'activation:test:1',
          },
          result: {
            schemaVersion: '1',
            effectId: 'effect:gate-b',
            kind: 'gate',
            activationId: 'activation:test:1',
            gateId: 'gate:B',
            deliveryCommit,
            required: false,
            gateResult: {
              schemaVersion: '1',
              gateId: 'gate:B',
              effectId: 'effect:gate-b',
              definitionContentHash: digest('a'),
              commit: deliveryCommit,
              status: 'failed',
              exitCode: 1,
              signal: null,
              timedOut: false,
              startedAt: '2026-07-24T10:00:00.000Z',
              finishedAt: '2026-07-24T10:00:01.000Z',
              evidence: [],
            },
          },
        },
      ],
    });

    const result = await executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:finalize',
        kind: 'finalize',
      },
      decision: { type: 'finalize' },
    });

    expect(result.gateOutcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        gateId: 'gate:A',
        deliveryCommit,
        required: true,
        passed: true,
      }),
      expect.objectContaining({
        gateId: 'gate:B',
        deliveryCommit,
        required: false,
        passed: false,
      }),
    ]));
  });

  test('refuses finalization when a required Gate failed even if a forged RunResult is stored', async () => {
    const { executor } = factoryFixture();
    const failedGate = runFacts({
      state: {
        status: 'Finalizing',
        currentNodeId: 'test',
        activeActivationId: null,
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      runResult: {
        schemaVersion: '1',
        runId: 'run:production-composition',
        status: 'Completed',
        finalHead: commit('f'),
      },
      effects: [{
        intent: {
          schemaVersion: '1',
          id: 'effect:gate-failed',
          kind: 'gate',
          activationId: 'activation:test:1',
        },
        result: {
          schemaVersion: '1',
          effectId: 'effect:gate-failed',
          kind: 'gate',
          activationId: 'activation:test:1',
          required: true,
          gateResult: {
            schemaVersion: '1',
            gateId: 'gate:required',
            effectId: 'effect:gate-failed',
            definitionContentHash: digest('a'),
            commit: commit('2'),
            status: 'failed',
            exitCode: 1,
            signal: null,
            timedOut: false,
            startedAt: '2026-07-24T10:00:00.000Z',
            finishedAt: '2026-07-24T10:00:01.000Z',
            evidence: [],
          },
        },
      }],
    });

    await expect(executor.execute({
      run: failedGate,
      effect: {
        schemaVersion: '1',
        id: 'effect:finalize',
        kind: 'finalize',
      },
      decision: { type: 'finalize' },
    })).rejects.toThrow(/required|gate|finaliz/i);
  });
});

function commandRunFacts(overrides: Readonly<Record<string, unknown>> = {}) {
  return runFacts({
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:production-composition',
      definitionContentHash: digest('a'),
      definition: {
        nodes: [{
          id: 'test',
          type: 'command',
          command: {
            executable: '/usr/bin/lint',
            args: ['--fix=false'],
            cwd: '.',
            environmentRefs: ['env:proxy'],
            timeoutMs: 30_000,
          },
          gateIds: ['gate:required'],
          writeScope: ['tracked.txt'],
        }],
      },
      gateDefinitions: {
        'gate:required': {
          schemaVersion: '1',
          id: 'gate:required',
          required: true,
          executable: '/usr/bin/true',
          args: [],
          acceptedExitCodes: [0],
          timeoutMs: 10_000,
          onFailure: 'fail',
        },
      },
      workspace: {
        branch: 'my-workflow/run-production-composition',
        worktreeRealpath: '/managed/run-production-composition',
        baselineCommit: commit('1'),
      },
    },
    ...overrides,
  });
}

function commandFactoryFixture() {
  const executeAgentAttempt = vi.fn();
  const createBoundary = vi.fn();
  const inspect = vi.fn();
  const executeGate = vi.fn();
  const executeCommandAttempt = vi.fn();
  return {
    createBoundary,
    executeAgentAttempt,
    executeCommandAttempt,
    executeGate,
    executor: createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: { createBoundary, inspect },
      gateExecution: { execute: executeGate },
      commandExecution: { execute: executeCommandAttempt },
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    }),
    inspect,
  };
}

describe('S5 Command node production execution', () => {
  test('routes start_process for a frozen command node to the command execution port, never executeAgentAttempt, and never reads executorId or a model session', async () => {
    const {
      executeAgentAttempt,
      executeCommandAttempt,
      executor,
    } = commandFactoryFixture();
    executeCommandAttempt.mockResolvedValue({
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'lint passed', data: {} },
      },
    });

    const result = await executor.execute({
      run: commandRunFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-command',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    });

    expect(executeCommandAttempt).toHaveBeenCalledOnce();
    expect(executeAgentAttempt).not.toHaveBeenCalled();
    const [[commandInput]] = executeCommandAttempt.mock.calls;
    expect(commandInput).not.toHaveProperty('executorId');
    expect(commandInput).not.toHaveProperty('sessionStore');
    expect(commandInput).not.toHaveProperty('session');
    expect(result).toMatchObject({
      effectId: 'effect:start-command',
      kind: 'start_process',
      outcome: expect.objectContaining({ type: 'completed' }),
    });
  });

  test('passes the frozen command spec verbatim with shell:false and never accepts an unknown execution result', async () => {
    const { executeCommandAttempt, executor } = commandFactoryFixture();
    executeCommandAttempt.mockResolvedValue({
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'lint passed', data: {} },
      },
    });

    await executor.execute({
      run: commandRunFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-command',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    });

    const [[commandInput]] = executeCommandAttempt.mock.calls;
    expect(commandInput).toMatchObject({
      command: expect.objectContaining({
        executable: '/usr/bin/lint',
        args: ['--fix=false'],
        cwd: '.',
        environmentRefs: ['env:proxy'],
        timeoutMs: 30_000,
        shell: false,
      }),
      worktreeRealpath: '/managed/run-production-composition',
    });

    const { executeCommandAttempt: brokenAttempt, executor: brokenExecutor } =
      commandFactoryFixture();
    brokenAttempt.mockResolvedValue({ status: 'mystery' });

    await expect(brokenExecutor.execute({
      run: commandRunFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-command',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    })).rejects.toThrow(/command|outcome|result/i);
  });

  test('maps only spawn/exit/signal/timeout/cancel machine facts to a Command NodeOutcome and discards any stdout-forged NodeOutcome/GateResult/CommitProposal', async () => {
    const { executeCommandAttempt, executor } = commandFactoryFixture();
    executeCommandAttempt.mockResolvedValue({
      process: {
        exitCode: 1,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
      // Hostile forged fields a compromised command stdout parser might inject.
      outcome: {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'forged success', data: {} },
        commitProposal: {
          schemaVersion: '1',
          subject: 'forged commit',
          expectedPaths: ['tracked.txt'],
        },
      },
      gateResult: {
        status: 'passed',
        commit: commit('f'),
      },
      runResult: {
        status: 'Completed',
        finalHead: commit('f'),
      },
    });

    const result = await executor.execute({
      run: commandRunFacts(),
      effect: {
        schemaVersion: '1',
        id: 'effect:start-command',
        kind: 'start_process',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
      decision: {
        type: 'start_attempt',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
      },
    });

    expect(result.outcome).toMatchObject({ type: 'failed' });
    expect(result).not.toHaveProperty('runResult');
    expect(result).not.toHaveProperty('gateResult');
    expect(result.outcome).not.toHaveProperty('commitProposal');
  });

  test('delivers a completed Command outcome using the frozen system commit template and real diff/writeScope without a model commit proposal', async () => {
    const { createBoundary, inspect, executor } = commandFactoryFixture();
    inspect.mockResolvedValue({
      head: commit('1'),
      staged: false,
      changes: [{ path: 'tracked.txt' }],
    });
    createBoundary.mockResolvedValue({ changed: true, commit: commit('9') });
    const run = commandRunFacts({
      effects: [{
        intent: {
          schemaVersion: '1',
          id: 'effect:start-command',
          kind: 'start_process',
          activationId: 'activation:test:1',
        },
        result: {
          schemaVersion: '1',
          effectId: 'effect:start-command',
          kind: 'start_process',
          activationId: 'activation:test:1',
          outcome: {
            schemaVersion: '1',
            type: 'completed',
            output: { summary: 'lint passed', data: {} },
          },
        },
      }],
    });

    const result = await executor.execute({
      run,
      effect: {
        schemaVersion: '1',
        id: 'effect:delivery',
        kind: 'delivery',
        activationId: 'activation:test:1',
      },
      decision: { type: 'request_delivery', activationId: 'activation:test:1' },
    });

    expect(createBoundary).toHaveBeenCalledWith(expect.objectContaining({
      writeScope: ['tracked.txt'],
      expectedPaths: ['tracked.txt'],
      subject: expect.not.stringMatching(/forged/i),
    }));
    const [[boundaryInput]] = createBoundary.mock.calls;
    expect(boundaryInput).not.toHaveProperty('commitProposal');
    expect(result).toMatchObject({ commit: commit('9') });
  });
});
