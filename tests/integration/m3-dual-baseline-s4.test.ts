import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, test } from 'vitest';

import { executeDualBaselineGate } from '../../packages/application/src/index.js';

const definitionContentHash = `sha256:${'a'.repeat(64)}`;
const runWorktreeRealpath = '/run/workspace';
const validationWorktreeRealpath = '/validation/worktree';

const expectedRedFixturePath = resolve(
  __dirname,
  '../scenarios/h5player-phase6/expected-red.json',
);

interface ExpectedRedLedgerEntry {
  readonly failingTests: readonly { readonly fullName: string }[];
}

interface ExpectedRedFixture {
  readonly totals: { readonly redCount: number };
  readonly ledger: readonly ExpectedRedLedgerEntry[];
}

const expectedRedFixture = JSON.parse(
  await readFile(expectedRedFixturePath, 'utf8'),
) as ExpectedRedFixture;

const expectedRedFullNames = expectedRedFixture.ledger.flatMap(
  (entry) => entry.failingTests.map(({ fullName }) => fullName),
);

interface TestExpectation {
  readonly outcome: 'green' | 'red';
  readonly failingTestIds: readonly string[];
  readonly allowedSkips: readonly { readonly id: string; readonly reason: string }[];
}

const allowedSkipFixture = { id: 'skip:flaky-known', reason: 'known-flaky, tracked in ISSUE-123' };

function fullCommit(seed: string): string {
  return seed.repeat(40).slice(0, 40);
}

function artifactRef(id: string) {
  return {
    schemaVersion: '1' as const,
    id,
    contentHash: `sha256:${'c'.repeat(64)}`,
    sizeBytes: 256,
  };
}

function passedGateResult(input: {
  readonly gateId: string;
  readonly effectId: string;
  readonly commit: string;
  readonly artifactId: string;
}) {
  return {
    schemaVersion: '1' as const,
    gateId: input.gateId,
    effectId: input.effectId,
    definitionContentHash,
    commit: input.commit,
    status: 'passed' as const,
    exitCode: 0,
    signal: null,
    timedOut: false,
    startedAt: '2026-07-29T00:00:00.000Z',
    finishedAt: '2026-07-29T00:00:01.000Z',
    evidence: [{
      schemaVersion: '1' as const,
      id: input.artifactId,
      contentHash: `sha256:${'b'.repeat(64)}`,
      sizeBytes: 128,
    }],
  };
}

function failedGateResult(input: {
  readonly gateId: string;
  readonly effectId: string;
  readonly commit: string;
  readonly artifactId: string;
}) {
  return {
    ...passedGateResult(input),
    status: 'failed' as const,
    exitCode: 1,
  };
}

function fixture(options: {
  readonly gateId: string;
  readonly cleanCommit: string;
  readonly wipCommit: string;
  readonly cleanOutcome: 'green' | 'red';
  readonly wipOutcome: 'green' | 'red';
  readonly expectedCurrentHead: string;
}) {
  const executionOrder: string[] = [];
  const executionCwds: string[] = [];
  let onPassedCalls = 0;

  const dependencies = {
    workspace: { currentHead: async () => options.expectedCurrentHead },
    gateExecution: {
      execute: async (input: Readonly<Record<string, unknown>>) => {
        const name = input.commit === options.cleanCommit ? 'clean' : 'wip';
        executionOrder.push(name);
        executionCwds.push(validationWorktreeRealpath);
        const outcome = name === 'clean' ? options.cleanOutcome : options.wipOutcome;
        const artifactId = `artifact:${name}-report`;
        const gateResult = outcome === 'green'
          ? passedGateResult({
            gateId: options.gateId,
            effectId: input.effectId as string,
            commit: input.commit as string,
            artifactId,
          })
          : failedGateResult({
            gateId: options.gateId,
            effectId: input.effectId as string,
            commit: input.commit as string,
            artifactId,
          });
        return {
          gateResult,
          executionCwd: validationWorktreeRealpath,
          verifiedCommit: input.commit,
          // `test_result` is the machine outcomeKind for a completed run; green/red
          // is derived from failingTestIds, not a separate outcomeKind.
          testReport: {
            outcomeKind: 'test_result' as const,
            failingTestIds: outcome === 'red' ? expectedRedFullNames : [],
            actualSkips: outcome === 'green' ? [allowedSkipFixture] : [],
            reportArtifact: artifactRef(artifactId),
          },
        };
      },
    },
    onPassed: () => {
      onPassedCalls += 1;
    },
  } as unknown as Parameters<typeof executeDualBaselineGate>[0];

  return {
    dependencies,
    executionOrder,
    executionCwds,
    getOnPassedCalls: () => onPassedCalls,
  };
}

