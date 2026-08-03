/* global process */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { canonicalHash } from '../../../packages/core/src/index.js';
import { SqliteRunStore } from '../../../packages/adapters/src/index.js';
import { runRealElectronScenario } from '../../../apps/desktop/src/main/e2e-driver.js';

const execFileAsync = promisify(execFile);

type JsonRecord = Record<string, unknown>;

function record(value: unknown, context: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected "${context}" to be a JSON object`);
  }
  return value as JsonRecord;
}

function records(value: unknown, context: string): JsonRecord[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected "${context}" to be a JSON array`);
  }
  return value.map((entry, index) => record(entry, `${context}[${index}]`));
}

async function readJson(path: string): Promise<JsonRecord> {
  const raw = await readFile(path, 'utf8');
  return record(JSON.parse(raw) as unknown, path);
}

async function git(repositoryPath: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args as string[], {
    cwd: repositoryPath,
    shell: false,
  });
  return stdout.trim();
}

interface CheckoutSnapshot {
  readonly head: string;
  readonly diffCached: string;
  readonly status: string;
}

async function captureCheckout(repositoryPath: string): Promise<CheckoutSnapshot> {
  const head = await git(repositoryPath, ['rev-parse', 'HEAD']);
  const diffCached = await git(repositoryPath, ['diff', '--cached', '--binary']);
  const status = await git(repositoryPath, ['status', '--porcelain=v1', '-uall']);
  return { head, diffCached, status };
}

