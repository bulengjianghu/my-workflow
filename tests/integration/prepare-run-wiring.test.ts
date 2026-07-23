import { mkdtemp, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { prepareRun } from '../../packages/application/src/index.js';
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
});