interface BaselineOverride {
  readonly exitCode?: number | null;
  readonly status?: 'passed' | 'failed';
  readonly signal?: string | null;
  readonly timedOut?: boolean;
  readonly executionCwd?: string;
  readonly outcomeKind?: 'test_result' | 'crash';
  readonly failingTestIds?: readonly string[];
  readonly actualSkips?: readonly { readonly id: string; readonly reason: string }[];
  readonly includeEvidence?: boolean;
  readonly includeTestReport?: boolean;
  readonly includeReportArtifact?: boolean;
}

function buildBaselineFact(input: {
  readonly name: 'clean' | 'wip';
  readonly gateId: string;
  readonly effectId: string;
  readonly commit: string;
  readonly baseOutcome: 'green' | 'red';
  readonly override?: BaselineOverride;
}) {
  const artifactId = `artifact:${input.name}-report`;
  const override = input.override ?? {};
  const status = override.status
    ?? (input.baseOutcome === 'green' ? 'passed' as const : 'failed' as const);
  const exitCode = 'exitCode' in override
    ? override.exitCode
    : (input.baseOutcome === 'green' ? 0 : 1);
  const gateResult = {
    schemaVersion: '1' as const,
    gateId: input.gateId,
    effectId: input.effectId,
    definitionContentHash,
    commit: input.commit,
    status,
    exitCode: exitCode ?? null,
    signal: override.signal ?? null,
    timedOut: override.timedOut ?? false,
    startedAt: '2026-07-29T00:00:00.000Z',
    finishedAt: '2026-07-29T00:00:01.000Z',
    evidence: (override.includeEvidence ?? true)
      ? [{
        schemaVersion: '1' as const,
        id: artifactId,
        contentHash: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 128,
      }]
      : [],
  };
  const defaultFailingTestIds = input.baseOutcome === 'red' ? expectedRedFullNames : [];
  const defaultSkips = input.baseOutcome === 'green' ? [allowedSkipFixture] : [];
  const testReport = (override.includeTestReport ?? true)
    ? {
      outcomeKind: override.outcomeKind ?? 'test_result' as const,
      failingTestIds: override.failingTestIds ?? defaultFailingTestIds,
      actualSkips: override.actualSkips ?? defaultSkips,
      ...((override.includeReportArtifact ?? true)
        ? { reportArtifact: artifactRef(artifactId) }
        : {}),
    }
    : undefined;
  return {
    gateResult,
    executionCwd: override.executionCwd ?? validationWorktreeRealpath,
    verifiedCommit: input.commit,
    ...(testReport === undefined ? {} : { testReport }),
  };
}

interface NegativeCase {
  readonly label: string;
  readonly cleanOverride?: BaselineOverride;
  readonly wipOverride?: BaselineOverride;
  readonly forbiddenSkipIds?: readonly string[];
}

