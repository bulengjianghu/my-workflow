import { mkdtemp, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { createExecutionCapabilityCatalog, prepareRun } from '../../packages/application/src/index.js';
import {
  GitWorkspaceAdapter,
  SqliteRunStore,
} from '../../packages/adapters/src/index.js';
import { createRepository, git, head } from './_helpers/git.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;

describe('M1.1 application/adapter run preparation wiring', () => {
  test('connects RunStore and Workspace ports directly and replays with one worktree', async () => {
    const repository = await createRepository('m1-prepare-wiring-');
    const baseline = await head(repository);
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-prepare-worktrees-'));
    const databaseDirectory = await mkdtemp(join(tmpdir(), 'm1-prepare-store-'));
    const runStore = new SqliteRunStore(join(databaseDirectory, 'runs.sqlite'));
    runStore.initialize();
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });
    let allocatedRuns = 0;
    const revision = {
      schemaVersion: '1',
      id: 'revision-1',
      contentHash: digest('a'),
      createdAt: '2026-07-23T04:05:06.007Z',
      nodes: [{
        id: 'test',
        type: 'agent',
        executorId: 'executor:test',
        inputIds: ['input:requirements'],
        gateIds: ['gate:unit'],
        writeScope: ['tests/**'],
        failurePolicyId: 'failure:default',
        commitPolicyId: 'commit:default',
        admissionPolicyId: 'admission:default',
        decisionPolicyIds: ['decision:default'],
      }],
      linearOrder: ['test'],
      nextNodeById: { test: null },
      collaborationByRequester: {},
    };
    const dependencies = {
      revisionReader: {
        getById: async () => structuredClone(revision),
        getByHash: async () => structuredClone(revision),
      },
      referenceValidator: {
        validate: async () => ({ valid: true as const }),
      },
      workspace,
      runStore,
      idGenerator: () => `run-${++allocatedRuns}`,
      clock: () => new Date('2026-07-23T05:06:07.008Z'),
    };
    const command = {
      idempotencyKey: 'prepare-command-1',
      revisionId: revision.id,
      revisionContentHash: revision.contentHash,
      project: {
        id: 'project-1',
        rootRealpath: repository,
        baselineCommit: baseline,
      },
      executionConfigs: {
        'executor:test': {
          executorId: 'executor:test',
          modelConfigId: 'model:codex',
          writeScope: ['tests/**'],
        },
      },
      inputs: { 'input:requirements': 'M1 requirements' },
      context: [],
      securityPolicyId: 'security:default',
    };

    try {
      const first = await prepareRun(dependencies, command);
      const replayed = await prepareRun(dependencies, structuredClone(command));
      expect(replayed).toEqual(first);
      expect(allocatedRuns).toBe(1);
      expect((await runStore.getRun(first.runId))?.snapshot).toEqual(first.snapshot);
    } finally {
      runStore.close();
    }
  });

  test('retries the same durable run and workspace when the first createRun write fails', async () => {
    const repository = await createRepository('m1-prepare-recovery-');
    const baseline = await head(repository);
    const managedRoot = await realpath(
      await mkdtemp(join(tmpdir(), 'm1-recovery-worktrees-')),
    );
    const databaseDirectory = await mkdtemp(join(tmpdir(), 'm1-recovery-store-'));
    const realRunStore = new SqliteRunStore(join(databaseDirectory, 'runs.sqlite'));
    realRunStore.initialize();
    const realWorkspace = new GitWorkspaceAdapter({ repository, managedRoot });
    let allocatedRuns = 0;
    let failFirstCreate = true;
    const workspaceCalls: Array<{
      readonly effectId: string;
      readonly runId: string;
      readonly branch: string;
      readonly baselineCommit: string;
    }> = [];
    const revision = {
      schemaVersion: '1',
      id: 'revision-recovery',
      contentHash: digest('b'),
      createdAt: '2026-07-23T04:05:06.007Z',
      nodes: [{
        id: 'test',
        type: 'agent',
        executorId: 'executor:test',
        inputIds: ['input:requirements'],
        gateIds: ['gate:unit'],
        writeScope: ['tests/**'],
        failurePolicyId: 'failure:default',
        commitPolicyId: 'commit:default',
        admissionPolicyId: 'admission:default',
        decisionPolicyIds: ['decision:default'],
      }],
      linearOrder: ['test'],
      nextNodeById: { test: null },
      collaborationByRequester: {},
    };
    const command = {
      idempotencyKey: 'prepare-recovery-command',
      revisionId: revision.id,
      revisionContentHash: revision.contentHash,
      project: {
        id: 'project-recovery',
        rootRealpath: repository,
        baselineCommit: baseline,
      },
      executionConfigs: {
        'executor:test': {
          executorId: 'executor:test',
          modelConfigId: 'model:codex',
          writeScope: ['tests/**'],
        },
      },
      inputs: { 'input:requirements': 'M1 recovery requirements' },
      context: [],
      securityPolicyId: 'security:default',
    };
    const dependencies = {
      revisionReader: {
        getById: async () => structuredClone(revision),
        getByHash: async () => structuredClone(revision),
      },
      referenceValidator: {
        validate: async () => ({ valid: true as const }),
      },
      workspace: {
        createRunWorkspace: async (input: {
          readonly effectId: string;
          readonly runId: string;
          readonly branch: string;
          readonly baselineCommit: string;
        }) => {
          workspaceCalls.push(structuredClone(input));
          return await realWorkspace.createRunWorkspace(input);
        },
      },
      runStore: {
        claimCommand: realRunStore.claimCommand.bind(realRunStore),
        getCommandResult: realRunStore.getCommandResult.bind(realRunStore),
        recordCommandRunId: realRunStore.recordCommandRunId.bind(realRunStore),
        createRun: async (input: Readonly<Record<string, unknown>>) => {
          if (failFirstCreate) {
            failFirstCreate = false;
            throw new Error('CREATE_RUN_FAILED');
          }
          return await realRunStore.createRun(input);
        },
        completeCommand: realRunStore.completeCommand.bind(realRunStore),
        failCommand: realRunStore.failCommand.bind(realRunStore),
      },
      idGenerator: () => `run-recovery-${++allocatedRuns}`,
      clock: () => new Date('2026-07-23T05:06:07.008Z'),
    };

    try {
      await expect(prepareRun(dependencies, command)).rejects.toThrow('CREATE_RUN_FAILED');
      const recovered = await prepareRun(dependencies, structuredClone(command));
      const worktreeListing = await git(repository, ['worktree', 'list', '--porcelain']);
      const managedWorktrees = worktreeListing
        .split('\n')
        .filter((line) => line.startsWith(`worktree ${managedRoot}/`));
      const runBranches = (await git(repository, [
        'for-each-ref',
        '--format=%(refname)',
        'refs/heads/my-workflow/',
      ])).trim().split('\n').filter(Boolean);

      expect(allocatedRuns).toBe(1);
      expect(workspaceCalls).toHaveLength(2);
      expect(workspaceCalls[1]).toEqual(workspaceCalls[0]);
      expect(workspaceCalls[0]).toMatchObject({
        effectId: 'effect:prepare-recovery-command',
        runId: recovered.runId,
        branch: recovered.workspace.branch,
      });
      expect(managedWorktrees).toHaveLength(1);
      expect(runBranches).toEqual([`refs/heads/${recovered.workspace.branch}`]);
      expect(await readdir(managedRoot)).toHaveLength(1);
      expect((await realRunStore.getRun(recovered.runId))?.snapshot)
        .toEqual(recovered.snapshot);
    } finally {
      realRunStore.close();
    }
  });

  describe('S1 execution catalog, adapter probe, and read-only reference catalog wiring', () => {
    function fullCapabilities() {
      return {
        executable: true,
        cliVersion: '1.2.3',
        authenticated: true,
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

    function buildRealCatalog(overrides: {
      readonly adapterKind?: string;
      readonly probeCapabilities?: Record<string, unknown>;
      readonly gates?: readonly string[];
    } = {}) {
      const probeCalls: unknown[] = [];
      const adapterRegistry = {
        get: (adapterKind: string) =>
          adapterKind === 'codex'
            ? {
                kind: 'codex' as const,
                probe: async (config: unknown) => {
                  probeCalls.push(structuredClone(config));
                  return overrides.probeCapabilities ?? fullCapabilities();
                },
              }
            : undefined,
      };
      const catalog = createExecutionCapabilityCatalog({
        executors: { 'executor:test': { modelConfigId: 'model:codex' } },
        modelConfigs: {
          'model:codex': {
            id: 'model:codex',
            adapterKind: overrides.adapterKind ?? 'codex',
            executable: 'codex',
            model: 'gpt-5.4',
            timeoutMs: 1_800_000,
            environmentRefs: ['HTTP_PROXY'],
            toolProfile: 'workspace_writer',
            adapterOptions: {
              kind: 'codex',
              approvalPolicy: 'never',
              sandboxMode: 'workspace_write',
              ignoreUserConfig: true,
              ignoreRepositoryRules: true,
            },
          },
        },
        inputs: ['input:requirements'],
        gates: overrides.gates ?? ['gate:unit'],
        failurePolicies: ['failure:default'],
        commitPolicies: ['commit:default'],
        admissionPolicies: ['admission:default'],
        decisionPolicies: ['decision:default'],
        commands: ['command:known'],
        adapterRegistry,
      });
      return { catalog, probeCalls };
    }

    function revisionWithNode(overrides: Record<string, unknown> = {}) {
      return {
        schemaVersion: '1',
        id: 'revision-s1',
        contentHash: digest('d'),
        createdAt: '2026-07-23T04:05:06.007Z',
        nodes: [{
          id: 'test',
          type: 'agent',
          executorId: 'executor:test',
          inputIds: ['input:requirements'],
          gateIds: ['gate:unit'],
          writeScope: ['tests/**'],
          failurePolicyId: 'failure:default',
          commitPolicyId: 'commit:default',
          admissionPolicyId: 'admission:default',
          decisionPolicyIds: ['decision:default'],
          ...overrides,
        }],
        linearOrder: ['test'],
        nextNodeById: { test: null },
        collaborationByRequester: {},
      };
    }

    async function prepareDependencies(input: {
      readonly revision: ReturnType<typeof revisionWithNode>;
      readonly managedRoot: string;
      readonly repository: string;
      readonly catalog: ReturnType<typeof buildRealCatalog>['catalog'];
    }) {
      const databaseDirectory = await mkdtemp(join(tmpdir(), 's1-prepare-store-'));
      const runStore = new SqliteRunStore(join(databaseDirectory, 'runs.sqlite'));
      runStore.initialize();
      const workspace = new GitWorkspaceAdapter({
        repository: input.repository,
        managedRoot: input.managedRoot,
      });
      let allocatedRuns = 0;
      return {
        runStore,
        dependencies: {
          revisionReader: {
            getById: async () => structuredClone(input.revision),
            getByHash: async () => structuredClone(input.revision),
          },
          referenceValidator: input.catalog.referenceValidator,
          workspace,
          runStore,
          executionCatalog: input.catalog.executionCatalog,
          adapterRegistry: input.catalog.adapterRegistry,
          idGenerator: () => `run-s1-${++allocatedRuns}`,
          clock: () => new Date('2026-07-23T05:06:07.008Z'),
        },
      };
    }

    function commandFor(revision: ReturnType<typeof revisionWithNode>, baseline: string, repository: string) {
      return {
        idempotencyKey: `prepare-s1-${revision.id}`,
        revisionId: revision.id,
        revisionContentHash: revision.contentHash,
        project: { id: 'project-s1', rootRealpath: repository, baselineCommit: baseline },
        executionConfigs: {
          'executor:test': {
            executorId: 'executor:test',
            modelConfigId: 'model:codex',
            writeScope: ['tests/**'],
          },
        },
        inputs: { 'input:requirements': 'S1 requirements' },
        context: [],
        securityPolicyId: 'security:default',
      };
    }

    test('wires a real execution capability catalog into Prepare, probing before workspace creation and persisting the resolved effective config', async () => {
      const repository = await createRepository('s1-prepare-wiring-');
      const baseline = await head(repository);
      const managedRoot = await mkdtemp(join(tmpdir(), 's1-prepare-worktrees-'));
      const { catalog, probeCalls } = buildRealCatalog();
      const revision = revisionWithNode();
      const { runStore, dependencies } = await prepareDependencies({
        revision,
        managedRoot,
        repository,
        catalog,
      });

      try {
        const result = await prepareRun(dependencies, commandFor(revision, baseline, repository));
        expect(probeCalls).toHaveLength(1);
        expect(probeCalls[0]).toMatchObject({ executable: 'codex', model: 'gpt-5.4' });
        const persisted = (await runStore.getRun(result.runId))?.snapshot as
          | Record<string, unknown>
          | undefined;
        const effectiveConfig = (persisted?.executionConfigs as Record<string, Record<string, unknown>>)?.[
          'executor:test'
        ];
        expect(effectiveConfig).toMatchObject({
          adapterKind: 'codex',
          executable: 'codex',
          model: 'gpt-5.4',
          toolProfile: 'workspace_writer',
          detectedCliVersion: '1.2.3',
        });
      } finally {
        runStore.close();
      }
    });

    test('rejects Prepare before creating a worktree when the real catalog probe reports an unavailable capability', async () => {
      const repository = await createRepository('s1-prepare-unavailable-');
      const baseline = await head(repository);
      const managedRoot = await mkdtemp(join(tmpdir(), 's1-prepare-worktrees-unavailable-'));
      const { catalog } = buildRealCatalog({
        probeCapabilities: { ...fullCapabilities(), authenticated: false },
      });
      const revision = revisionWithNode();
      const { runStore, dependencies } = await prepareDependencies({
        revision,
        managedRoot,
        repository,
        catalog,
      });

      try {
        await expect(
          prepareRun(dependencies, commandFor(revision, baseline, repository)),
        ).rejects.toThrow(/AUTH_REQUIRED/i);
        expect(await readdir(managedRoot)).toHaveLength(0);
      } finally {
        runStore.close();
      }
    });

    test('rejects Prepare before creating a worktree when the real catalog has no adapter for the resolved model config adapter kind', async () => {
      const repository = await createRepository('s1-prepare-unknown-profile-');
      const baseline = await head(repository);
      const managedRoot = await mkdtemp(join(tmpdir(), 's1-prepare-worktrees-unknown-'));
      const { catalog } = buildRealCatalog({ adapterKind: 'unknown_adapter' });
      const revision = revisionWithNode();
      const { runStore, dependencies } = await prepareDependencies({
        revision,
        managedRoot,
        repository,
        catalog,
      });

      try {
        await expect(
          prepareRun(dependencies, commandFor(revision, baseline, repository)),
        ).rejects.toThrow(/unknown|adapter|kind/i);
        expect(await readdir(managedRoot)).toHaveLength(0);
      } finally {
        runStore.close();
      }
    });

    test('rejects Prepare before creating a worktree when a node references a gate unknown to the real read-only capability catalog', async () => {
      const repository = await createRepository('s1-prepare-unknown-reference-');
      const baseline = await head(repository);
      const managedRoot = await mkdtemp(join(tmpdir(), 's1-prepare-worktrees-reference-'));
      const { catalog } = buildRealCatalog({ gates: ['gate:only-known'] });
      const revision = revisionWithNode({ gateIds: ['gate:unit'] });
      const { runStore, dependencies } = await prepareDependencies({
        revision,
        managedRoot,
        repository,
        catalog,
      });

      try {
        await expect(
          prepareRun(dependencies, commandFor(revision, baseline, repository)),
        ).rejects.toThrow(/unknown/i);
        expect(await readdir(managedRoot)).toHaveLength(0);
      } finally {
        runStore.close();
      }
    });
  });
});
