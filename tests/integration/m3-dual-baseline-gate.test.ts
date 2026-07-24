import { describe, expect, test, vi } from 'vitest';

import { executeDualBaselineGate } from '../../packages/application/src/index.js';

const cleanCommit = '1'.repeat(40);
const wipCommit = '2'.repeat(40);
const definitionContentHash = `sha256:${'a'.repeat(64)}`;

type Classification = 'RED' | 'GREEN' | 'SKIP';

function resultFor(input: Readonly<Record<string, unknown>>, options?: {
  readonly classification?: Classification;
  readonly cwd?: string;
  readonly verifiedCommit?: string;
  readonly timedOut?: boolean;
  readonly evidence?: readonly string[];
}) {
  const classification = options?.classification
    ?? (input.commit === cleanCommit ? 'RED' : 'GREEN');
  const exitCode = classification === 'RED' ? 1 : classification === 'SKIP' ? 77 : 0;
  const commit = String(input.commit);
  const effectId = String(input.effectId);
  const gate = input.gate as { readonly id: string };
  return {
    gateResult: {
      schemaVersion: '1' as const,
      gateId: gate.id,
      effectId,
      definitionContentHash,
      commit,
      status: options?.timedOut
        ? 'failed' as const
        : classification === 'RED' ? 'failed' as const : 'passed' as const,
      exitCode: options?.timedOut ? null : exitCode,
      signal: options?.timedOut ? 'SIGTERM' : null,
      timedOut: options?.timedOut ?? false,
      startedAt: '2026-07-24T01:02:03.004Z',
      finishedAt: '2026-07-24T01:02:04.005Z',
      evidence: (options?.evidence ?? [`artifact:${effectId}:stdout`]).map((id) => ({
        schemaVersion: '1' as const,
        id,
        contentHash: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 12,
      })),
    },
    executionCwd: options?.cwd ?? `/managed/validation/${effectId}`,
    verifiedCommit: options?.verifiedCommit ?? commit,
  };
}

function command(options?: {
  readonly cleanExpected?: Classification;
  readonly wipExpected?: Classification;
}) {
  return {
    runId: 'run:m3-gate',
    runWorktreeRealpath: '/managed/run-m3',
    expectedCurrentHead: wipCommit,
    definitionContentHash,
    gate: {
      schemaVersion: '1' as const,
      id: 'gate:test',
      required: true,
      executable: 'pnpm',
      args: ['test:unit'],
      acceptedExitCodes: [0, 77],
      timeoutMs: 60_000,
      onFailure: 'fail' as const,
    },
    baselines: [
      {
        name: 'clean' as const,
        commit: cleanCommit,
        expectation: options?.cleanExpected ?? 'RED' as const,
        expectedExitCodes: options?.cleanExpected === 'SKIP' ? [77] : [1],
        requiredArtifactIds: ['artifact:effect:gate-clean:stdout'],
        effectId: 'effect:gate-clean',
      },
      {
        name: 'wip' as const,
        commit: wipCommit,
        expectation: options?.wipExpected ?? 'GREEN' as const,
        expectedExitCodes: options?.wipExpected === 'SKIP' ? [77] : [0],
        requiredArtifactIds: ['artifact:effect:gate-wip:stdout'],
        effectId: 'effect:gate-wip',
      },
    ],
  };
}

describe('M3.2 dual-baseline gate integration', () => {
  test('binds clean RED and WIP GREEN to their exact SHAs in isolated validation cwd', async () => {
    const calls: Array<Readonly<Record<string, unknown>>> = [];
    const onPassed = vi.fn();
    const output = await executeDualBaselineGate({
      workspace: { currentHead: async () => wipCommit },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) => {
          calls.push(input);
          return resultFor(input);
        },
      },
      onPassed,
    }, command());

    expect(calls.map(({ commit }) => commit)).toEqual([cleanCommit, wipCommit]);
    expect(calls.every(({ useValidationWorktree }) => useValidationWorktree === true))
      .toBe(true);
    expect(output).toMatchObject({
      passed: true,
      observations: [
        { name: 'clean', classification: 'RED', commit: cleanCommit },
        { name: 'wip', classification: 'GREEN', commit: wipCommit },
      ],
    });
    expect(onPassed).toHaveBeenCalledOnce();
  });

  test('mechanically accepts an explicitly expected SKIP exit without treating it as GREEN', async () => {
    const skipCommand = command({ cleanExpected: 'RED', wipExpected: 'SKIP' });
    const output = await executeDualBaselineGate({
      workspace: { currentHead: async () => wipCommit },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) =>
          resultFor(input, {
            classification: input.commit === cleanCommit ? 'RED' : 'SKIP',
          }),
      },
      onPassed: vi.fn(),
    }, skipCommand);

    expect(output).toMatchObject({
      passed: true,
      observations: [
        { classification: 'RED' },
        { classification: 'SKIP' },
      ],
    });
  });

  test.each([
    {
      name: 'wrong cwd',
      corrupt: (input: Readonly<Record<string, unknown>>) =>
        resultFor(input, { cwd: '/managed/run-m3' }),
      message: /cwd|validation worktree/i,
    },
    {
      name: 'timeout',
      corrupt: (input: Readonly<Record<string, unknown>>) =>
        resultFor(input, { timedOut: true }),
      message: /timeout|timed out/i,
    },
    {
      name: 'missing artifact',
      corrupt: (input: Readonly<Record<string, unknown>>) =>
        resultFor(input, { evidence: [] }),
      message: /artifact|evidence/i,
    },
    {
      name: 'verified SHA drift',
      corrupt: (input: Readonly<Record<string, unknown>>) =>
        resultFor(input, { verifiedCommit: cleanCommit }),
      message: /sha|commit|drift/i,
    },
  ])('rejects $name and never marks the required gate complete', async ({ corrupt, message }) => {
    const onPassed = vi.fn();
    let call = 0;
    await expect(executeDualBaselineGate({
      workspace: { currentHead: async () => wipCommit },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) => {
          call += 1;
          return call === 2 ? corrupt(input) : resultFor(input);
        },
      },
      onPassed,
    }, command())).rejects.toThrow(message);
    expect(onPassed).not.toHaveBeenCalled();
  });

  test('rejects run HEAD drift before or during the pair and does not advance', async () => {
    const onPassed = vi.fn();
    const observedHeads = [wipCommit, '3'.repeat(40)];
    await expect(executeDualBaselineGate({
      workspace: {
        currentHead: async () => observedHeads.shift() ?? '3'.repeat(40),
      },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) => resultFor(input),
      },
      onPassed,
    }, command())).rejects.toThrow(/head|drift/i);
    expect(onPassed).not.toHaveBeenCalled();
  });

  test('retains both results but does not advance when a required expectation mismatches', async () => {
    const onPassed = vi.fn();
    const output = await executeDualBaselineGate({
      workspace: { currentHead: async () => wipCommit },
      gateExecution: {
        execute: async (input: Readonly<Record<string, unknown>>) =>
          resultFor(input, {
            classification: input.commit === cleanCommit ? 'GREEN' : 'GREEN',
          }),
      },
      onPassed,
    }, command());

    expect(output).toMatchObject({
      passed: false,
      observations: [
        { name: 'clean', classification: 'GREEN', expected: 'RED', matched: false },
        { name: 'wip', classification: 'GREEN', expected: 'GREEN', matched: true },
      ],
    });
    expect(onPassed).not.toHaveBeenCalled();
  });
});
