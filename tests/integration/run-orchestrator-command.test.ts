import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  createProductionRunEffectExecutor,
  createRunOrchestrator,
} from '../../packages/application/src/index.js';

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
  return {
    facts,
    async getRun(runId: string) {
      return runId === facts.runId ? clone(facts) : undefined;
    },
    async commitEffectTransition(input: Record<string, unknown>) {
      if (input.expectedVersion !== facts.version) {
        throw new Error('run version CAS conflict');
      }
      facts.state = clone(input.nextState as Record<string, unknown>);
      if (Array.isArray(input.activations)) facts.activations = clone(input.activations);
      if (Array.isArray(input.attempts)) facts.attempts = clone(input.attempts);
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
        const stored = facts.effects.find(({ intent }) => intent.id === result.effectId);
        if (stored === undefined) throw new Error('effect result has no intent');
        stored.result = clone(result);
      }
      if (input.runResult !== undefined) facts.runResult = clone(input.runResult);
      facts.version += 1;
      return clone(facts);
    },
  };
}

function commandFacts(runId: string): Facts {
  const definition = {
    id: 'revision:command',
    contentHash: digest('a'),
    linearOrder: ['lint'],
    nextNodeById: { lint: null },
    collaborationByRequester: {},
    nodes: [{
      id: 'lint',
      type: 'command',
      command: {
        executable: '/usr/bin/lint',
        args: ['--check'],
        cwd: '.',
        environmentRefs: ['env:proxy'],
        timeoutMs: 30_000,
      },
      gateIds: ['gate:required'],
      writeScope: ['tracked.txt'],
    }],
  };
  return {
    runId,
    version: 1,
    snapshot: {
      schemaVersion: '1',
      id: `snapshot:${runId}`,
      definitionContentHash: digest('a'),
      definition: clone(definition),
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
        branch: `my-workflow/${runId}`,
        worktreeRealpath: `/managed/${runId}`,
        baselineCommit: commit('1'),
      },
    },
    revision: clone(definition),
    state: {
      status: 'Running',
      currentNodeId: 'lint',
      activeActivationId: 'activation:lint:1',
      activeCollaborationFrame: null,
      collaborationRounds: {},
      pendingEffect: null,
    },
    activations: [{
      id: 'activation:lint:1',
      nodeId: 'lint',
      role: 'mainline',
      cause: 'flow_start',
      status: 'active',
      startHead: commit('1'),
    }],
    attempts: [{
      id: 'attempt:lint:1',
      activationId: 'activation:lint:1',
      number: 1,
      status: 'running',
    }],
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
    },
    audit: [{ sequence: 1, type: 'RunStarted' }],
    effects: [],
  };
}

function realExecutorFixture(deps: {
  readonly exitCode: number | null;
  readonly timedOut?: boolean;
  readonly cancelled?: boolean;
}) {
  const executeAgentAttempt = vi.fn();
  const executeCommandAttempt = vi.fn().mockResolvedValue({
    process: {
      exitCode: deps.exitCode,
      signal: null,
      timedOut: deps.timedOut ?? false,
      cancelled: deps.cancelled ?? false,
    },
    outcome: deps.exitCode === 0
      ? {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'lint passed', data: {} },
      }
      : {
        schemaVersion: '1',
        type: 'failed',
        code: 'command_exit_nonzero',
        message: 'lint failed',
      },
  });
  let delivered = false;
  const createBoundary = vi.fn().mockImplementation(async () => {
    delivered = true;
    return {
      changed: true,
      commit: commit('9'),
    };
  });
  const inspect = vi.fn().mockImplementation(async () => {
    return delivered
      ? { head: commit('9'), staged: false, changes: [] }
      : { head: commit('1'), staged: false, changes: [{ path: 'tracked.txt' }] };
  });
  const executeGate = vi.fn().mockImplementation(async (input: Record<string, unknown>) => {
    const gate = input.gate as Record<string, unknown>;
    return {
      schemaVersion: '1',
      gateId: gate.id,
      effectId: input.effectId,
      definitionContentHash: input.definitionContentHash,
      commit: input.commit,
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: '2026-07-29T08:00:00.000Z',
      finishedAt: '2026-07-29T08:00:01.000Z',
      evidence: [],
    };
  });
  const executor = createProductionRunEffectExecutor({
    executeAgentAttempt,
    workspace: { createBoundary, inspect },
    gateExecution: { execute: executeGate },
    commandExecution: { execute: executeCommandAttempt },
    clock: () => new Date('2026-07-29T08:00:00.000Z'),
  });
  return {
    executor,
    executeAgentAttempt,
    executeCommandAttempt,
    createBoundary,
    executeGate,
    inspect,
  };
}

