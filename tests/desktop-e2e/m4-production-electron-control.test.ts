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
  const root = await mkdtemp(join(tmpdir(), 'm4-production-electron-'));
  roots.push(root);
  const repository = join(root, 'repository');
  const runtimeRoot = join(root, 'runtime');
  const bin = join(root, 'bin');
  await Promise.all([
    mkdir(repository, { recursive: true }),
    mkdir(runtimeRoot, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);
  const codex = join(bin, 'codex');
  await copyFile(resolve(
    'tests/desktop-e2e/_fixtures/m4-production-codex.mjs',
  ), codex);
  await chmod(codex, 0o755);
  await execute('git', ['init', '-q'], { cwd: repository });
  await execute('git', ['config', 'user.email', 'm4-e2e@example.invalid'], {
    cwd: repository,
  });
  await execute('git', ['config', 'user.name', 'M4 E2E'], { cwd: repository });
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
      M4_PRODUCTION_CODEX_MODE: 'delivery',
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
    nodes: [{
      id: 'implementation',
      type: 'agent',
      executorId: 'executor:codex',
      inputIds: ['input:requirements'],
      gateIds: ['gate:review'],
      writeScope: ['m4-e2e-output.txt'],
      failurePolicyId: 'failure:stop',
      commitPolicyId: 'commit:delivery',
      admissionPolicyId: 'admission:default',
      decisionPolicyIds: ['decision:gate'],
    }],
    linearOrder: ['implementation'],
    nextNodeById: { implementation: null },
    collaborationByRequester: {},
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
      idempotencyKey: 'm4:e2e:prepare',
      project: {
        id: 'project:m4-e2e',
        rootRealpath: input.repository,
        baselineCommit: input.baselineCommit,
      },
      executionConfigs: {
        'executor:codex': {
          executorId: 'executor:codex',
          modelConfigId: 'model:fixture',
          writeScope: ['m4-e2e-output.txt'],
        },
      },
      inputs: { 'input:requirements': 'Exercise the production Desktop chain.' },
      context: [],
      securityPolicyId: 'security:default',
      gateDefinitions: {
        'gate:review': {
          schemaVersion: '1',
          id: 'gate:review',
          required: false,
          executable: '/usr/bin/false',
          args: [],
          acceptedExitCodes: [0],
          timeoutMs: 5_000,
          onFailure: 'wait_for_user',
        },
      },
    },
  };
}

describe('M4.4 production Electron control and recovery E2E', () => {
  test('does not route production scenarios through the in-memory fixture runtime', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/main/e2e-driver.ts',
    ), 'utf8');
    expect(source).toMatch(/productionRuntime/u);
    expect(source).toMatch(/MY_WORKFLOW_DESKTOP_DATA_ROOT|runtimeRoot/u);
    expect(source).toMatch(/MY_WORKFLOW_DESKTOP_E2E_FIXTURE/u);
    expect(source).toMatch(/fixtureCompositionPath\?:\s*string/u);
  });

  test('drives WaitingForUser through continue then cancel over BrowserWindow, IPC, SQLite, and the production orchestrator', async () => {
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
          { action: 'submitOpenDecision', optionId: 'option:continue' },
          { action: 'refreshRunDetail' },
          { action: 'submitOpenDecision', optionId: 'option:cancel' },
          { action: 'refreshRunDetail' },
        ],
      },
    });

    expect(evidence).toMatchObject({
      realElectron: true,
      runtime: {
        production: true,
        fixtureCompositionLoaded: false,
        sqlitePersisted: true,
      },
      results: {
        decision: {
          opened: true,
          visibleInRenderer: true,
          continued: true,
          cancelled: true,
          finalStatus: 'Cancelled',
          humanDecisionOpenedFacts: 2,
          humanDecisionResolvedFacts: 2,
        },
      },
    });
  }, 190_000);

  test('cancels a real long-running managed process and recovers the same SQLite run as Interrupted after an application restart', async () => {
    const input = await fixture();
    const childPidPath = join(input.root, 'child.pid');
    const { runRealElectronScenario } = await loadDriver();
    const evidence = await runRealElectronScenario({
      productionRuntime: {
        runtimeRoot: input.runtimeRoot,
        environment: {
          ...input.environment,
          M4_PRODUCTION_CODEX_MODE: 'long-running',
          M4_PRODUCTION_CHILD_PID_PATH: childPidPath,
        },
      },
      scenario: {
        steps: [
          { action: 'createRevision', definition: {
            ...definition(),
            nodes: [{
              ...definition().nodes[0],
              gateIds: [],
              decisionPolicyIds: [],
            }],
            decisionPolicies: {},
          } },
          prepareStep(input),
          { action: 'startRunInBackground' },
          { action: 'waitForProcessStartedFact' },
          { action: 'cancelRun' },
          { action: 'assertNoSurvivingProcessTree' },
          { action: 'prepareSecondRun' },
          { action: 'startSecondRunInBackground' },
          { action: 'waitForProcessStartedFact' },
          { action: 'terminateApplicationAbruptly' },
          { action: 'restartApplicationWithSameRuntime' },
          { action: 'refreshRunDetail' },
        ],
      },
    });

    expect(evidence).toMatchObject({
      realElectron: true,
      runtime: {
        production: true,
        fixtureCompositionLoaded: false,
        sqlitePersisted: true,
        restartedWithSameRuntimeRoot: true,
      },
      results: {
        cancellation: {
          processStartedPersistedBeforeExit: true,
          status: 'Cancelled',
          ownershipConfirmed: true,
          survivingProcessIds: [],
        },
        recovery: {
          orphanProcessTerminated: true,
          survivingProcessIds: [],
          status: 'Interrupted',
          detailVisibleAfterRestart: true,
        },
      },
    });
  }, 190_000);
});
