import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  AtomicArtifactStore,
  SqliteRunStore,
} from '../../packages/adapters/src/index.js';

const openedStores: Array<{ close(): void }> = [];
const require = createRequire(import.meta.url);

afterEach(() => {
  for (const store of openedStores.splice(0)) store.close();
});

async function sessionStoreFixture(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
  openedStores.push(store);
  store.initialize();
  await store.createRun({
    commandId: 'command:create-session-run',
    runId: 'run-1',
    snapshot: { schemaVersion: '1', id: 'snapshot-1' },
    state: { status: 'Running' },
    audit: { sequence: 1, type: 'RunPrepared' },
  });
  const session = {
    runId: 'run-1',
    executorId: 'executor:test',
    generation: 1,
    // Legacy field retained only for backward-compatible read assertions;
    // the required stable session identity is baseIdentityHash below.
    basePromptHash: `sha256:${'a'.repeat(64)}`,
    baseIdentityHash: `sha256:${'f'.repeat(64)}`,
    contextManifestHash: `sha256:${'b'.repeat(64)}`,
    lastSeenRecordSequence: 7,
    lastSeenHead: '1'.repeat(40),
  };
  return { session, store };
}

describe('M1.1 SQLite RunStore integration', () => {
  test('commits current state and append-only audit together and rolls both back together', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-store-'));
    const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
    openedStores.push(store);
    store.initialize();
    await store.createRun({
      commandId: 'command:create-1',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Preparing' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });

    await expect(store.transition({
      commandId: 'command:transition-1',
      runId: 'run-1',
      expectedVersion: 0,
      nextState: { status: 'Running' },
      // Duplicate sequence must make the complete transaction fail.
      audit: { sequence: 1, type: 'RunStarted' },
    })).rejects.toThrow(/audit|unique|constraint/i);

    expect(await store.getRun('run-1')).toMatchObject({
      version: 0,
      state: { status: 'Preparing' },
      audit: [{ sequence: 1, type: 'RunPrepared' }],
    });
  });

  test('is command-idempotent and permits exactly one winner for the same CAS version', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-cas-'));
    const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
    openedStores.push(store);
    store.initialize();
    await store.createRun({
      commandId: 'command:create-1',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Preparing' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });

    const command = {
      commandId: 'command:transition-1',
      runId: 'run-1',
      expectedVersion: 0,
      nextState: { status: 'Running' },
      audit: { sequence: 2, type: 'RunStarted' },
    };
    const first = await store.transition(command);
    expect(await store.transition(structuredClone(command))).toEqual(first);

    const competitors = await Promise.allSettled([
      store.transition({
        commandId: 'command:compete-a',
        runId: 'run-1',
        expectedVersion: 1,
        nextState: { status: 'Finalizing' },
        audit: { sequence: 3, type: 'FinalizingStarted' },
      }),
      store.transition({
        commandId: 'command:compete-b',
        runId: 'run-1',
        expectedVersion: 1,
        nextState: { status: 'Interrupted' },
        audit: { sequence: 4, type: 'RunInterrupted' },
      }),
    ]);

    expect(competitors.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(competitors.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    expect((await store.getRun('run-1'))?.version).toBe(2);
  });

  test('uses canonical command identity rather than caller object key insertion order', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-canonical-'));
    const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
    openedStores.push(store);
    store.initialize();
    const first = await store.createRun({
      commandId: 'command:create-canonical',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Preparing', detail: 'same' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });
    const replayed = await store.createRun({
      commandId: 'command:create-canonical',
      runId: 'run-1',
      snapshot: { id: 'snapshot-1', schemaVersion: '1' },
      state: { detail: 'same', status: 'Preparing' },
      audit: { type: 'RunPrepared', sequence: 1 },
    });

    expect(replayed).toEqual(first);
  });

  test('enforces CAS across two database connections', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-cross-connection-'));
    const databasePath = join(directory, 'runs.sqlite');
    const firstStore = new SqliteRunStore(databasePath);
    const secondStore = new SqliteRunStore(databasePath);
    openedStores.push(firstStore, secondStore);
    firstStore.initialize();
    secondStore.initialize();
    await firstStore.createRun({
      commandId: 'command:create-1',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Preparing' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });

    const results = await Promise.allSettled([
      firstStore.transition({
        commandId: 'command:cross-a',
        runId: 'run-1',
        expectedVersion: 0,
        nextState: { status: 'Running' },
        audit: { sequence: 2, type: 'RunStarted' },
      }),
      secondStore.transition({
        commandId: 'command:cross-b',
        runId: 'run-1',
        expectedVersion: 0,
        nextState: { status: 'Interrupted' },
        audit: { sequence: 3, type: 'RunInterrupted' },
      }),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
  });

  test('enables SQLite foreign-key enforcement on the store connection', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-schema-'));
    const databasePath = join(directory, 'runs.sqlite');
    const store = new SqliteRunStore(databasePath);
    openedStores.push(store);
    const metadata = store.initialize();

    expect(metadata).toMatchObject({
      foreignKeys: true,
    });
  });

  test('records monotonic migration version/checksum metadata', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-migrations-'));
    const databasePath = join(directory, 'runs.sqlite');
    const store = new SqliteRunStore(databasePath);
    openedStores.push(store);
    const metadata = store.initialize();

    expect.soft(metadata).toMatchObject({
      migrationVersion: 1,
    });
    expect.soft(metadata?.migrationChecksum)
      .toMatch(/^sha256:[0-9a-f]{64}$/u);

    store.close();
    openedStores.splice(openedStores.indexOf(store), 1);
    const BetterSqlite3 = require('better-sqlite3') as new (path: string) => {
      prepare(sql: string): { get(): unknown };
      close(): void;
    };
    const database = new BetterSqlite3(databasePath);
    try {
      expect(database.prepare(
        'SELECT version, checksum FROM schema_metadata ORDER BY version DESC LIMIT 1',
      ).get()).toMatchObject({
        version: 1,
        checksum: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      });
    } finally {
      database.close();
    }
  });

  test('rejects a migration checksum mismatch without partially changing metadata', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-migration-mismatch-'));
    const databasePath = join(directory, 'runs.sqlite');
    const BetterSqlite3 = require('better-sqlite3') as new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): {
        get(): unknown;
        run(...parameters: unknown[]): unknown;
      };
      close(): void;
    };
    const database = new BetterSqlite3(databasePath);
    database.exec(
      'CREATE TABLE schema_metadata(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)',
    );
    database.prepare(
      'INSERT INTO schema_metadata(version, checksum) VALUES (?, ?)',
    ).run(1, `sha256:${'f'.repeat(64)}`);
    database.close();

    const store = new SqliteRunStore(databasePath);
    openedStores.push(store);
    expect(() => store.initialize()).toThrow(/migration|checksum|mismatch/i);

    const inspected = new BetterSqlite3(databasePath);
    try {
      expect(inspected.prepare(
        'SELECT version, checksum FROM schema_metadata',
      ).get()).toEqual({
        version: 1,
        checksum: `sha256:${'f'.repeat(64)}`,
      });
    } finally {
      inspected.close();
    }
  });

  test('rejects a database schema newer than the running application', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-run-migration-newer-'));
    const databasePath = join(directory, 'runs.sqlite');
    const BetterSqlite3 = require('better-sqlite3') as new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...parameters: unknown[]): unknown };
      close(): void;
    };
    const database = new BetterSqlite3(databasePath);
    database.exec(
      'CREATE TABLE schema_metadata(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)',
    );
    database.prepare(
      'INSERT INTO schema_metadata(version, checksum) VALUES (?, ?)',
    ).run(999, `sha256:${'a'.repeat(64)}`);
    database.close();

    const store = new SqliteRunStore(databasePath);
    openedStores.push(store);
    expect(() => store.initialize()).toThrow(/newer|version|unsupported/i);
  });

  test('persists the Run + Executor session generation and complete resume cursor', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-session-store-'));
    const databasePath = join(directory, 'runs.sqlite');
    const store = new SqliteRunStore(databasePath);
    store.initialize();
    await store.createRun({
      commandId: 'command:create-session-run',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Running' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      // Legacy field retained only for backward-compatible read assertions;
      // the required stable session identity is baseIdentityHash below.
      basePromptHash: `sha256:${'a'.repeat(64)}`,
      baseIdentityHash: `sha256:${'f'.repeat(64)}`,
      contextManifestHash: `sha256:${'b'.repeat(64)}`,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    await store.saveSession({
      commandId: 'command:session-1',
      expectedGeneration: 0,
      session,
    });
    store.close();

    const reopened = new SqliteRunStore(databasePath);
    openedStores.push(reopened);
    reopened.initialize();
    expect(await reopened.getSession('run-1', 'executor:test')).toEqual(session);
  });

  test('session idempotency key rejects different canonical content', async () => {
    const { session, store } = await sessionStoreFixture('m1-session-command-');
    await store.saveSession({
      commandId: 'command:session-1',
      expectedGeneration: 0,
      session,
    });
    await expect(store.saveSession({
      commandId: 'command:session-1',
      expectedGeneration: 0,
      session: { ...session, lastSeenRecordSequence: 8 },
    })).rejects.toThrow(/idempotency|conflict/i);
  });

  test('session generation must advance continuously', async () => {
    const { session, store } = await sessionStoreFixture('m1-session-generation-');
    await store.saveSession({
      commandId: 'command:session-1',
      expectedGeneration: 0,
      session,
    });
    await expect(store.saveSession({
      commandId: 'command:session-jump',
      expectedGeneration: 1,
      session: { ...session, generation: 3 },
    })).rejects.toThrow(/generation|continuous|sequence/i);
  });

  test('persists and restores baseIdentityHash and lastSeenHead unchanged across a store restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm1-session-base-identity-'));
    const databasePath = join(directory, 'runs.sqlite');
    const store = new SqliteRunStore(databasePath);
    store.initialize();
    await store.createRun({
      commandId: 'command:create-base-identity-run',
      runId: 'run-1',
      snapshot: { schemaVersion: '1', id: 'snapshot-1' },
      state: { status: 'Running' },
      audit: { sequence: 1, type: 'RunPrepared' },
    });
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      baseIdentityHash: `sha256:${'a'.repeat(64)}`,
      contextManifestHash: `sha256:${'b'.repeat(64)}`,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    await store.saveSession({
      commandId: 'command:session-base-identity',
      expectedGeneration: 0,
      session,
    });
    store.close();

    const reopened = new SqliteRunStore(databasePath);
    openedStores.push(reopened);
    reopened.initialize();
    expect(await reopened.getSession('run-1', 'executor:test')).toEqual(session);
  });

  test('rejects saving a session without a stable baseIdentityHash', async () => {
    const { session, store } = await sessionStoreFixture('m1-session-missing-base-identity-');
    const withoutBaseIdentity = structuredClone(session) as
      Partial<typeof session>;
    delete withoutBaseIdentity.baseIdentityHash;
    await expect(store.saveSession({
      commandId: 'command:session-missing-base-identity',
      expectedGeneration: 0,
      session: withoutBaseIdentity,
    })).rejects.toThrow(/baseIdentityHash|base identity|schema/i);
  });

  test('session row requires an owning run through a foreign key', async () => {
    const { session, store } = await sessionStoreFixture('m1-session-foreign-key-');
    await expect(store.saveSession({
      commandId: 'command:session-orphan',
      expectedGeneration: 0,
      session: { ...session, runId: 'run-missing' },
    })).rejects.toThrow(/foreign|run|owner/i);
  });
});

