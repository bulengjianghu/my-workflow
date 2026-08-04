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

function fullCapabilities() {
  return {
    executable: true,
    cliVersion: '1.2.3',
    authenticated: true as const,
    structuredOutput: true,
    sessionStart: true,
    sessionResume: true,
    readOnlyStart: true,
    readOnlyResume: true,
    workspaceWriterStart: true,
    workspaceWriterResume: true,
    resumePreservesToolProfile: true,
    processGroupCancellation: true,
  };
}

function codexModelConfig() {
  return {
    id: 'model:codex',
    adapterKind: 'codex' as const,
    executable: 'codex',
    model: 'gpt-5.4',
    timeoutMs: 1_800_000,
    environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY'],
    toolProfile: 'workspace_writer' as const,
    apiKey: 'sk-should-never-reach-a-snapshot-or-hash',
    adapterOptions: {
      kind: 'codex' as const,
      approvalPolicy: 'never' as const,
      sandboxMode: 'workspace_write' as const,
      ignoreUserConfig: true as const,
      ignoreRepositoryRules: true as const,
    },
  };
}

function executionFixture() {
  const base = fixture();
  const probeCalls: unknown[] = [];
  const catalogCalls: string[] = [];
  const modelConfigs = new Map<string, ReturnType<typeof codexModelConfig>>([
    ['model:codex', codexModelConfig()],
  ]);
  const executionCatalog = {
    getModelConfig: async (modelConfigId: string) => {
      catalogCalls.push(modelConfigId);
      const found = modelConfigs.get(modelConfigId);
      return found === undefined ? undefined : structuredClone(found);
    },
  };
  const adapterRegistry = {
    get: (adapterKind: string) =>
      adapterKind === 'codex'
        ? {
            kind: 'codex' as const,
            probe: async (config: unknown) => {
              probeCalls.push(structuredClone(config));
              return fullCapabilities();
            },
          }
        : undefined,
  };
  return {
    ...base,
    probeCalls,
    catalogCalls,
    modelConfigs,
    dependencies: {
      ...base.dependencies,
      executionCatalog,
      adapterRegistry,
    },
  };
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

  test('freezes the selected workspace bootstrap definition into the RunSnapshot', async () => {
    const { dependencies } = fixture();
    const bootstrapDefinitionId = 'bootstrap:auto-test';
    const bootstrapDefinition = {
      schemaVersion: '1' as const,
      id: bootstrapDefinitionId,
      executable: 'npm',
      args: ['ci', '--prefix', 'packages/auto_test'],
      cwd: '.' as const,
      timeoutMs: 600_000,
      environmentRefs: ['HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'],
      configHash: digest('d'),
    };
    const prepareCommand = {
      ...command(),
      bootstrapDefinitions: {
        [bootstrapDefinitionId]: bootstrapDefinition,
      },
      bootstrapDefinitionId,
    };

    const result = await prepareRun(dependencies, prepareCommand);

    expect(result.snapshot.bootstrapDefinitionId).toBe(bootstrapDefinitionId);
    expect(result.snapshot.bootstrapDefinitions).toEqual({
      [bootstrapDefinitionId]: bootstrapDefinition,
    });
    expect(Object.isFrozen(result.snapshot.bootstrapDefinitions)).toBe(true);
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

describe('S1 execution config catalog and Prepare admission', () => {
  test('resolves the execution config through the catalog and invokes the matching adapter probe before creating a worktree', async () => {
    const { calls, dependencies, probeCalls } = executionFixture();
    const result = await prepareRun(dependencies, command());

    expect(probeCalls).toHaveLength(1);
    expect(probeCalls[0]).toMatchObject({ executable: 'codex', model: 'gpt-5.4' });
    expect(calls.workspace).toHaveLength(1);
    const effectiveConfig = (result.snapshot.executionConfigs as Record<string, Record<string, unknown>>)[
      'executor:test'
    ];
    expect(effectiveConfig).toMatchObject({
      adapterKind: 'codex',
      executable: 'codex',
      model: 'gpt-5.4',
      toolProfile: 'workspace_writer',
      detectedCliVersion: '1.2.3',
    });
  });

  test.each([
    ['CLI_NOT_FOUND', { executable: false }],
    ['VERSION_UNSUPPORTED', { cliVersion: '0.0.1' }],
    ['AUTH_REQUIRED', { authenticated: false }],
    ['STRUCTURED_OUTPUT_UNAVAILABLE', { structuredOutput: false }],
    ['RESUME_UNAVAILABLE', { sessionResume: false }],
    ['RESUME_UNAVAILABLE', { workspaceWriterResume: false }],
    ['TOOL_PROFILE_UNAVAILABLE', { workspaceWriterStart: false }],
    ['TOOL_PROFILE_UNAVAILABLE', { resumePreservesToolProfile: false }],
  ] as const)(
    'rejects Prepare with %s before creating a worktree when probe reports an incomplete capability',
    async (code, capabilityOverride) => {
      const { calls, dependencies } = executionFixture();
      dependencies.adapterRegistry.get = (adapterKind: string) =>
        adapterKind === 'codex'
          ? {
              kind: 'codex' as const,
              probe: async () => ({ ...fullCapabilities(), ...capabilityOverride }),
            }
          : undefined;

      await expect(prepareRun(dependencies, command())).rejects.toThrow(
        new RegExp(code, 'i'),
      );
      expect(calls.workspace).toHaveLength(0);
      expect(calls.persisted).toHaveLength(0);
    },
  );

  test('rejects Prepare before creating a worktree when the executor references an unknown model config', async () => {
    const { calls, dependencies, catalogCalls } = executionFixture();
    const unknownModel = command();
    unknownModel.executionConfigs['executor:test'].modelConfigId = 'model:does-not-exist';

    await expect(prepareRun(dependencies, unknownModel)).rejects.toThrow(
      /unknown|not found|model/i,
    );
    expect(calls.workspace).toHaveLength(0);
    expect(catalogCalls).toContain('model:does-not-exist');
  });

  test('rejects Prepare before creating a worktree when the executor references an unknown adapter kind', async () => {
    const { calls, dependencies, modelConfigs } = executionFixture();
    modelConfigs.set('model:codex', {
      ...codexModelConfig(),
      adapterKind: 'unknown_adapter' as never,
    });

    await expect(prepareRun(dependencies, command())).rejects.toThrow(
      /unknown|adapter|kind/i,
    );
    expect(calls.workspace).toHaveLength(0);
  });

  test('rejects Prepare before creating a worktree when the model config declares an unknown tool profile', async () => {
    const { calls, dependencies, modelConfigs } = executionFixture();
    modelConfigs.set('model:codex', {
      ...codexModelConfig(),
      toolProfile: 'unknown_profile' as never,
    });

    await expect(prepareRun(dependencies, command())).rejects.toThrow(
      /unknown|tool.?profile/i,
    );
    expect(calls.workspace).toHaveLength(0);
  });

  test('rejects Prepare when the node write scope is not a subset of the resolved execution config write scope', async () => {
    const { calls, dependencies } = executionFixture();
    const widened = command();
    widened.executionConfigs['executor:test'].writeScope = [
      'packages/**/tests/**',
      'outside-node-write-scope/**',
    ];

    await expect(prepareRun(dependencies, widened)).rejects.toThrow(
      /write.?scope|mismatch/i,
    );
    expect(calls.workspace).toHaveLength(0);
  });

  test('freezes a complete EffectiveExecutionConfig with capabilities and a canonical configHash in the RunSnapshot', async () => {
    const { dependencies } = executionFixture();
    const result = await prepareRun(dependencies, command());

    const effectiveConfig = (result.snapshot.executionConfigs as Record<string, Record<string, unknown>>)[
      'executor:test'
    ];
    expect(effectiveConfig).toMatchObject({
      executorId: 'executor:test',
      modelConfigId: 'model:codex',
      adapterKind: 'codex',
      executable: 'codex',
      model: 'gpt-5.4',
      timeoutMs: 1_800_000,
      environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY'],
      toolProfile: 'workspace_writer',
      capabilities: fullCapabilities(),
    });
    expect(typeof effectiveConfig?.configHash).toBe('string');
    expect(effectiveConfig?.configHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(Object.isFrozen(effectiveConfig)).toBe(true);
    expect(Object.isFrozen(effectiveConfig?.capabilities)).toBe(true);
  });

  test('is unaffected by mutating the external execution catalog or model config after Prepare returns, even though the catalog and probe were genuinely consulted', async () => {
    const { dependencies, modelConfigs, catalogCalls, probeCalls } = executionFixture();
    const result = await prepareRun(dependencies, command());
    const before = structuredClone(
      (result.snapshot.executionConfigs as Record<string, Record<string, unknown>>)['executor:test'],
    );

    // The effective config must come from a real, observed catalog/probe resolution,
    // not from an implementation that ignores these dependencies and only echoes the command.
    expect(catalogCalls).toEqual(['model:codex']);
    expect(probeCalls).toHaveLength(1);
    expect(before).toMatchObject({
      adapterKind: 'codex',
      executable: 'codex',
      model: 'gpt-5.4',
      capabilities: fullCapabilities(),
    });

    modelConfigs.set('model:codex', {
      ...codexModelConfig(),
      executable: 'mutated-after-prepare',
      model: 'mutated-model',
      timeoutMs: 1,
    });

    expect(
      (result.snapshot.executionConfigs as Record<string, Record<string, unknown>>)['executor:test'],
    ).toEqual(before);
    expect(catalogCalls).toEqual(['model:codex']);
    expect(probeCalls).toHaveLength(1);
  });

  test('never carries credential values into the RunSnapshot, its serialized form, or the config hash input, while still resolving through the real catalog and probe', async () => {
    const { dependencies, catalogCalls, probeCalls } = executionFixture();
    const result = await prepareRun(dependencies, command());

    expect(catalogCalls).toEqual(['model:codex']);
    expect(probeCalls).toHaveLength(1);
    const effectiveConfig = (result.snapshot.executionConfigs as Record<string, Record<string, unknown>>)[
      'executor:test'
    ];
    expect(effectiveConfig).toMatchObject({ adapterKind: 'codex', executable: 'codex' });
    expect(effectiveConfig).not.toHaveProperty('apiKey');
    const serialized = JSON.stringify(result.snapshot);
    expect(serialized).not.toMatch(/sk-should-never-reach-a-snapshot-or-hash/u);
  });
});

describe('S2 Activation startHead sourced from the WorkspacePort baseline', () => {
  test('sources the first flow_start Activation startHead from the WorkspacePort-created and reconciled baseline commit', async () => {
    const { calls, dependencies } = fixture();
    await prepareRun(dependencies, command());

    expect(calls.workspace).toHaveLength(1);
    const persisted = calls.persisted[0] as {
      activations: ReadonlyArray<Record<string, unknown>>;
      workspace: { baselineCommit: string };
    };
    expect(persisted.workspace.baselineCommit).toBe(baseline);
    expect(persisted.activations[0]).toMatchObject({
      cause: 'flow_start',
      startHead: baseline,
    });
  });

  test('still rejects Prepare when the WorkspacePort-returned baseline commit does not reconcile with the frozen project baseline', async () => {
    const { calls, dependencies } = fixture();
    dependencies.workspace.createRunWorkspace = async (request: unknown) => {
      calls.workspace.push(structuredClone(request));
      return {
        branch: 'my-workflow/run-1',
        worktreeRealpath: '/managed/run-1',
        baselineCommit: 'f'.repeat(40),
      };
    };

    await expect(prepareRun(dependencies, command())).rejects.toThrow(/baseline/i);
    expect(calls.persisted).toHaveLength(0);
  });
});
