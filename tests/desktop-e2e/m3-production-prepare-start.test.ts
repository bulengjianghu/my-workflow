import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  GitWorkspaceAdapter,
  ProcessGateExecutionAdapter,
  SqliteRunStore,
} from '../../packages/adapters/src/index.js';
import {
  createProductionRunEffectExecutor,
  createRunCommandService,
} from '../../packages/application/src/index.js';
import {
  createRepository,
  git,
  head,
} from '../integration/_helpers/git.js';

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const openedStores: SqliteRunStore[] = [];

afterEach(() => {
  for (const store of openedStores.splice(0)) store.close();
});

function revision() {
  return {
    schemaVersion: '1' as const,
    id: 'revision:prepare-start',
    contentHash: digest('a'),
    createdAt: '2026-07-24T10:00:00.000Z',
    nodes: [{
      id: 'test',
      type: 'agent' as const,
      executorId: 'executor:test',
      inputIds: ['input:requirements'],
      gateIds: ['gate:required'],
      writeScope: ['tracked.txt'],
      failurePolicyId: 'failure:default',
      commitPolicyId: 'commit:default',
      admissionPolicyId: 'admission:default',
      decisionPolicyIds: ['decision:default'],
    }],
    linearOrder: ['test'],
    nextNodeById: { test: null },
    collaborationByRequester: {},
  };
}

async function productionFixture(prefix: string) {
  const repository = await createRepository(prefix);
  const baseline = await head(repository);
  const managedRoot = await mkdtemp(join(tmpdir(), `${prefix}-worktrees-`));
  const validationRoot = await mkdtemp(join(tmpdir(), `${prefix}-gates-`));
  const databaseRoot = await mkdtemp(join(tmpdir(), `${prefix}-store-`));
  const runStore = new SqliteRunStore(join(databaseRoot, 'runs.sqlite'));
  openedStores.push(runStore);
  runStore.initialize();
  const definition = revision();
  const realWorkspace = new GitWorkspaceAdapter({ repository, managedRoot });
  const createRunWorkspace = vi.spyOn(realWorkspace, 'createRunWorkspace');
  let allocated = 0;
  const serviceDependencies = {
    runStore,
    revisionReader: {
      getById: async () => structuredClone(definition),
      getByHash: async () => structuredClone(definition),
    },
    referenceValidator: {
      validate: async () => ({ valid: true as const }),
    },
    workspace: realWorkspace,
    utilityOwnerId: 'utility:production',
    idGenerator: () => `generated:prepare-start:${++allocated}`,
    clock: () => new Date('2026-07-24T10:00:00.000Z'),
    leaseTtlMs: 30_000,
  };
  const command = {
    schemaVersion: '1' as const,
    idempotencyKey: 'command:prepare:production',
    utilityOwnerId: 'utility:production',
    revisionId: definition.id,
    revisionContentHash: definition.contentHash,
    project: {
      id: 'project:production',
      rootRealpath: repository,
      baselineCommit: baseline,
    },
    executionConfigs: {
      'executor:test': {
        executorId: 'executor:test',
        modelConfigId: 'model:fake-cli',
        writeScope: ['tracked.txt'],
      },
    },
    inputs: { 'input:requirements': 'Establish the production RED.' },
    context: [],
    securityPolicyId: 'security:default',
    gateDefinitions: {
      'gate:required': {
        schemaVersion: '1' as const,
        id: 'gate:required',
        required: true,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        acceptedExitCodes: [0],
        timeoutMs: 10_000,
        onFailure: 'fail' as const,
      },
    },
  };
  return {
    baseline,
    command,
    createRunWorkspace,
    definition,
    realWorkspace,
    repository,
    runStore,
    serviceDependencies,
    validationRoot,
  };
}

