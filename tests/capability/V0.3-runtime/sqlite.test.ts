import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, test } from 'vitest';

import {
  commandPath,
  minimalEnvironment,
  parseJsonLines,
  runProcess,
  writeArtifact,
} from '../_helpers/process.js';

const runtimeChild = fileURLToPath(new URL('./_fixtures/runtime-child.mjs', import.meta.url));
const adapterManifest = resolve('packages/adapters/package.json');
const rootRequire = createRequire(import.meta.url);
const packagedElectron = resolve(
  'apps/desktop/out/my-workflow-darwin-arm64/my-workflow.app/Contents/MacOS/my-workflow',
);

interface SqliteFact {
  readonly [key: string]: unknown;
}

function singleFact(result: Buffer): SqliteFact {
  const facts = parseJsonLines(result);
  expect(facts).toHaveLength(1);
  return facts[0] as SqliteFact;
}

describe.sequential('V0.3 selected SQLite driver', () => {
  beforeAll(async () => {
    const pnpmExecutable = await commandPath('pnpm');
    const restored = await runProcess(
      pnpmExecutable,
      ['--filter', '@my-workflow/adapters', 'rebuild', 'better-sqlite3'],
      { cwd: process.cwd(), env: minimalEnvironment(), timeoutMs: 120_000 },
    );
    expect(restored.exitCode, restored.stderr.toString('utf8')).toBe(0);
  }, 120_000);

  test('supports committed transactions and rollback', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'v0-sqlite-basic-'));
    const result = await runProcess(
      process.execPath,
      [runtimeChild, 'sqlite-basic', adapterManifest, join(directory, 'run.sqlite')],
      { env: minimalEnvironment() },
    );
    expect(result.exitCode, result.stderr.toString('utf8')).toBe(0);
    const fact = singleFact(result.stdout);
    expect(fact.rollbackObserved).toBe(true);
    expect(fact.count).toBe(1);
    expect(fact.integrity).toBe('ok');
    expect(fact.sqliteVersion).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  test('exposes a bounded single-writer concurrency conflict and succeeds after release', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'v0-sqlite-busy-'));
    const result = await runProcess(
      process.execPath,
      [runtimeChild, 'sqlite-busy', adapterManifest, join(directory, 'run.sqlite')],
      { env: minimalEnvironment() },
    );
    expect(result.exitCode, result.stderr.toString('utf8')).toBe(0);
    const fact = singleFact(result.stdout);
    expect(fact.busyCode).toBe('SQLITE_BUSY');
    expect(fact.count).toBe(1);
  });

  test('reopens with integrity intact after a committed writer is killed', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'v0-sqlite-crash-'));
    const databasePath = join(directory, 'run.sqlite');
    const crashed = await runProcess(
      process.execPath,
      [runtimeChild, 'sqlite-write-and-die', adapterManifest, databasePath],
      { env: minimalEnvironment() },
    );
    expect(crashed.exitCode).toBeNull();
    expect(crashed.signal).toBe('SIGKILL');

    const inspected = await runProcess(
      process.execPath,
      [runtimeChild, 'sqlite-inspect', adapterManifest, databasePath],
      { env: minimalEnvironment() },
    );
    expect(inspected.exitCode, inspected.stderr.toString('utf8')).toBe(0);
    expect(singleFact(inspected.stdout)).toMatchObject({ count: 1, integrity: 'ok' });
  });

  test('loads the selected native driver under the pinned Electron runtime', async () => {
    const electronVersion = rootRequire('electron/package.json').version as string;
    const rebuildExecutable = resolve('node_modules/.bin/electron-rebuild');
    const pnpmExecutable = await commandPath('pnpm');

    const rebuilt = await runProcess(
      rebuildExecutable,
      ['-f', '-w', 'better-sqlite3', '-v', electronVersion],
      { cwd: process.cwd(), env: minimalEnvironment(), timeoutMs: 120_000 },
    );
    expect(rebuilt.exitCode, rebuilt.stderr.toString('utf8')).toBe(0);

    try {
      const probe = await runProcess(
        packagedElectron,
        [runtimeChild, 'sqlite-probe', adapterManifest],
        {
          cwd: process.cwd(),
          env: minimalEnvironment({ ELECTRON_RUN_AS_NODE: '1' }),
        },
      );
      expect(probe.exitCode, probe.stderr.toString('utf8')).toBe(0);
      expect(singleFact(probe.stdout)).toMatchObject({ electron: electronVersion });
    } finally {
      const restored = await runProcess(
        pnpmExecutable,
        ['--filter', '@my-workflow/adapters', 'rebuild', 'better-sqlite3'],
        { cwd: process.cwd(), env: minimalEnvironment(), timeoutMs: 120_000 },
      );
      expect(restored.exitCode, restored.stderr.toString('utf8')).toBe(0);
    }

    await writeArtifact('V0.3-runtime/sqlite.json', {
      schemaVersion: 1,
      driver: 'better-sqlite3-12.11.1',
      node: process.versions.node,
      electron: electronVersion,
      transactions: true,
      singleWriterBusyFact: true,
      crashReopenIntegrity: true,
      electronRuntimeLoad: true,
      databasePathsPersisted: false,
    });
  }, 120_000);
});
