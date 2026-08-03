import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
} from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, test } from 'vitest';

import { SqliteRunStore } from '../../packages/adapters/src/index.js';

const execute = promisify(execFile);
const roots: string[] = [];

interface ElectronDriverModule {
  readonly runRealElectronScenario: (input: {
    readonly scenario: Readonly<Record<string, unknown>>;
    readonly productionRuntime: {
      readonly runtimeRoot: string;
      readonly environment: Readonly<Record<string, string>>;
    };
  }) => Promise<Readonly<Record<string, unknown>>>;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) =>
    await rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'm5-production-electron-'));
  roots.push(root);
  const repository = join(root, 'repository');
  const runtimeRoot = join(root, 'runtime');
  const bin = join(root, 'bin');
  await Promise.all([
    mkdir(repository, { recursive: true }),
    mkdir(runtimeRoot, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);
  const claude = join(bin, 'claude');
  const codex = join(bin, 'codex');
  await Promise.all([
    copyFile(
      resolve('tests/desktop-e2e/_fixtures/m5-claude-writer.mjs'),
      claude,
    ),
    copyFile(
      resolve('tests/desktop-e2e/_fixtures/m5-codex-writer.mjs'),
      codex,
    ),
  ]);
  await Promise.all([chmod(claude, 0o755), chmod(codex, 0o755)]);
  await execute('git', ['init', '-q'], { cwd: repository });
  await execute('git', ['config', 'user.email', 'm5-e2e@example.invalid'], {
    cwd: repository,
  });
  await execute('git', ['config', 'user.name', 'M5 E2E'], { cwd: repository });
  await execute('git', ['commit', '--allow-empty', '-qm', 'baseline'], {
    cwd: repository,
  });
  const { stdout } = await execute('git', ['rev-parse', 'HEAD'], {
    cwd: repository,
  });
  return {
    root,
    repository,
    runtimeRoot,
    baselineCommit: stdout.trim(),
    environment: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    },
  };
}

async function loadDriver(): Promise<ElectronDriverModule> {
  return await import(pathToFileURL(resolve(
    'apps/desktop/src/main/e2e-driver.ts',
  )).href) as ElectronDriverModule;
}

function definition() {
  return {
    nodes: [
      {
        id: 'test',
        type: 'agent',
        executorId: 'executor:claude',
        inputIds: ['input:requirements'],
        gateIds: ['gate:test-file'],
        writeScope: ['m5-test-output.txt'],
        failurePolicyId: 'failure:stop',
        commitPolicyId: 'commit:delivery',
        admissionPolicyId: 'admission:default',
        decisionPolicyIds: ['decision:gate'],
      },
      {
        id: 'impl',
        type: 'agent',
        executorId: 'executor:codex',
        inputIds: ['input:requirements'],
        gateIds: ['gate:impl-file'],
        writeScope: ['m5-impl-output.txt'],
        failurePolicyId: 'failure:stop',
        commitPolicyId: 'commit:delivery',
        admissionPolicyId: 'admission:default',
        decisionPolicyIds: ['decision:gate'],
      },
    ],
    linearOrder: ['test', 'impl'],
    nextNodeById: { test: 'impl', impl: null },
    collaborationByRequester: {
      impl: {
        requesterNodeId: 'impl',
        collaboratorNodeId: 'test',
        maxRounds: 1,
        onLimit: 'wait_for_user',
      },
    },
    decisionPolicies: {
      'decision:gate': {
        schemaVersion: '1',
        id: 'decision:gate',
        reason: 'contract_conflict',
        options: [
          { id: 'option:continue', action: 'continue', input: 'none' },
          { id: 'option:cancel', action: 'cancel', input: 'none' },
        ],
      },
    },
  };
}