function negativeScenario(options: {
  readonly gateId: string;
  readonly cleanCommit: string;
  readonly wipCommit: string;
  readonly expectedCurrentHead: string;
  readonly cleanOverride?: BaselineOverride;
  readonly wipOverride?: BaselineOverride;
  readonly forbiddenSkipIds?: readonly string[];
}) {
  let onPassedCalls = 0;

  const dependencies = {
    workspace: { currentHead: async () => options.expectedCurrentHead },
    gateExecution: {
      execute: async (input: Readonly<Record<string, unknown>>) => {
        const name = input.commit === options.cleanCommit ? 'clean' : 'wip';
        return buildBaselineFact({
          name,
          gateId: options.gateId,
          effectId: input.effectId as string,
          commit: input.commit as string,
          baseOutcome: name === 'clean' ? 'green' : 'red',
          override: name === 'clean' ? options.cleanOverride : options.wipOverride,
        });
      },
    },
    onPassed: () => {
      onPassedCalls += 1;
    },
  } as unknown as Parameters<typeof executeDualBaselineGate>[0];

  const command = {
    runId: 'run-s4-negative',
    runWorktreeRealpath,
    expectedCurrentHead: options.expectedCurrentHead,
    definitionContentHash,
    gate: {
      id: options.gateId,
      forbiddenSkipIds: options.forbiddenSkipIds ?? ['skip:unexpected'],
    },
    baselines: [
      {
        name: 'clean',
        commit: options.cleanCommit,
        expectation: { outcome: 'green', failingTestIds: [], allowedSkips: [allowedSkipFixture] },
        expectedExitCodes: [0],
        requiredArtifactIds: ['artifact:clean-report'],
        effectId: 'effect-clean-negative',
      },
      {
        name: 'wip',
        commit: options.wipCommit,
        expectation: {
          outcome: 'red',
          failingTestIds: expectedRedFullNames,
          allowedSkips: [],
        },
        expectedExitCodes: [1],
        requiredArtifactIds: ['artifact:wip-report'],
        effectId: 'effect-wip-negative',
      },
      // Same boundary cast as the happy-path fixtures above: baseline.expectation
      // targets the structured TestExpectation contract, not yet mirrored in
      // production.
    ] as unknown[],
  } as unknown as Parameters<typeof executeDualBaselineGate>[1];

  return { dependencies, command, getOnPassedCalls: () => onPassedCalls };
}

async function executeScenario(options: {
  readonly gateId: string;
  readonly cleanCommit: string;
  readonly wipCommit: string;
  readonly expectedCurrentHead: string;
  readonly cleanOverride?: BaselineOverride;
  readonly wipOverride?: BaselineOverride;
  readonly forbiddenSkipIds?: readonly string[];
}) {
  const { dependencies, command, getOnPassedCalls } = negativeScenario(options);

  let passed = false;
  let rejected = false;
  try {
    const result = await executeDualBaselineGate(dependencies, command);
    passed = result.passed;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    rejected = true;
  }

  return { passed, rejected, onPassedCalls: getOnPassedCalls() };
}

const negativeCases: readonly NegativeCase[] = [
  {
    label: 'wip 失败ID多1',
    wipOverride: { failingTestIds: [...expectedRedFullNames, 'extra:phantom-id'] },
  },
  {
    label: 'wip 失败ID少1',
    wipOverride: { failingTestIds: expectedRedFullNames.slice(1) },
  },
  {
    label: 'wip 失败ID改名',
    wipOverride: {
      failingTestIds: [
        ...expectedRedFullNames.slice(1),
        'renamed test case that never existed in the ledger',
      ],
    },
  },
  {
    label: 'wip 失败ID重复',
    wipOverride: {
      failingTestIds: [...expectedRedFullNames, expectedRedFullNames[0] as string],
    },
  },
  {
    label: 'wip outcomeKind crash',
    wipOverride: { outcomeKind: 'crash', signal: 'SIGKILL', exitCode: null },
  },
  {
    label: '缺少 testReport',
    wipOverride: { includeTestReport: false, includeEvidence: false },
  },
  {
    label: '缺少 reportArtifact',
    wipOverride: { includeReportArtifact: false, includeEvidence: false },
  },
  {
    label: 'wip 超时 timedOut',
    wipOverride: { timedOut: true },
  },
  {
    label: '执行cwd错误',
    wipOverride: { executionCwd: runWorktreeRealpath },
  },
  {
    label: '未登记的skip',
    cleanOverride: { actualSkips: [{ id: 'skip:unregistered', reason: 'not tracked anywhere' }] },
  },
  {
    label: '相同ID但reason不匹配',
    cleanOverride: {
      actualSkips: [{ id: allowedSkipFixture.id, reason: 'reason-does-not-match-ledger' }],
    },
  },
  {
    label: 'forbidden skip S3E被阻断',
    cleanOverride: { actualSkips: [{ id: 'skip:S3E', reason: 'blocked scenario S3E' }] },
    forbiddenSkipIds: ['skip:unexpected', 'skip:S3E'],
  },
  {
    label: 'forbidden skip S7被阻断',
    cleanOverride: { actualSkips: [{ id: 'skip:S7', reason: 'blocked scenario S7' }] },
    forbiddenSkipIds: ['skip:unexpected', 'skip:S7'],
  },
];

