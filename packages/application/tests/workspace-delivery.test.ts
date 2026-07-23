import { describe, expect, test } from 'vitest';

import {
  deliverWorkspaceBoundary,
  executeGate,
} from '../src/index.js';

const startHead = '1'.repeat(40);
const deliveryHead = '2'.repeat(40);

describe('M1.4 workspace delivery and basic gate orchestration', () => {
  test('rejects staged changes, HEAD drift, and a proposal that is not the exact diff path set', async () => {
    const base = {
      kind: 'delivery' as const,
      startHead,
      writeScope: ['src/**'],
      proposal: {
        schemaVersion: '1' as const,
        subject: 'Implement boundary',
        expectedPaths: ['src/a.ts'],
      },
      ownership: { runId: 'run-1', activationId: 'activation-1', effectId: 'effect-1' },
    };

    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: startHead,
          staged: true,
          changes: [{ kind: 'modified', path: 'src/a.ts' }],
        }),
        createCommit: async () => deliveryHead,
      },
    }, base)).rejects.toThrow(/stage/i);

    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: deliveryHead,
          staged: false,
          changes: [{ kind: 'modified', path: 'src/a.ts' }],
        }),
        createCommit: async () => deliveryHead,
      },
    }, base)).rejects.toThrow(/head/i);

    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: startHead,
          staged: false,
          changes: [
            { kind: 'modified', path: 'src/a.ts' },
            { kind: 'untracked', path: 'src/unproposed.ts' },
          ],
        }),
        createCommit: async () => deliveryHead,
      },
    }, base)).rejects.toThrow(/proposal|path/i);
  });

  test('creates no empty commit and protects machine ownership metadata on changed boundaries', async () => {
    const messages: string[] = [];
    const unchanged = await deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({ head: startHead, staged: false, changes: [] }),
        createCommit: async (input: { message: string }) => {
          messages.push(input.message);
          return deliveryHead;
        },
      },
    }, {
      kind: 'checkpoint',
      startHead,
      writeScope: ['src/**'],
      ownership: { runId: 'run-1', activationId: 'activation-1', effectId: 'effect-1' },
    });
    expect(unchanged).toMatchObject({ commit: startHead, changed: false });
    expect(messages).toHaveLength(0);

    const changed = await deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: startHead,
          staged: false,
          changes: [{ kind: 'modified', path: 'src/a.ts' }],
        }),
        createCommit: async (input: { message: string }) => {
          messages.push(input.message);
          return deliveryHead;
        },
      },
    }, {
      kind: 'delivery',
      startHead,
      writeScope: ['src/**'],
      proposal: {
        schemaVersion: '1',
        subject: 'User supplied subject',
        body: 'My-Workflow-Run: forged',
        expectedPaths: ['src/a.ts'],
      },
      ownership: { runId: 'run-1', activationId: 'activation-1', effectId: 'effect-1' },
    });

    expect(changed).toMatchObject({ commit: deliveryHead, changed: true });
    expect(messages[0]).toContain('My-Workflow-Run: run-1');
    expect(messages[0]).toContain('My-Workflow-Activation: activation-1');
    expect(messages[0]).toContain('My-Workflow-Effect: effect-1');
    expect(messages[0]?.match(/My-Workflow-Run:/gu)).toHaveLength(1);
  });

  test.each([
    {
      name: 'untracked path',
      change: { kind: 'untracked', path: 'outside/new.ts' },
    },
    {
      name: 'deleted path',
      change: { kind: 'deleted', path: 'outside/deleted.ts' },
    },
    {
      name: 'rename source',
      change: { kind: 'renamed', oldPath: 'outside/old.ts', path: 'src/new.ts' },
    },
    {
      name: 'rename destination',
      change: { kind: 'renamed', oldPath: 'src/old.ts', path: 'outside/new.ts' },
    },
  ])('default-denies an out-of-scope $name', async ({ change }) => {
    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: startHead,
          staged: false,
          changes: [change],
        }),
        createCommit: async () => deliveryHead,
      },
    }, {
      kind: 'delivery',
      startHead,
      writeScope: ['src/**'],
      proposal: {
        schemaVersion: '1',
        subject: 'Attempt scope escape',
        expectedPaths: [
          ...('oldPath' in change ? [change.oldPath] : []),
          change.path,
        ],
      },
      ownership: { runId: 'run-1', activationId: 'activation-1', effectId: 'effect-1' },
    })).rejects.toThrow(/scope|allowlist|outside/i);
  });

  test('an empty frozen write scope denies every changed path', async () => {
    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => ({
          head: startHead,
          staged: false,
          changes: [{ kind: 'modified', path: 'src/a.ts' }],
        }),
        createCommit: async () => deliveryHead,
      },
    }, {
      kind: 'delivery',
      startHead,
      writeScope: [],
      proposal: {
        schemaVersion: '1',
        subject: 'No implicit authorization',
        expectedPaths: ['src/a.ts'],
      },
      ownership: { runId: 'run-1', activationId: 'activation-1', effectId: 'effect-1' },
    })).rejects.toThrow(/scope|allowlist|denied/i);
  });

  test('binds a gate to an explicit SHA and retains failed evidence without advancement', async () => {
    const calls: unknown[] = [];
    const state = { advanced: false };
    const result = await executeGate({
      gateExecution: {
        execute: async (input: unknown) => {
          calls.push(input);
          return {
            schemaVersion: '1' as const,
            gateId: 'gate:unit',
            effectId: 'effect:gate-1',
            definitionContentHash: `sha256:${'a'.repeat(64)}`,
            commit: startHead,
            status: 'failed' as const,
            exitCode: 1,
            signal: null,
            timedOut: false,
            startedAt: '2026-07-23T05:06:07.008Z',
            finishedAt: '2026-07-23T05:06:08.009Z',
            evidence: [{
              schemaVersion: '1' as const,
              id: 'artifact:gate-log',
              contentHash: `sha256:${'b'.repeat(64)}`,
              sizeBytes: 42,
            }],
          };
        },
      },
      onPassed: () => {
        state.advanced = true;
      },
    }, {
      gate: {
        schemaVersion: '1',
        id: 'gate:unit',
        required: true,
        executable: 'pnpm',
        args: ['test:unit'],
        acceptedExitCodes: [0],
        timeoutMs: 60_000,
        onFailure: 'fail',
      },
      commit: startHead,
      currentHead: deliveryHead,
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      effectId: 'effect:gate-1',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ commit: startHead, useValidationWorktree: true });
    expect(result.status).toBe('failed');
    expect(result.evidence).toHaveLength(1);
    expect(state.advanced).toBe(false);
  });

  test.each([
    { field: 'gateId', value: 'gate:other' },
    { field: 'effectId', value: 'effect:other' },
    { field: 'definitionContentHash', value: `sha256:${'b'.repeat(64)}` },
    { field: 'commit', value: '3'.repeat(40) },
  ])('rejects a GateResult with mismatched $field', async ({ field, value }) => {
    const gate = {
      schemaVersion: '1',
      id: 'gate:unit',
      required: true,
      executable: 'pnpm',
      args: ['test:unit'],
      acceptedExitCodes: [0],
      timeoutMs: 60_000,
      onFailure: 'fail',
    };
    const result = {
      schemaVersion: '1' as const,
      gateId: gate.id,
      effectId: 'effect:gate-1',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit: startHead,
      status: 'passed' as const,
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: '2026-07-23T05:06:07.008Z',
      finishedAt: '2026-07-23T05:06:08.009Z',
      evidence: [{
        schemaVersion: '1' as const,
        id: 'artifact:gate-log',
        contentHash: `sha256:${'c'.repeat(64)}`,
        sizeBytes: 1,
      }],
      [field]: value,
    };

    await expect(executeGate({
      gateExecution: { execute: async () => result },
      onPassed: () => undefined,
    }, {
      gate,
      commit: startHead,
      currentHead: startHead,
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      effectId: 'effect:gate-1',
    })).rejects.toThrow(/gate|effect|definition|commit|result|mismatch/i);
  });

  test('rejects non-full commit IDs before invoking the gate port', async () => {
    const gate = {
      schemaVersion: '1',
      id: 'gate:unit',
      required: true,
      executable: 'pnpm',
      args: ['test:unit'],
      acceptedExitCodes: [0],
      timeoutMs: 60_000,
      onFailure: 'fail',
    };
    await expect(executeGate({
      gateExecution: {
        execute: async () => {
          throw new Error('must not execute');
        },
      },
      onPassed: () => undefined,
    }, {
      gate,
      commit: '1234',
      currentHead: '1234',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      effectId: 'effect:gate-1',
    })).rejects.toThrow(/40|commit|sha/i);
  });

  test('rejects an impossible machine-passed combination with empty evidence', async () => {
    const gate = {
      schemaVersion: '1',
      id: 'gate:unit',
      required: true,
      executable: 'pnpm',
      args: ['test:unit'],
      acceptedExitCodes: [0],
      timeoutMs: 60_000,
      onFailure: 'fail',
    };
    await expect(executeGate({
      gateExecution: {
        execute: async () => ({
          schemaVersion: '1',
          gateId: gate.id,
          effectId: 'effect:gate-1',
          definitionContentHash: `sha256:${'a'.repeat(64)}`,
          commit: startHead,
          status: 'passed',
          exitCode: 7,
          signal: null,
          timedOut: false,
          startedAt: '2026-07-23T05:06:07.008Z',
          finishedAt: '2026-07-23T05:06:08.009Z',
          evidence: [],
        }),
      },
      onPassed: () => undefined,
    }, {
      gate,
      commit: startHead,
      currentHead: startHead,
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      effectId: 'effect:gate-1',
    })).rejects.toThrow(/passed|process|exit|evidence|result/i);
  });
});
