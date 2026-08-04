import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import * as adapters from '../../packages/adapters/src/index.js';

interface RevisionStore {
  readonly initialize: () => unknown;
  readonly close: () => void;
  readonly createAtomically: (input: {
    readonly idempotencyKey: string;
    readonly revision: Readonly<Record<string, unknown>>;
  }) => Promise<Readonly<Record<string, unknown>>>;
  readonly getById: (
    id: string,
  ) => Promise<Readonly<Record<string, unknown>> | undefined>;
  readonly getByHash: (
    hash: string,
  ) => Promise<Readonly<Record<string, unknown>> | undefined>;
}

type RevisionStoreConstructor = new (databasePath: string) => RevisionStore;

const SqliteDefinitionRevisionStore = (adapters as unknown as {
  readonly SqliteDefinitionRevisionStore: RevisionStoreConstructor;
}).SqliteDefinitionRevisionStore;

const roots: string[] = [];

async function databasePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'm4-definition-store-'));
  roots.push(root);
  return join(root, 'runtime.sqlite');
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(
    async (root) => rm(root, { recursive: true, force: true }),
  ));
});

function revision(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    schemaVersion: '1',
    id: 'revision:sqlite:1',
    contentHash: `sha256:${'a'.repeat(64)}`,
    createdAt: '2026-07-24T09:10:11.012Z',
    nodes: [{ id: 'test', type: 'agent' }],
    linearOrder: ['test'],
    nextNodeById: { test: null },
    collaborationByRequester: {},
    ...overrides,
  };
}

describe('M4 production SqliteDefinitionRevisionStore', () => {
  test('atomically saves and idempotently replays the same revision', async () => {
    const path = await databasePath();
    const store = new SqliteDefinitionRevisionStore(path);
    store.initialize();
    try {
      const command = {
        idempotencyKey: 'definition:create:1',
        revision: revision(),
      };
      const created = await store.createAtomically(command);
      const replayed = await store.createAtomically(structuredClone(command));

      expect(created).toEqual(command.revision);
      expect(replayed).toEqual(created);
      expect(replayed).not.toBe(created);
    } finally {
      store.close();
    }
  });

  test('atomically reuses an immutable revision for the same content hash', async () => {
    const path = await databasePath();
    const store = new SqliteDefinitionRevisionStore(path);
    store.initialize();
    try {
      const created = await store.createAtomically({
        idempotencyKey: 'definition:create:1',
        revision: revision(),
      });
      const reused = await store.createAtomically({
        idempotencyKey: 'definition:create:2',
        revision: revision({
          id: 'revision:sqlite:2',
          createdAt: '2026-08-03T09:10:11.012Z',
        }),
      });

      expect(reused).toEqual(created);
      expect(await store.getById('revision:sqlite:2')).toBeUndefined();
      expect(await store.getByHash(String(created.contentHash))).toEqual(created);
    } finally {
      store.close();
    }
  });

  test('reads immutable clones by both revision ID and content hash', async () => {
    const path = await databasePath();
    const store = new SqliteDefinitionRevisionStore(path);
    store.initialize();
    try {
      const created = await store.createAtomically({
        idempotencyKey: 'definition:create:1',
        revision: revision(),
      });
      const byId = await store.getById(String(created.id));
      const byHash = await store.getByHash(String(created.contentHash));

      expect(byId).toEqual(created);
      expect(byHash).toEqual(created);
      expect(byId).not.toBe(byHash);
      (byId?.nodes as Array<{ id: string }>)[0]!.id = 'mutated';
      expect(await store.getById(String(created.id))).toEqual(created);
    } finally {
      store.close();
    }
  });

  test('rejects conflicting idempotency content without changing stored history', async () => {
    const path = await databasePath();
    const store = new SqliteDefinitionRevisionStore(path);
    store.initialize();
    try {
      const original = revision();
      await store.createAtomically({
        idempotencyKey: 'definition:create:1',
        revision: original,
      });
      await expect(store.createAtomically({
        idempotencyKey: 'definition:create:1',
        revision: revision({
          id: 'revision:sqlite:2',
          contentHash: `sha256:${'b'.repeat(64)}`,
        }),
      })).rejects.toThrow(/idempot|conflict/i);
      expect(await store.getById(String(original.id))).toEqual(original);
      expect(await store.getByHash(String(original.contentHash))).toEqual(original);
    } finally {
      store.close();
    }
  });

  test('persists revisions and idempotency claims across process-style reopen', async () => {
    const path = await databasePath();
    const command = {
      idempotencyKey: 'definition:create:restart',
      revision: revision(),
    };
    const first = new SqliteDefinitionRevisionStore(path);
    first.initialize();
    await first.createAtomically(command);
    first.close();

    const reopened = new SqliteDefinitionRevisionStore(path);
    reopened.initialize();
    try {
      expect(await reopened.getById(String(command.revision.id)))
        .toEqual(command.revision);
      expect(await reopened.getByHash(String(command.revision.contentHash)))
        .toEqual(command.revision);
      expect(await reopened.createAtomically(structuredClone(command)))
        .toEqual(command.revision);
    } finally {
      reopened.close();
    }
  });
});
