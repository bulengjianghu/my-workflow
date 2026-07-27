import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { SqliteRunStore } from '../../packages/adapters/src/index.js';

const openedStores: SqliteRunStore[] = [];
const digest = (character: string): string => `sha256:${character.repeat(64)}`;

afterEach(() => {
  for (const store of openedStores.splice(0)) store.close();
});

async function storeFixture(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const databasePath = join(directory, 'runs.sqlite');
  const store = new SqliteRunStore(databasePath);
  openedStores.push(store);
  store.initialize();
  await store.createRun({
    commandId: `command:create:${prefix}`,
    runId: 'run:orchestration',
    snapshot: {
      schemaVersion: '1',
      id: 'snapshot:orchestration',
      definitionContentHash: digest('a'),
    },
    state: {
      status: 'Running',
      currentNodeId: 'test',
      activeActivationId: 'activation:test:1',
      activeCollaborationFrame: null,
      pendingEffect: null,
    },
    audit: { sequence: 1, type: 'RunStarted' },
  });
  return { databasePath, store };
}

function startIntent() {
  return {
    schemaVersion: '1' as const,
    id: 'effect:start:test:1',
    kind: 'start_process' as const,
    intentHash: digest('b'),
    createdAtSequence: 2,
  };
}

describe('M3 orchestration SQLite fact transactions', () => {
  test('atomically persists state, audit and effect intent/result around an external effect', async () => {
    const { store } = await storeFixture('m3-orchestration-effect-');
    const intent = startIntent();

    await store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 0,
      nextState: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: 'activation:test:1',
        activeCollaborationFrame: null,
        pendingEffect: intent,
      },
      audit: {
        sequence: 2,
        type: 'EffectIntentRecorded',
        effectId: intent.id,
      },
      effectIntent: intent,
    });

    expect(await store.getRun('run:orchestration')).toMatchObject({
      version: 1,
      state: { pendingEffect: intent },
      audit: [
        { sequence: 1, type: 'RunStarted' },
        { sequence: 2, type: 'EffectIntentRecorded', effectId: intent.id },
      ],
      effects: [{ intent, result: null }],
    });

    const result = {
      schemaVersion: '1' as const,
      effectId: intent.id,
      kind: intent.kind,
      status: 'completed' as const,
      process: { exitCode: 0, signal: null },
    };
    await store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 1,
      nextState: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: 'activation:test:1',
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      audit: {
        sequence: 3,
        type: 'EffectResultRecorded',
        effectId: intent.id,
      },
      effectResult: result,
    });

    expect(await store.getRun('run:orchestration')).toMatchObject({
      version: 2,
      state: { pendingEffect: null },
      audit: [
        { sequence: 1, type: 'RunStarted' },
        { sequence: 2, type: 'EffectIntentRecorded', effectId: intent.id },
        { sequence: 3, type: 'EffectResultRecorded', effectId: intent.id },
      ],
      effects: [{ intent, result }],
    });
  });

  test('rolls effect result, state and version back together when audit append fails', async () => {
    const { store } = await storeFixture('m3-orchestration-rollback-');
    const intent = startIntent();
    await store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 0,
      nextState: { status: 'Running', pendingEffect: intent },
      audit: { sequence: 2, type: 'EffectIntentRecorded', effectId: intent.id },
      effectIntent: intent,
    });

    await expect(store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 1,
      nextState: { status: 'Running', pendingEffect: null },
      // Duplicate sequence forces a transaction rollback.
      audit: { sequence: 2, type: 'EffectResultRecorded', effectId: intent.id },
      effectResult: {
        schemaVersion: '1',
        effectId: intent.id,
        kind: intent.kind,
        status: 'completed',
      },
    })).rejects.toThrow(/audit|unique|constraint/i);

    expect(await store.getRun('run:orchestration')).toMatchObject({
      version: 1,
      state: { pendingEffect: intent },
      effects: [{ intent, result: null }],
    });
  });

  test('persists RunResult in the same final transition as terminal state and audit', async () => {
    const { store } = await storeFixture('m3-orchestration-finalize-');
    const runResult = {
      schemaVersion: '1' as const,
      id: 'result:orchestration',
      runId: 'run:orchestration',
      status: 'Completed' as const,
      branch: 'my-workflow/run-orchestration',
      finalHead: '1'.repeat(40),
      commits: [],
      changeSummary: { filesChanged: 0, insertions: 0, deletions: 0 },
      evidenceRefs: [],
    };

    await store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 0,
      nextState: {
        status: 'Completed',
        activeActivationId: null,
        activeCollaborationFrame: null,
        pendingEffect: null,
      },
      audit: { sequence: 2, type: 'RunFinalized', runResultId: runResult.id },
      runResult,
    });

    expect(await store.getRun('run:orchestration')).toMatchObject({
      version: 1,
      state: { status: 'Completed' },
      runResult,
      audit: [
        { sequence: 1, type: 'RunStarted' },
        { sequence: 2, type: 'RunFinalized', runResultId: runResult.id },
      ],
    });
  });
});

