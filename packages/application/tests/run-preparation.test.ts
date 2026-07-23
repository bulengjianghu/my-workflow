import { describe, expect, test } from 'vitest';

import { prepareRun } from '../src/index.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const baseline = '1'.repeat(40);

const revision = {
  schemaVersion: '1' as const,
  id: 'revision-1',
  contentHash: digest('a'),
  createdAt: '2026-07-23T04:05:06.007Z',
  nodes: [
    {
      id: 'test',
      type: 'agent' as const,
      executorId: 'executor:test',
      inputIds: ['input:requirements'],
      gateIds: ['gate:unit'],
      writeScope: ['packages/**/tests/**'],
      failurePolicyId: 'failure:default',
      commitPolicyId: 'commit:default',
      admissionPolicyId: 'admission:default',
      decisionPolicyIds: ['decision:default'],
    },
  ],
  linearOrder: ['test'],
  nextNodeById: { test: null },
  collaborationByRequester: {},
};

function fixture() {
  const sourceRevision = structuredClone(revision);
  const calls = {
    referenceValidation: 0,
    workspace: [] as unknown[],
    persisted: [] as unknown[],
  };
  const commandResults = new Map<string, unknown>();
  const claims = new Map<string, {
    requestHash: string;
    result?: unknown;
    resolve: (value: unknown) => void;
    promise: Promise<unknown>;
  }>();
  const dependencies = {
    revisionReader: {
      getById: async (id: string) =>
        id === sourceRevision.id ? structuredClone(sourceRevision) : undefined,
      getByHash: async (hash: string) =>
        hash === sourceRevision.contentHash ? structuredClone(sourceRevision) : undefined,
    },
    referenceValidator: {
      validate: async () => {
        calls.referenceValidation += 1;
        return { valid: true as const };
      },
    },
    workspace: {
      createRunWorkspace: async (request: unknown) => {
        calls.workspace.push(structuredClone(request));
        return {
          branch: 'my-workflow/run-1',
          worktreeRealpath: '/managed/run-1',
          baselineCommit: baseline,
        };
      },
    },
    runStore: {
      claimCommand: async (input: { commandId: string; requestHash: string }) => {
        const prior = claims.get(input.commandId);
        if (prior !== undefined) {
          if (prior.requestHash !== input.requestHash) {
            throw new Error('IDEMPOTENCY_CONFLICT');
          }
          return prior.result === undefined
            ? { disposition: 'wait' as const, result: prior.promise }
            : { disposition: 'replay' as const, result: structuredClone(prior.result) };
        }
        let resolve!: (value: unknown) => void;
        const promise = new Promise<unknown>((next) => {
          resolve = next;
        });
        claims.set(input.commandId, { requestHash: input.requestHash, resolve, promise });
        return {
          disposition: 'execute' as const,
          effectId: `effect:prepare:${input.commandId}`,
        };
      },
      getCommandResult: async (commandId: string) =>
        structuredClone(commandResults.get(commandId)),
      createRun: async (request: { commandId: string }) => {
        calls.persisted.push(structuredClone(request));
        commandResults.set(request.commandId, {
          runId: 'run-1',
          snapshot: Reflect.get(request, 'snapshot'),
          workspace: Reflect.get(request, 'workspace'),
        });
      },
      completeCommand: async (input: { commandId: string; result: unknown }) => {
        const claim = claims.get(input.commandId);
        if (claim === undefined) throw new Error('missing command claim');
        claim.result = structuredClone(input.result);
        claim.resolve(claim.result);
      },
      failCommand: async (input: { commandId: string }) => {
        claims.delete(input.commandId);
      },
    },
    idGenerator: () => 'run-1',
    clock: () => new Date('2026-07-23T05:06:07.008Z'),
  };
  return { calls, dependencies, sourceRevision };
}

function command() {
  return {
    idempotencyKey: 'prepare-request-1',
    revisionId: revision.id,
    revisionContentHash: revision.contentHash,
    project: {
      id: 'project-1',
      rootRealpath: '/project',
      baselineCommit: baseline,
    },
    executionConfigs: {
      'executor:test': {
        executorId: 'executor:test',
        modelConfigId: 'model:codex',
        writeScope: ['packages/**/tests/**'],
      },
    },
    inputs: { 'input:requirements': 'original requirement' },
    context: [
      {
        schemaVersion: '1' as const,
        id: 'artifact:requirements',
        contentHash: digest('b'),
        sizeBytes: 20,
      },
    ],
    securityPolicyId: 'security:default',
  };
}