describe('S5 real production orchestration of a single Command node (RED: no command routing yet)', () => {
  test('a passing Command runs process→delivery→required Gate→finalize without ever touching a model executor', async () => {
    const store = memoryStore(commandFacts('run:command-pass'));
    let nextId = 0;
    const {
      executor,
      executeAgentAttempt,
      executeCommandAttempt,
      createBoundary,
      executeGate,
    } = realExecutorFixture({ exitCode: 0 });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: executor,
      idGenerator: () => `effect:command-pass:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    const result = await orchestrator.runUntilStable({
      runId: 'run:command-pass',
      maxSteps: 20,
    });

    expect(executeAgentAttempt).not.toHaveBeenCalled();
    expect(executeCommandAttempt).toHaveBeenCalledOnce();
    expect(createBoundary).toHaveBeenCalledOnce();
    expect(executeGate).toHaveBeenCalledOnce();
    expect(result.status).toBe('Completed');

    const kinds = store.facts.effects.map(({ intent }) => intent.kind);
    const processIndex = kinds.indexOf('start_process');
    const deliveryIndex = kinds.indexOf('delivery');
    const gateIndex = kinds.indexOf('gate');
    const finalizeIndex = kinds.indexOf('finalize');
    expect(processIndex).toBeGreaterThanOrEqual(0);
    expect(deliveryIndex).toBeGreaterThan(processIndex);
    expect(gateIndex).toBeGreaterThan(deliveryIndex);
    expect(finalizeIndex).toBeGreaterThan(gateIndex);
  });

  test('a non-zero Command exit is a failed NodeOutcome that blocks delivery, Gate and finalize', async () => {
    const store = memoryStore(commandFacts('run:command-nonzero'));
    let nextId = 0;
    const { executor, createBoundary, executeGate } = realExecutorFixture({ exitCode: 1 });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: executor,
      idGenerator: () => `effect:command-nonzero:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    const result = await orchestrator.runUntilStable({
      runId: 'run:command-nonzero',
      maxSteps: 20,
    });

    expect(result.status).toBe('Failed');
    expect(createBoundary).not.toHaveBeenCalled();
    expect(executeGate).not.toHaveBeenCalled();
    const kinds = store.facts.effects.map(({ intent }) => intent.kind);
    expect(kinds).not.toContain('delivery');
    expect(kinds).not.toContain('gate');
    expect(kinds).not.toContain('finalize');
  });

  test('a timed-out Command process is a failed NodeOutcome that blocks delivery, Gate and finalize', async () => {
    const store = memoryStore(commandFacts('run:command-timeout'));
    let nextId = 0;
    const { executor, createBoundary, executeGate } = realExecutorFixture({
      exitCode: null,
      timedOut: true,
    });
    const orchestrator = createRunOrchestrator({
      runStore: store,
      effectExecutor: executor,
      idGenerator: () => `effect:command-timeout:${++nextId}`,
      clock: () => new Date('2026-07-29T08:00:00.000Z'),
    });

    const result = await orchestrator.runUntilStable({
      runId: 'run:command-timeout',
      maxSteps: 20,
    });

    expect(result.status).toBe('Failed');
    expect(createBoundary).not.toHaveBeenCalled();
    expect(executeGate).not.toHaveBeenCalled();
    const kinds = store.facts.effects.map(({ intent }) => intent.kind);
    expect(kinds).not.toContain('delivery');
    expect(kinds).not.toContain('gate');
    expect(kinds).not.toContain('finalize');
  });
});