function prepareStep(input: Awaited<ReturnType<typeof fixture>>) {
  return {
    action: 'prepareRun',
    command: {
      schemaVersion: '1',
      idempotencyKey: 'm5:e2e:prepare',
      project: {
        id: 'project:m5-e2e',
        rootRealpath: input.repository,
        baselineCommit: input.baselineCommit,
      },
      executionConfigs: {
        'executor:claude': {
          executorId: 'executor:claude',
          modelConfigId: 'model:claude-primary',
          writeScope: ['m5-test-output.txt'],
        },
        'executor:codex': {
          executorId: 'executor:codex',
          modelConfigId: 'model:codex-primary',
          writeScope: ['m5-impl-output.txt'],
        },
      },
      inputs: {
        'input:requirements': 'Exercise the M5 dual-model production chain.',
      },
      context: [],
      securityPolicyId: 'security:default',
      gateDefinitions: {
        'gate:test-file': {
          schemaVersion: '1',
          id: 'gate:test-file',
          required: true,
          executable: '/bin/test',
          args: ['-f', 'm5-test-output.txt'],
          acceptedExitCodes: [0],
          timeoutMs: 5_000,
          onFailure: 'wait_for_user',
        },
        'gate:impl-file': {
          schemaVersion: '1',
          id: 'gate:impl-file',
          required: true,
          executable: '/bin/test',
          args: ['-f', 'm5-impl-output.txt'],
          acceptedExitCodes: [0],
          timeoutMs: 5_000,
          onFailure: 'wait_for_user',
        },
      },
    },
  };
}

