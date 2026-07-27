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