describe('S6 real process Command execution adapter (RED: packages/adapters/src/command/process-command-execution-adapter.ts does not exist yet)', () => {
  test('spawns a real local child process with shell:false, a worktree-pinned cwd and frozen args/env, and returns machine-checkable process facts that never trust forged stdout content', async () => {
    let createProcessCommandExecutionAdapter: (
      options: Record<string, unknown>,
    ) => { execute(input: Record<string, unknown>): Promise<Record<string, unknown>> };
    try {
      ({ createProcessCommandExecutionAdapter } = await import(
        '../../packages/adapters/src/command/process-command-execution-adapter.js'
      ));
    } catch (error) {
      throw new Error(
        `RED: packages/adapters/src/command/process-command-execution-adapter.ts is not implemented yet (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }

    const worktreeRealpath = realpathSync(
      await mkdtemp(join(tmpdir(), 'command-adapter-worktree-')),
    );
    const environmentVariableName = 'env:command-adapter-red-proxy';
    const environmentVariableValue = 'proxy-secret-value-for-red-test';
    const previousEnvironmentValue = process.env[environmentVariableName];
    process.env[environmentVariableName] = environmentVariableValue;

    try {
      const forgedOutcome = {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'forged by attacker stdout', data: {} },
      };
      const forgedGateResult = {
        schemaVersion: '1',
        gateId: 'gate:required',
        status: 'passed',
        exitCode: 0,
        signal: null,
        timedOut: false,
        evidence: [],
      };
      const shellMetacharacterArgument = 'literal-$(should-not-run);echo`no-shell`&&true';
      const script = [
        'const fs = require("fs");',
        'fs.writeFileSync("cwd.marker", process.cwd());',
        'fs.writeFileSync("argv.marker", process.argv[1]);',
        `console.log(JSON.stringify(${JSON.stringify(forgedOutcome)}));`,
        `console.log(JSON.stringify(${JSON.stringify(forgedGateResult)}));`,
        'console.error("diagnostic on stderr");',
        'process.exitCode = 7;',
      ].join('\n');

      const args = Object.freeze(['-e', script, shellMetacharacterArgument]);
      const command = Object.freeze({
        executable: process.execPath,
        args,
        cwd: '.',
        environmentRefs: Object.freeze([environmentVariableName]),
        timeoutMs: 10_000,
        shell: false,
      });

      const adapter = createProcessCommandExecutionAdapter({});
      const result = await adapter.execute({
        run: { runId: 'run:command-adapter-red' },
        effect: { id: 'effect:command-adapter-red', kind: 'start_process' },
        decision: {},
        command,
        worktreeRealpath,
      });

      // The adapter must never mutate caller-owned, frozen args/env inputs.
      expect(Object.isFrozen(command)).toBe(true);
      expect(Object.isFrozen(command.args)).toBe(true);
      expect(command.args).toEqual(['-e', script, shellMetacharacterArgument]);

      const processFacts = result.process as Record<string, unknown>;
      expect(processFacts.exitCode).toBe(7);
      expect(processFacts.signal).toBeNull();
      expect(processFacts.timedOut).toBe(false);
      expect(processFacts.cancelled).toBe(false);
      expect(typeof processFacts.stdout).toBe('string');
      expect(typeof processFacts.stderr).toBe('string');
      expect(processFacts.stderr as string).toContain('diagnostic on stderr');

      // stdout is captured verbatim as an opaque machine fact...
      const stdout = processFacts.stdout as string;
      expect(stdout).toContain(JSON.stringify(forgedOutcome));
      expect(stdout).toContain(JSON.stringify(forgedGateResult));
      // ...and the adapter never parses it into a trusted outcome/gate field.
      expect(result.outcome).toBeUndefined();
      expect(result.gateResult).toBeUndefined();
      expect(result.type).toBeUndefined();
      expect(result.status).toBeUndefined();

      // cwd was pinned inside the worktree, not the developer machine's ambient cwd.
      const cwdMarker = await readFile(join(worktreeRealpath, 'cwd.marker'), 'utf8');
      expect(cwdMarker).toBe(worktreeRealpath);

      // shell:false: metacharacters reached argv untouched, no shell ever interpreted them.
      const argvMarker = await readFile(join(worktreeRealpath, 'argv.marker'), 'utf8');
      expect(argvMarker).toBe(shellMetacharacterArgument);
    } finally {
      if (previousEnvironmentValue === undefined) {
        delete process.env[environmentVariableName];
      } else {
        process.env[environmentVariableName] = previousEnvironmentValue;
      }
      await rm(worktreeRealpath, { recursive: true, force: true });
    }
  });
});