describe('M5 dual-model production Electron E2E', () => {
  test('runs Claude Test before Codex Impl through the packaged production chain', async () => {
    const input = await fixture();
    const { runRealElectronScenario } = await loadDriver();
    const evidence = await runRealElectronScenario({
      productionRuntime: {
        runtimeRoot: input.runtimeRoot,
        environment: input.environment,
      },
      scenario: {
        steps: [
          { action: 'createRevision', definition: definition() },
          prepareStep(input),
          { action: 'startRun' },
          { action: 'refreshRunDetail' },
          { action: 'exportMarkdown' },
        ],
      },
    });

    const control = (evidence as { control?: { activeRunId?: string } }).control;
    const runId = control?.activeRunId ?? '';
    const store = new SqliteRunStore(join(input.runtimeRoot, 'runtime.sqlite'));
    const stored = await store.getRun(runId);

    expect(evidence).toMatchObject({
      realElectron: true,
      runtime: { production: true, sqlitePersisted: true },
      results: {
        runDetail: { visible: true },
        exportResult: { visible: true, relativePath: 'report.md' },
      },
    });
    expect(stored).toBeDefined();
    const firstProcess = stored!.effects.find(({ intent }) => intent.kind === 'start_process')
      ?.result as Record<string, unknown> | null;
    expect(
      (firstProcess?.process as Record<string, unknown>)?.type,
      JSON.stringify(firstProcess),
    ).not.toBe('spawn_failed');
    expect(stored!.activations.map(({ nodeId, role, cause }) => ({ nodeId, role, cause }))).toEqual([
      { nodeId: 'test', role: 'mainline', cause: 'flow_start' },
      { nodeId: 'impl', role: 'mainline', cause: 'flow_next' },
      { nodeId: 'test', role: 'collaborator', cause: 'collaboration_target' },
      { nodeId: 'impl', role: 'mainline', cause: 'collaboration_return' },
    ]);
    const boundaryEffects = stored!.effects.filter(({ intent, result }) =>
      ['delivery', 'checkpoint', 'collaboration_delivery'].includes(String(intent.kind))
      && result !== null);
    expect(boundaryEffects).toHaveLength(4);
    const boundaryResults = boundaryEffects.map(({ result }) =>
      result as Record<string, unknown>);
    const boundaryCommits = boundaryResults.map(({ commit }) => String(commit));
    expect(boundaryCommits.every((commit) => /^[0-9a-f]{40}$/u.test(commit))).toBe(true);
    expect(boundaryResults.map(({ parent }) => String(parent))).toEqual([
      input.baselineCommit,
      ...boundaryCommits.slice(0, -1),
    ]);
    const gateEffects = stored!.effects.filter(({ intent }) => intent.kind === 'gate');
    expect(gateEffects).toHaveLength(3);
    const expectedGateBindings = [
      { activation: stored!.activations[0]!, commit: boundaryCommits[0]! },
      { activation: stored!.activations[2]!, commit: boundaryCommits[2]! },
      { activation: stored!.activations[3]!, commit: boundaryCommits[3]! },
    ];
    gateEffects.forEach(({ intent, result }, index) => {
      const gateResultEnvelope = result as Record<string, unknown>;
      const gateResult = gateResultEnvelope.gateResult as Record<string, unknown>;
      const expected = expectedGateBindings[index]!;
      expect({
        activationId: intent.activationId,
        intentCommit: intent.deliveryCommit,
        resultCommit: gateResultEnvelope.deliveryCommit,
        gateStatus: gateResult.status,
        gateCommit: gateResult.commit,
      }).toEqual({
        activationId: expected.activation.id,
        intentCommit: expected.commit,
        resultCommit: expected.commit,
        gateStatus: 'passed',
        gateCommit: expected.commit,
      });
    });
    const codexSession = await store.getSession(runId, 'executor:codex');
    expect(codexSession).toMatchObject({
      generation: 1,
      sessionRef: { opaqueRef: 'm5-codex-thread' },
    });
    const snapshot = stored!.snapshot as Record<string, unknown>;
    const workspace = snapshot.workspace as Record<string, unknown>;
    expect(await readFile(
      join(String(workspace.worktreeRealpath), 'm5-impl-output.txt'),
      'utf8',
    )).toBe('resumed\n');
    const markdown = await readFile(
      join(input.runtimeRoot, 'run-files', runId, 'report.md'),
      'utf8',
    );
    expect(markdown).toContain(runId);
    for (const commit of boundaryCommits) {
      expect(markdown).toContain(commit);
    }
    expect(
      (stored!.state as Record<string, unknown>).status,
      JSON.stringify({ audit: stored!.audit, effects: stored!.effects, records: stored!.records }),
    ).toBe('Completed');
  }, 190_000);

  test('rejects when Claude writes outside the frozen write scope allowlist', async () => {
    const input = await fixture();
    const { runRealElectronScenario } = await loadDriver();
    const frozenWriteScope = ['m5-allowed-output.txt'];

    const scenarioDefinition = definition();
    const testNode = scenarioDefinition.nodes.find((node) => node.id === 'test')!;
    testNode.writeScope = frozenWriteScope;

    const prepare = prepareStep(input);
    prepare.command.executionConfigs['executor:claude'].writeScope = frozenWriteScope;

    await expect(runRealElectronScenario({
      productionRuntime: {
        runtimeRoot: input.runtimeRoot,
        environment: input.environment,
      },
      scenario: {
        steps: [
          { action: 'createRevision', definition: scenarioDefinition },
          prepare,
          { action: 'startRun' },
        ],
      },
    })).rejects.toThrow(/outside the frozen write scope/i);
  }, 190_000);

  test('reopens a completed SQLite run after an application restart without replaying effects', async () => {
    const input = await fixture();
    const { runRealElectronScenario } = await loadDriver();
    const evidence = await runRealElectronScenario({
      productionRuntime: { runtimeRoot: input.runtimeRoot, environment: input.environment },
      scenario: {
        steps: [
          { action: 'createRevision', definition: definition() },
          prepareStep(input),
          { action: 'startRun' },
          { action: 'refreshRunDetail' },
          { action: 'restartApplicationWithSameRuntime' },
          { action: 'refreshRunDetail' },
        ],
      },
    });
    expect(evidence).toMatchObject({
      runtime: { production: true, sqlitePersisted: true, restartedWithSameRuntimeRoot: true },
      results: { restartedRunDetail: { visible: true, status: 'Completed' } },
    });
    const runId = String((evidence as { control?: { activeRunId?: string } }).control?.activeRunId ?? '');
    const store = new SqliteRunStore(join(input.runtimeRoot, 'runtime.sqlite'));
    const stored = await store.getRun(runId);
    expect((stored!.state as Record<string, unknown>).status).toBe('Completed');
    expect(stored!.effects).toHaveLength(13);
    expect(new Set(stored!.effects.map(({ intent }) => intent.id)).size).toBe(13);
    const counts = stored!.effects.reduce<Record<string, number>>((result, { intent }) => {
      const kind = String(intent.kind);
      result[kind] = (result[kind] ?? 0) + 1;
      return result;
    }, {});
    expect(counts).toEqual({
      start_process: 4, delivery: 2, gate: 3, write_artifact: 1, checkpoint: 1,
      collaboration_delivery: 1, finalize: 1,
    });
  }, 190_000);
});