describe('m3 dual-baseline gate structured RED expectation (S4) - 负例', () => {
  test.each(negativeCases)('S4负例: $label 应 passed=false 或 reject', async (testCase) => {
    const expectedCurrentHead = fullCommit('7');
    const cleanCommit = fullCommit('8');
    const wipCommit = fullCommit('9');

    const control = await executeScenario({
      gateId: 'gate:s4-negative',
      cleanCommit,
      wipCommit,
      expectedCurrentHead,
      forbiddenSkipIds: testCase.forbiddenSkipIds,
    });
    expect(control.rejected).toBe(false);
    expect(control.passed).toBe(true);
    expect(control.onPassedCalls).toBe(1);

    const mutated = await executeScenario({
      gateId: 'gate:s4-negative',
      cleanCommit,
      wipCommit,
      expectedCurrentHead,
      cleanOverride: testCase.cleanOverride,
      wipOverride: testCase.wipOverride,
      forbiddenSkipIds: testCase.forbiddenSkipIds,
    });
    expect(mutated.rejected || mutated.passed === false).toBe(true);
    expect(mutated.onPassedCalls).toBe(0);
  });
});

describe('m3 dual-baseline gate structured RED expectation (S4)', () => {
  test('fixture: expected-red.json ledger freezes exactly 49 fullName ids', () => {
    expect(expectedRedFullNames).toHaveLength(49);
    expect(expectedRedFullNames.length).toBe(expectedRedFixture.totals.redCount);
  });

  test('Test: clean结构化report GREEN且wip report精确49 RED应 passed', async () => {
    const expectedCurrentHead = fullCommit('1');
    const cleanCommit = fullCommit('2');
    const wipCommit = fullCommit('3');
    const gateId = 'gate:unit-tests';

    const { dependencies, executionOrder, executionCwds, getOnPassedCalls } = fixture({
      gateId,
      cleanCommit,
      wipCommit,
      cleanOutcome: 'green',
      wipOutcome: 'red',
      expectedCurrentHead,
    });

    const cleanExpectation: TestExpectation = {
      outcome: 'green',
      failingTestIds: [],
      allowedSkips: [allowedSkipFixture],
    };
    const wipExpectation: TestExpectation = {
      outcome: 'red',
      failingTestIds: expectedRedFullNames,
      allowedSkips: [],
    };

    const command = {
      runId: 'run-s4-test',
      runWorktreeRealpath,
      expectedCurrentHead,
      definitionContentHash,
      gate: {
        id: gateId,
        forbiddenSkipIds: ['skip:unexpected'],
      },
      baselines: [
        {
          name: 'clean',
          commit: cleanCommit,
          expectation: cleanExpectation,
          expectedExitCodes: [0],
          requiredArtifactIds: ['artifact:clean-report'],
          effectId: 'effect-clean-test',
        },
        {
          name: 'wip',
          commit: wipCommit,
          expectation: wipExpectation,
          expectedExitCodes: [1],
          requiredArtifactIds: ['artifact:wip-report'],
          effectId: 'effect-wip-test',
        },
      ],
      // The production `executeDualBaselineGate` signature has not yet been
      // upgraded to the structured TestExpectation/testReport contract this
      // suite targets (baseline.expectation is still a bare Classification
      // string); this cast marks that boundary until the signature catches up.
    } as unknown as Parameters<typeof executeDualBaselineGate>[1];

    const result = await executeDualBaselineGate(dependencies, command);

    expect(executionOrder).toEqual(['clean', 'wip']);
    expect(executionCwds.every((cwd) => cwd === validationWorktreeRealpath)).toBe(true);
    expect(getOnPassedCalls()).toBe(1);
    expect(result.passed).toBe(true);

    const cleanObservation = result.observations.find(({ name }) => name === 'clean') as
      unknown as {
        readonly actualFailingTestIds: readonly string[];
        readonly actualSkips: readonly { readonly id: string; readonly reason: string }[];
        readonly commit: string;
      };
    const wipObservation = result.observations.find(({ name }) => name === 'wip') as
      unknown as {
        readonly actualFailingTestIds: readonly string[];
        readonly actualSkips: readonly { readonly id: string; readonly reason: string }[];
        readonly commit: string;
      };

    expect(cleanObservation.actualFailingTestIds).toEqual([]);
    expect(cleanObservation.actualSkips).toEqual([allowedSkipFixture]);
    expect(cleanObservation.commit).toBe(cleanCommit);
    expect(wipObservation.actualFailingTestIds).toEqual(expectedRedFullNames);
    expect(wipObservation.actualSkips).toEqual([]);
    expect(wipObservation.commit).toBe(wipCommit);
    expect(await dependencies.workspace.currentHead()).toBe(expectedCurrentHead);
  });

  test('Impl: clean精确49 RED且wip GREEN应 passed', async () => {
    const expectedCurrentHead = fullCommit('4');
    const cleanCommit = fullCommit('5');
    const wipCommit = fullCommit('6');
    const gateId = 'gate:impl-unit-tests';

    const { dependencies, executionOrder, executionCwds, getOnPassedCalls } = fixture({
      gateId,
      cleanCommit,
      wipCommit,
      cleanOutcome: 'red',
      wipOutcome: 'green',
      expectedCurrentHead,
    });

    const cleanExpectation: TestExpectation = {
      outcome: 'red',
      failingTestIds: expectedRedFullNames,
      allowedSkips: [],
    };
    const wipExpectation: TestExpectation = {
      outcome: 'green',
      failingTestIds: [],
      allowedSkips: [allowedSkipFixture],
    };

    const command = {
      runId: 'run-s4-impl',
      runWorktreeRealpath,
      expectedCurrentHead,
      definitionContentHash,
      gate: {
        id: gateId,
        forbiddenSkipIds: ['skip:unexpected'],
      },
      baselines: [
        {
          name: 'clean',
          commit: cleanCommit,
          expectation: cleanExpectation,
          expectedExitCodes: [1],
          requiredArtifactIds: ['artifact:clean-report'],
          effectId: 'effect-clean-impl',
        },
        {
          name: 'wip',
          commit: wipCommit,
          expectation: wipExpectation,
          expectedExitCodes: [0],
          requiredArtifactIds: ['artifact:wip-report'],
          effectId: 'effect-wip-impl',
        },
      ],
      // Same boundary cast as above: baseline.expectation targets the
      // structured TestExpectation contract, not yet mirrored in production.
    } as unknown as Parameters<typeof executeDualBaselineGate>[1];

    const result = await executeDualBaselineGate(dependencies, command);

    expect(executionOrder).toEqual(['clean', 'wip']);
    expect(executionCwds.every((cwd) => cwd === validationWorktreeRealpath)).toBe(true);
    expect(getOnPassedCalls()).toBe(1);
    expect(result.passed).toBe(true);

    const cleanObservation = result.observations.find(({ name }) => name === 'clean') as
      unknown as {
        readonly actualFailingTestIds: readonly string[];
        readonly actualSkips: readonly { readonly id: string; readonly reason: string }[];
        readonly commit: string;
      };
    const wipObservation = result.observations.find(({ name }) => name === 'wip') as
      unknown as {
        readonly actualFailingTestIds: readonly string[];
        readonly actualSkips: readonly { readonly id: string; readonly reason: string }[];
        readonly commit: string;
      };

    expect(cleanObservation.actualFailingTestIds).toEqual(expectedRedFullNames);
    expect(cleanObservation.actualSkips).toEqual([]);
    expect(cleanObservation.commit).toBe(cleanCommit);
    expect(wipObservation.actualFailingTestIds).toEqual([]);
    expect(wipObservation.actualSkips).toEqual([allowedSkipFixture]);
    expect(wipObservation.commit).toBe(wipCommit);
    expect(await dependencies.workspace.currentHead()).toBe(expectedCurrentHead);
  });
});