describe('M1.1 atomic artifact integration', () => {
  test('publishes one hash-addressed file and enforces run ownership on reads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'm1-artifacts-'));
    const store = new AtomicArtifactStore(root);
    const content = Buffer.from('M1 artifact evidence\n');
    const reference = await store.write({
      runId: 'run-1',
      artifactId: 'artifact:attempt-output',
      content,
    });

    const digest = createHash('sha256').update(content).digest('hex');
    expect(reference).toMatchObject({
      schemaVersion: '1',
      id: 'artifact:attempt-output',
      contentHash: `sha256:${digest}`,
      sizeBytes: content.byteLength,
      ownerRunId: 'run-1',
    });
    expect(await readFile(reference.path)).toEqual(content);
    await expect(store.getMetadata({
      runId: 'run-1',
      artifactId: 'artifact:attempt-output',
    })).resolves.toEqual(reference);
    await expect(store.getMetadata({
      runId: 'run-1',
      artifactId: 'artifact:missing',
    })).resolves.toBeUndefined();
    expect((await readdir(join(root, 'run-1'), { recursive: true }))
      .some((name) => name.endsWith('.partial'))).toBe(false);
    await expect(store.read({
      runId: 'run-2',
      reference,
    })).rejects.toThrow(/owner|ownership|run/i);
  });

  test('does not overwrite an existing artifact ID with different bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'm1-artifact-conflict-'));
    const store = new AtomicArtifactStore(root);
    await store.write({
      runId: 'run-1',
      artifactId: 'artifact:same-id',
      content: Buffer.from('first'),
    });
    await expect(store.write({
      runId: 'run-1',
      artifactId: 'artifact:same-id',
      content: Buffer.from('different'),
    })).rejects.toThrow(/conflict|hash|exists/i);
  });

  test.each([
    { runId: '../escaped-run', artifactId: 'artifact:safe' },
    { runId: '/absolute-run', artifactId: 'artifact:safe' },
    { runId: 'run/with-separator', artifactId: 'artifact:safe' },
    { runId: 'run\\with-separator', artifactId: 'artifact:safe' },
    { runId: 'run-safe', artifactId: '../escaped-artifact' },
    { runId: 'run-safe', artifactId: '/absolute-artifact' },
    { runId: 'run-safe', artifactId: 'artifact/with-separator' },
    { runId: 'run-safe', artifactId: 'artifact\\with-separator' },
  ])('rejects unsafe artifact ownership segments: $runId / $artifactId', async (identity) => {
    const root = await mkdtemp(join(tmpdir(), 'm1-artifact-paths-'));
    const store = new AtomicArtifactStore(root);
    await expect(store.write({
      ...identity,
      content: Buffer.from('must not escape'),
    })).rejects.toThrow(/invalid|unsafe|path|segment/i);
  });

  test('rejects a symlink even when owner, size, and hash match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'm1-artifact-symlink-'));
    const store = new AtomicArtifactStore(root);
    const outside = join(root, 'outside.bin');
    const content = Buffer.from('forged evidence');
    await writeFile(outside, content);
    const valid = await store.write({
      runId: 'run-1',
      artifactId: 'artifact:valid',
      content,
    });
    const symlinkPath = join(root, 'run-1', 'forged.artifact');
    await symlink(outside, symlinkPath);

    await expect(store.read({
      runId: 'run-1',
      reference: { ...valid, id: 'artifact:forged', path: symlinkPath },
    })).rejects.toThrow(/symlink|managed|reference|regular/i);
  });

  test('rejects a caller-forged path outside the managed run directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'm1-artifact-forged-path-'));
    const store = new AtomicArtifactStore(root);
    const outside = join(root, 'outside.bin');
    const content = Buffer.from('forged evidence');
    await writeFile(outside, content);
    const valid = await store.write({
      runId: 'run-1',
      artifactId: 'artifact:valid',
      content,
    });

    await expect(store.read({
      runId: 'run-1',
      reference: { ...valid, path: outside },
    })).rejects.toThrow(/path|managed|ownership/i);
  });
});
