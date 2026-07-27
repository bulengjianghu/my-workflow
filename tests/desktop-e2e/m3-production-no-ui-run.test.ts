import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { SqliteRunStore } from '../../packages/adapters/src/index.js';
import { createRunCommandService } from '../../packages/application/src/index.js';

const stores: SqliteRunStore[] = [];
const digest = (character: string): string => `sha256:${character.repeat(64)}`;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe('M3 production composition without UI', () => {
  test('drives a frozen one-node run through the production command factory to RunResult', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'm3-production-no-ui-'));
    const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
    stores.push(store);
    store.initialize();
    const finalHead = '2'.repeat(40);
    await store.createRun({
      commandId: 'command:prepare:production-e2e',
      runId: 'run:production-e2e',
      snapshot: {
        schemaVersion: '1',
        id: 'snapshot:production-e2e',
        definitionRevisionId: 'revision:production-e2e',
        definitionContentHash: digest('a'),
        definition: {
          id: 'revision:production-e2e',
          contentHash: digest('a'),
          linearOrder: ['test'],
          nextNodeById: { test: null },
          collaborationByRequester: {},
          nodes: [{
            id: 'test',
            type: 'agent',
            executorId: 'executor:test',
            gateIds: ['gate:unit'],
            writeScope: ['packages/**/tests/**'],
          }],
        },
        workspace: {
          branch: 'my-workflow/run-production-e2e',
          worktreeRealpath: join(directory, 'worktree'),
          baselineCommit: '1'.repeat(40),
        },
        utilityOwnerId: 'utility:e2e',
      },
      state: {
        status: 'Running',
        currentNodeId: 'test',
        activeActivationId: 'activation:test:1',
        activeCollaborationFrame: null,
        collaborationRounds: {},
        pendingEffect: null,
      },
      audit: {
        sequence: 1,
        type: 'AttemptCreated',
        activation: {
          id: 'activation:test:1',
          nodeId: 'test',
          role: 'mainline',
          cause: 'flow_start',
          status: 'active',
        },
        attempt: {
          id: 'attempt:test:1',
          activationId: 'activation:test:1',
          number: 1,
          status: 'running',
        },
      },
    });

    const executedKinds: string[] = [];
    const effectExecutor = {
      execute: vi.fn(async (input: Readonly<Record<string, unknown>>) => {
        const effect = input.effect as Readonly<Record<string, unknown>>;
        const kind = String(effect.kind);
        executedKinds.push(kind);
        const effectId = String(effect.id);
        if (kind === 'start_process') {
          return {
            schemaVersion: '1',
            effectId,
            kind,
            process: {
              exitCode: 0,
              signal: null,
              timedOut: false,
              cancelled: false,
            },
            outcome: {
              schemaVersion: '1',
              type: 'completed',
              output: { summary: 'production RED established', data: {} },
            },
          };
        }
        if (kind === 'delivery') {
          return {
            schemaVersion: '1',
            effectId,
            kind,
            activationId: 'activation:test:1',
            commit: finalHead,
            changed: true,
          };
        }
        if (kind === 'gate') {
          return {
            schemaVersion: '1',
            effectId,
            kind,
            gateResult: {
              schemaVersion: '1',
              gateId: 'gate:unit',
              effectId,
              definitionContentHash: digest('a'),
              commit: finalHead,
              status: 'passed',
              exitCode: 0,
              signal: null,
              timedOut: false,
              startedAt: '2026-07-24T06:00:00.000Z',
              finishedAt: '2026-07-24T06:00:01.000Z',
              evidence: [],
            },
          };
        }
        if (kind === 'finalize') {
          return {
            schemaVersion: '1',
            effectId,
            kind,
            runResult: {
              schemaVersion: '1',
              id: 'result:production-e2e',
              runId: 'run:production-e2e',
              status: 'Completed',
              branch: 'my-workflow/run-production-e2e',
              finalHead,
              commits: [{ kind: 'delivery', commit: finalHead }],
              changeSummary: { filesChanged: 1, insertions: 1, deletions: 0 },
              evidenceRefs: [],
            },
          };
        }
        throw new Error(`unexpected production effect: ${kind}`);
      }),
    };

    // This is the production composition root exercised by the future Utility
    // process. The test deliberately does not call scheduler, delivery, gate or
    // finalization helpers itself.
    const service = createRunCommandService({
      runStore: store,
      effectExecutor,
      clock: () => new Date('2026-07-24T06:00:00.000Z'),
      idGenerator: (() => {
        let next = 0;
        return () => `effect:production-e2e:${++next}`;
      })(),
      utilityOwnerId: 'utility:e2e',
      leaseTtlMs: 30_000,
    });

    const result = await service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:production-e2e',
      runId: 'run:production-e2e',
      utilityOwnerId: 'utility:e2e',
    });
    const persisted = await store.getRun('run:production-e2e');

    expect(result).toMatchObject({
      runId: 'run:production-e2e',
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
        runId: 'run:production-e2e',
        status: 'Completed',
        finalHead,
      },
    });
    expect(executedKinds).toEqual([
      'start_process',
      'delivery',
      'gate',
      'finalize',
    ]);

    const replay = await service.startRun({
      schemaVersion: '1',
      idempotencyKey: 'command:start:production-e2e',
      runId: 'run:production-e2e',
      utilityOwnerId: 'utility:e2e',
    });
    expect(replay).toEqual(result);
    expect(effectExecutor.execute).toHaveBeenCalledTimes(4);
  });
});