describe('M3 orchestration SQLite lease and recovery', () => {
  test('permits one writer, supports owner renewal, and permits one takeover after expiry', async () => {
    const { databasePath, store: first } = await storeFixture(
      'm3-orchestration-lease-',
    );
    const second = new SqliteRunStore(databasePath);
    openedStores.push(second);
    second.initialize();
    const acquiredAt = '2026-07-24T06:00:00.000Z';
    const expiresAt = '2026-07-24T06:00:30.000Z';

    const competitors = await Promise.all([
      first.acquireRunLease({
        runId: 'run:orchestration',
        ownerId: 'utility:first',
        acquiredAt,
        expiresAt,
      }),
      second.acquireRunLease({
        runId: 'run:orchestration',
        ownerId: 'utility:second',
        acquiredAt,
        expiresAt,
      }),
    ]);
    expect(competitors.filter(({ acquired }) => acquired)).toHaveLength(1);

    const winner = competitors[0]!.acquired
      ? { store: first, ownerId: 'utility:first' }
      : { store: second, ownerId: 'utility:second' };
    await expect(winner.store.renewRunLease({
      runId: 'run:orchestration',
      ownerId: winner.ownerId,
      expectedExpiresAt: expiresAt,
      renewedAt: '2026-07-24T06:00:20.000Z',
      expiresAt: '2026-07-24T06:00:50.000Z',
    })).resolves.toMatchObject({ renewed: true });

    const takeover = await Promise.all([
      first.acquireRunLease({
        runId: 'run:orchestration',
        ownerId: 'utility:takeover-a',
        acquiredAt: '2026-07-24T06:01:00.000Z',
        expiresAt: '2026-07-24T06:01:30.000Z',
      }),
      second.acquireRunLease({
        runId: 'run:orchestration',
        ownerId: 'utility:takeover-b',
        acquiredAt: '2026-07-24T06:01:00.000Z',
        expiresAt: '2026-07-24T06:01:30.000Z',
      }),
    ]);
    expect(takeover.filter(({ acquired }) => acquired)).toHaveLength(1);
  });

  test('lists a pending effect after process restart without treating it as completed', async () => {
    const { databasePath, store } = await storeFixture(
      'm3-orchestration-recovery-',
    );
    const intent = startIntent();
    await store.commitEffectTransition({
      runId: 'run:orchestration',
      expectedVersion: 0,
      nextState: { status: 'Running', pendingEffect: intent },
      audit: { sequence: 2, type: 'EffectIntentRecorded', effectId: intent.id },
      effectIntent: intent,
    });
    store.close();
    openedStores.splice(openedStores.indexOf(store), 1);

    const reopened = new SqliteRunStore(databasePath);
    openedStores.push(reopened);
    reopened.initialize();

    await expect(reopened.listRecoverableRuns({
      now: '2026-07-24T07:00:00.000Z',
    })).resolves.toEqual([
      expect.objectContaining({
        runId: 'run:orchestration',
        state: expect.objectContaining({ pendingEffect: intent }),
        effects: [expect.objectContaining({ intent, result: null })],
      }),
    ]);
  });
});