function stringField(source: JsonRecord, key: string, context: string): string {
  const value = source[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Expected "${context}.${key}" to be a non-empty string`);
  }
  return value;
}

function failingIds(expectedRed: JsonRecord): string[] {
  return records(expectedRed.ledger, 'expected-red.ledger')
    .flatMap((file, fileIndex) =>
      records(file.failingTests, `expected-red.ledger[${fileIndex}].failingTests`).map(
        (failure, failureIndex) =>
          stringField(
            failure,
            'fullName',
            `expected-red.ledger[${fileIndex}].failingTests[${failureIndex}]`,
          ),
      ),
    )
    .sort();
}

function buildBootstrapDefinitions() {
  const body = {
    schemaVersion: '1' as const,
    id: 'bootstrap:h5player-phase6',
    executable: 'yarn',
    args: ['install', '--frozen-lockfile'],
    cwd: '.' as const,
    timeoutMs: 600_000,
    environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'],
  };
  return { [body.id]: { ...body, configHash: canonicalHash(body, '1') } };
}

function buildGateDefinitions(expectedRed: JsonRecord) {
  const ids = failingIds(expectedRed);
  const reportArgs = [
    resolve('scripts/run-h5player-phase6-scenario.mjs'),
    '--gate-report',
    'test:player',
  ];

  function baseDual(id: string, cleanOutcome: string, wipOutcome: string) {
    return {
      schemaVersion: '1' as const,
      id,
      required: true,
      executable: process.execPath,
      args: reportArgs,
      timeoutMs: 900_000,
      onFailure: 'fail' as const,
      expectation: {
        type: 'dual_baseline' as const,
        clean: {
          outcome: cleanOutcome,
          failingTestIds: cleanOutcome === 'red' ? ids : [],
          allowedSkips: [],
        },
        wip: {
          outcome: wipOutcome,
          failingTestIds: wipOutcome === 'red' ? ids : [],
          allowedSkips: [],
        },
        forbiddenSkipIds: ['S3E', 'S7'],
      },
    };
  }

  function exitGate(id: string, command: string) {
    return {
      schemaVersion: '1' as const,
      id,
      required: true,
      executable: 'yarn',
      args: [command],
      timeoutMs: 900_000,
      onFailure: 'fail' as const,
      expectation: {
        type: 'exit_code' as const,
        acceptedExitCodes: [0],
      },
    };
  }

  const testDualBaseline = baseDual('gate:h5player-phase6-test-dual-baseline', 'green', 'red');
  const implDualBaseline = baseDual('gate:h5player-phase6-impl-dual-baseline', 'red', 'green');
  const testPlayer = exitGate('gate:h5player-phase6-test-player', 'test:player');
  const testAll = exitGate('gate:h5player-phase6-test-all', 'test:all');
  const build = exitGate('gate:h5player-phase6-build', 'build');
  const testSmoke = exitGate('gate:h5player-phase6-test-smoke', 'test:smoke');

  return {
    [testDualBaseline.id]: testDualBaseline,
    [implDualBaseline.id]: implDualBaseline,
    [testPlayer.id]: testPlayer,
    [testAll.id]: testAll,
    [build.id]: build,
    [testSmoke.id]: testSmoke,
  };
}

const fixturesDir = resolve(process.cwd(), 'tests/scenarios/h5player-phase6');
const repositoryPath = process.env.H5PLAYER_REPOSITORY;

const describeWithRepository = repositoryPath === undefined ? describe.skip : describe;

describeWithRepository('h5player phase6 scenario', () => {
  it('runs the scenario against the real repository checkout without mutating it', async () => {
    if (repositoryPath === undefined) {
      throw new Error('H5PLAYER_REPOSITORY must be set to run this scenario');
    }

    const [scenario, definition, expectedRed, runInputs] = await Promise.all([
      readJson(join(fixturesDir, 'scenario.json')),
      readJson(join(fixturesDir, 'definition.json')),
      readJson(join(fixturesDir, 'expected-red.json')),
      readJson(join(fixturesDir, 'run-inputs.json')),
    ]);

    const baseline = record(scenario.baseline, 'scenario.baseline');
    const planSource = record(scenario.planSource, 'scenario.planSource');
    const historicalTestEvidence = record(
      scenario.historicalTestEvidence,
      'scenario.historicalTestEvidence',
    );

    const baselineCommit = stringField(baseline, 'commit', 'scenario.baseline');
    const introducingCommit = stringField(planSource, 'introducingCommit', 'scenario.planSource');
    const evidenceCommit = stringField(
      historicalTestEvidence,
      'commit',
      'scenario.historicalTestEvidence',
    );

    const resolvedRepositoryPath = await realpath(resolve(repositoryPath));

    for (const commit of [baselineCommit, introducingCommit, evidenceCommit]) {
      const objectType = await git(resolvedRepositoryPath, ['cat-file', '-t', commit]);
      expect(objectType).toBe('commit');
    }

    const before = await captureCheckout(resolvedRepositoryPath);

    const runtimeDir = await mkdtemp(join(tmpdir(), 'h5player-phase6-'));

    try {
      const nodes = records(definition.nodes, 'definition.nodes');
      expect(nodes).toHaveLength(2);

      const totals = record(expectedRed.totals, 'expected-red.totals');
      expect(totals.redCount).toBe(49);

      const inputs = record(runInputs.inputs, 'run-inputs.inputs');
      expect(inputs).toBeTruthy();
      const testNode = nodes[0]!;
      const implNode = nodes[1]!;
      const testExecutorId = stringField(testNode, 'executorId', 'definition.nodes[0]');
      const implExecutorId = stringField(implNode, 'executorId', 'definition.nodes[1]');
      if (!Array.isArray(testNode.writeScope) || !Array.isArray(implNode.writeScope)) {
        throw new Error('scenario nodes require frozen write scopes');
      }
      const bootstrapDefinitions = buildBootstrapDefinitions();
      const preparedEvidence = await runRealElectronScenario({
        productionRuntime: {
          runtimeRoot: runtimeDir,
          environment: {
            PATH: process.env.PATH ?? '',
            HTTP_PROXY: process.env.HTTP_PROXY ?? '',
            HTTPS_PROXY: process.env.HTTPS_PROXY ?? '',
            ALL_PROXY: process.env.ALL_PROXY ?? '',
          },
        },
        scenario: {
          steps: [
            { action: 'createRevision', definition },
            { action: 'prepareRun', command: {
              schemaVersion: '1',
              idempotencyKey: 'h5player:phase6:prepare',
              project: { id: 'project:h5player-phase6', rootRealpath: resolvedRepositoryPath, baselineCommit },
              executionConfigs: {
                [testExecutorId]: { executorId: testExecutorId, modelConfigId: 'model:claude-primary', writeScope: testNode.writeScope.map(String) },
                [implExecutorId]: { executorId: implExecutorId, modelConfigId: 'model:codex-primary', writeScope: implNode.writeScope.map(String) },
              },
              inputs, context: [], securityPolicyId: 'security:h5player-phase6',
              gateDefinitions: buildGateDefinitions(expectedRed),
              bootstrapDefinitions, bootstrapDefinitionId: 'bootstrap:h5player-phase6',
            } },
          ],
        },
      });

      const runId = stringField(
        record(preparedEvidence.control, 'preparedEvidence.control'),
        'activeRunId',
        'preparedEvidence.control',
      );
      const store = new SqliteRunStore(join(runtimeDir, 'runtime.sqlite'));
      const prepared = await store.getRun(runId);
      expect(prepared).toBeDefined();
      const preparedSnapshot = record(prepared!.snapshot, 'prepared.snapshot');
      expect(preparedSnapshot.bootstrapDefinitionId).toBe('bootstrap:h5player-phase6');
      expect(preparedSnapshot.bootstrapDefinitions).toStrictEqual(bootstrapDefinitions);

      const evidence = await runRealElectronScenario({
        productionRuntime: {
          runtimeRoot: runtimeDir,
          environment: {
            PATH: process.env.PATH ?? '',
            HTTP_PROXY: process.env.HTTP_PROXY ?? '',
            HTTPS_PROXY: process.env.HTTPS_PROXY ?? '',
            ALL_PROXY: process.env.ALL_PROXY ?? '',
          },
        },
        scenario: {
          steps: [
            { action: 'adoptRun', runId },
            { action: 'startRun' },
            { action: 'refreshRunDetail' },
            { action: 'exportMarkdown' },
          ],
        },
      });
      expect(evidence).toMatchObject({
        runtime: { production: true, sqlitePersisted: true },
        results: { runDetail: { visible: true }, exportResult: { visible: true, relativePath: 'report.md' } },
      });
      const stored = await store.getRun(runId);
      expect(stored).toBeDefined();
      expect(record(stored!.state, 'stored.state').status).toBe('Completed');
    } finally {
      await rm(runtimeDir, { recursive: true, force: true });

      const after = await captureCheckout(resolvedRepositoryPath);
      expect(after).toStrictEqual(before);
    }
  }, 7_200_000);
});