describe('M1.1 run preparation', () => {
  test('validates revision ID/hash and external references before creating one run workspace', async () => {
    const { calls, dependencies } = fixture();
    const result = await prepareRun(dependencies, command());

    expect(calls.referenceValidation).toBe(1);
    expect(calls.workspace).toHaveLength(1);
    expect(calls.persisted).toHaveLength(1);
    expect(result.workspace).toMatchObject({
      branch: 'my-workflow/run-1',
      worktreeRealpath: '/managed/run-1',
      baselineCommit: baseline,
    });

    const mismatch = command();
    mismatch.revisionContentHash = digest('c');
    await expect(prepareRun(fixture().dependencies, mismatch)).rejects.toThrow(
      /revision.*hash|hash.*revision/i,
    );
  });

  test('deep-freezes a RunSnapshot and never observes later caller or revision changes', async () => {
    const { dependencies, sourceRevision } = fixture();
    const mutableCommand = command();
    const result = await prepareRun(dependencies, mutableCommand);

    mutableCommand.inputs['input:requirements'] = 'changed after preparation';
    mutableCommand.executionConfigs['executor:test'].writeScope.push('outside/**');
    sourceRevision.nodes[0]!.writeScope.push('mutated revision');

    expect(result.snapshot.inputs).toEqual({
      'input:requirements': 'original requirement',
    });
    expect(result.snapshot.executionConfigs['executor:test']?.writeScope).toEqual([
      'packages/**/tests/**',
    ]);
    expect(result.snapshot.definition.nodes[0]?.writeScope).toEqual([
      'packages/**/tests/**',
    ]);
    expect(Object.isFrozen(result.snapshot)).toBe(true);
    expect(Object.isFrozen(result.snapshot.definition.nodes[0]?.writeScope)).toBe(true);
  });

  test('replays an idempotent prepare command without allocating another run or workspace', async () => {
    const { calls, dependencies } = fixture();
    const first = await prepareRun(dependencies, command());
    const replayed = await prepareRun(dependencies, structuredClone(command()));

    expect(replayed).toEqual(first);
    expect(calls.workspace).toHaveLength(1);
    expect(calls.persisted).toHaveLength(1);
  });

  test('rejects the same idempotency key with different canonical command content', async () => {
    const { calls, dependencies } = fixture();
    await prepareRun(dependencies, command());
    const conflicting = command();
    conflicting.inputs['input:requirements'] = 'different request';

    await expect(prepareRun(dependencies, conflicting)).rejects.toThrow(
      /idempotency|conflict/i,
    );
    expect(calls.workspace).toHaveLength(1);
  });

  test('concurrent identical commands share one prepare effect and workspace', async () => {
    const { calls, dependencies } = fixture();
    const [first, second] = await Promise.all([
      prepareRun(dependencies, command()),
      prepareRun(dependencies, structuredClone(command())),
    ]);

    expect(second).toEqual(first);
    expect(calls.workspace).toHaveLength(1);
    expect(calls.persisted).toHaveLength(1);
  });

  test('rejects an invalid DefinitionRevision before creating a workspace', async () => {
    const { calls, dependencies, sourceRevision } = fixture();
    sourceRevision.nodes.length = 0;

    await expect(prepareRun(dependencies, command())).rejects.toThrow(
      /definition|revision|schema|node/i,
    );
    expect(calls.workspace).toHaveLength(0);
  });

  test('validates the assembled RunSnapshot schema before persistence or workspace effect', async () => {
    const { calls, dependencies } = fixture();
    const invalid = command();
    invalid.executionConfigs['executor:test'].writeScope = ['/absolute/path'];

    await expect(prepareRun(dependencies, invalid)).rejects.toThrow(
      /snapshot|schema|path|relative/i,
    );
    expect(calls.workspace).toHaveLength(0);
    expect(calls.persisted).toHaveLength(0);
  });

  test.each(['workspace', 'createRun'] as const)(
    'releases the prepare claim when %s fails so retry does not wait forever',
    async (failurePoint) => {
      const { calls, dependencies } = fixture();
      if (failurePoint === 'workspace') {
        const original = dependencies.workspace.createRunWorkspace;
        let failed = false;
        dependencies.workspace.createRunWorkspace = async (input) => {
          if (!failed) {
            failed = true;
            throw new Error('WORKSPACE_FAILED');
          }
          return await original(input);
        };
      } else {
        const original = dependencies.runStore.createRun;
        let failed = false;
        dependencies.runStore.createRun = async (input) => {
          if (!failed) {
            failed = true;
            throw new Error('CREATE_RUN_FAILED');
          }
          return await original(input);
        };
      }

      await expect(prepareRun(dependencies, command())).rejects.toThrow(/failed/i);
      const retried = await Promise.race([
        prepareRun(dependencies, command()),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('RETRY_WAITED_FOREVER')), 250);
        }),
      ]);
      expect(retried.runId).toBe('run-1');
      expect(calls.persisted).toHaveLength(1);
    },
  );

  test('reconciles createRun success when complete-claim crashes without creating another workspace', async () => {
    const { calls, dependencies } = fixture();
    const originalComplete = dependencies.runStore.completeCommand;
    let crashed = false;
    dependencies.runStore.completeCommand = async (input) => {
      if (!crashed) {
        crashed = true;
        throw new Error('COMPLETE_CLAIM_CRASH');
      }
      await originalComplete(input);
    };

    await expect(prepareRun(dependencies, command())).rejects.toThrow(
      /complete|claim|crash/i,
    );
    const replayed = await prepareRun(dependencies, command());
    expect(replayed.runId).toBe('run-1');
    expect(calls.workspace).toHaveLength(1);
    expect(calls.persisted).toHaveLength(1);
  });
});