describe('M3 production prepare → start composition', () => {
  test('prepare atomically creates ownership, workspace and the first mainline Attempt', async () => {
    const fixture = await productionFixture('m3-prepare-production-');
    const service = createRunCommandService(fixture.serviceDependencies);

    const prepared = await service.prepareRun(fixture.command) as {
      runId: string;
      workspace: {
        branch: string;
        worktreeRealpath: string;
        baselineCommit: string;
      };
    };
    const persisted = await fixture.runStore.getRun(prepared.runId);

    expect(await service.getRunOwnership({ runId: prepared.runId })).toEqual({
      runId: prepared.runId,
      utilityOwnerId: 'utility:production',
    });
    expect(persisted).toMatchObject({
      snapshot: {
        workspace: prepared.workspace,
        utilityOwnerId: 'utility:production',
        gateDefinitions: fixture.command.gateDefinitions,
      },
      state: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: expect.any(String),
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      activations: [{
        nodeId: 'test',
        role: 'mainline',
        cause: 'flow_start',
        status: 'active',
      }],
      attempts: [{
        number: 1,
        status: 'running',
      }],
    });
    const replay = await service.prepareRun(structuredClone(fixture.command));
    expect(replay).toEqual(prepared);
    expect(fixture.createRunWorkspace).toHaveBeenCalledOnce();

    await expect(service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:wrong-owner',
      runId: prepared.runId,
      utilityOwnerId: 'utility:other',
    })).rejects.toThrow(/ownership|owner/i);
  });

  test('uses production CLI/delivery/Gate/finalization and replays without duplicate effects', async () => {
    const fixture = await productionFixture('m3-start-production-');
    let cliExecutions = 0;
    const executeAgentAttempt = vi.fn(async (input: {
      run: {
        snapshot: {
          workspace: { worktreeRealpath: string };
        };
      };
    }) => {
      cliExecutions += 1;
      await writeFile(
        join(input.run.snapshot.workspace.worktreeRealpath, 'tracked.txt'),
        'production delivery\n',
      );
      return {
        process: {
          exitCode: 0,
          signal: null,
          timedOut: false,
          cancelled: false,
        },
        outcome: {
          schemaVersion: '1',
          type: 'completed',
          output: { summary: 'Production RED established.', data: {} },
          commitProposal: {
            schemaVersion: '1',
            subject: 'Deliver production RED',
            expectedPaths: ['tracked.txt'],
          },
        },
      };
    });
    const gateExecution = new ProcessGateExecutionAdapter({
      repository: fixture.repository,
      validationRoot: fixture.validationRoot,
    });
    const effectExecutor = createProductionRunEffectExecutor({
      executeAgentAttempt,
      workspace: fixture.realWorkspace,
      gateExecution,
      clock: () => new Date('2026-07-24T10:00:00.000Z'),
    });
    const service = createRunCommandService({
      ...fixture.serviceDependencies,
      effectExecutor,
    });

    const prepared = await service.prepareRun(fixture.command) as {
      runId: string;
    };
    const startCommand = {
      schemaVersion: '1' as const,
      idempotencyKey: 'command:start:production',
      runId: prepared.runId,
      utilityOwnerId: 'utility:production',
    };
    const completed = await service.startRun(startCommand);
    const replay = await service.startRun(structuredClone(startCommand));
    const persisted = await fixture.runStore.getRun(prepared.runId);
    const finalHead = await head(
      String(Reflect.get(persisted?.snapshot, 'workspace')
        && Reflect.get(
          Reflect.get(persisted?.snapshot, 'workspace') as object,
          'worktreeRealpath',
        )),
    );

    expect(replay).toEqual(completed);
    expect(completed).toMatchObject({
      runId: prepared.runId,
      status: 'Completed',
      finalHead,
    });
    expect(persisted).toMatchObject({
      state: {
        status: 'Completed',
        activeActivationId: null,
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      runResult: {
        runId: prepared.runId,
        status: 'Completed',
        finalHead,
      },
    });
    expect(cliExecutions).toBe(1);
    expect(executeAgentAttempt).toHaveBeenCalledOnce();
    expect(fixture.createRunWorkspace).toHaveBeenCalledOnce();
    expect((await git(fixture.repository, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads/my-workflow/',
    ])).trim().split('\n').filter(Boolean)).toHaveLength(1);
    expect(persisted?.effects?.map(({ intent }) =>
      Reflect.get(intent as object, 'kind'))).toEqual([
      'start_process',
      'delivery',
      'gate',
      'finalize',
    ]);
  });
});
