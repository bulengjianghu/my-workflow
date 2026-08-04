import type { GateResult } from '@my-workflow/contracts';
import { legacyGateResultSchema } from '@my-workflow/contracts';

type Classification = 'RED' | 'GREEN' | 'SKIP';

interface BaselineDefinition {
  readonly name: 'clean' | 'wip';
  readonly commit: string;
  readonly expectation: Classification | {
    readonly outcome: 'green' | 'red';
    readonly failingTestIds: readonly string[];
    readonly allowedSkips: readonly {
      readonly id: string;
      readonly reason: string;
    }[];
  };
  readonly expectedExitCodes: readonly number[];
  readonly requiredArtifactIds: readonly string[];
  readonly effectId: string;
  readonly failingTestIds?: readonly string[];
  readonly allowedSkips?: readonly {
    readonly id: string;
    readonly reason: string;
  }[];
}

interface GateExecutionFact {
  readonly gateResult: GateResult;
  readonly executionCwd: string;
  readonly verifiedCommit: string;
  readonly testReport?: unknown;
}

type GateResultWithExecutionFacts = GateResult & {
  readonly validationWorktreeRealpath: string;
  readonly testReport?: unknown;
};

function executionFact(
  value: GateExecutionFact | GateResultWithExecutionFacts,
): GateExecutionFact {
  if ('gateResult' in value) return value;
  const {
    validationWorktreeRealpath,
    testReport,
    ...gateResult
  } = value;
  return {
    gateResult,
    executionCwd: validationWorktreeRealpath,
    verifiedCommit: value.commit,
    ...(testReport === undefined ? {} : { testReport }),
  };
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : undefined;
}

function skips(value: unknown): { readonly id: string; readonly reason: string }[]
  | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed = value.map((item) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? item as Record<string, unknown>
      : {});
  return parsed.every(({ id, reason }) =>
    typeof id === 'string' && typeof reason === 'string')
    ? parsed as { readonly id: string; readonly reason: string }[]
    : undefined;
}

function exactList(left: readonly string[], right: readonly string[]): boolean {
  return new Set(left).size === left.length
    && new Set(right).size === right.length
    && left.length === right.length
    && left.every((value) => right.includes(value));
}

function exactSkips(
  actual: readonly { readonly id: string; readonly reason: string }[],
  expected: readonly { readonly id: string; readonly reason: string }[],
): boolean {
  const keys = (items: typeof actual) =>
    items.map(({ id, reason }) => `${id}\u0000${reason}`);
  return exactList(keys(actual), keys(expected));
}

function classify(result: GateResult): Classification {
  if (result.exitCode === 77 && result.status === 'passed') return 'SKIP';
  return result.status === 'passed' ? 'GREEN' : 'RED';
}

function ensureFullCommit(commit: string): void {
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error('dual-baseline gate requires full commit SHAs');
  }
}

export async function executeDualBaselineGate(
  dependencies: {
    readonly workspace: { currentHead(): Promise<string> };
    readonly gateExecution: {
      execute(input: Readonly<Record<string, unknown>>): Promise<
        GateExecutionFact | GateResultWithExecutionFacts
      >;
    };
    readonly onPassed: () => void;
  },
  command: {
    readonly runId: string;
    readonly runWorktreeRealpath: string;
    readonly expectedCurrentHead: string;
    readonly definitionContentHash: string;
    readonly validationWorktreeRealpath?: string;
    readonly gate: Readonly<Record<string, unknown>> & {
      readonly id: string;
    };
    readonly baselines: readonly BaselineDefinition[];
    readonly forbiddenSkipIds?: readonly string[];
  },
): Promise<{
  readonly passed: boolean;
  readonly observations: readonly {
    readonly name: 'clean' | 'wip';
    readonly classification: Classification;
    readonly expected: Classification | 'green' | 'red';
    readonly matched: boolean;
    readonly commit: string;
    readonly evidence: GateResult['evidence'];
    readonly actualFailingTestIds?: readonly string[];
    readonly actualSkips?: readonly {
      readonly id: string;
      readonly reason: string;
    }[];
  }[];
}> {
  if (command.baselines.length !== 2) {
    throw new Error('dual-baseline gate requires exactly clean and WIP baselines');
  }
  ensureFullCommit(command.expectedCurrentHead);
  for (const baseline of command.baselines) ensureFullCommit(baseline.commit);
  if (await dependencies.workspace.currentHead() !== command.expectedCurrentHead) {
    throw new Error('run workspace HEAD drift detected before gate execution');
  }

  const observations = [];
  for (const baseline of command.baselines) {
    const fact = executionFact(await dependencies.gateExecution.execute({
      gate: command.gate,
      commit: baseline.commit,
      definitionContentHash: command.definitionContentHash,
      effectId: baseline.effectId,
      runId: command.runId,
      useValidationWorktree: true,
      ...(command.validationWorktreeRealpath === undefined ? {} : {
        validationWorktreeRealpath: command.validationWorktreeRealpath,
      }),
    }));
    const result = legacyGateResultSchema.parse(fact.gateResult);
    if (
      result.gateId !== command.gate.id
      || result.effectId !== baseline.effectId
      || result.definitionContentHash !== command.definitionContentHash
      || result.commit !== baseline.commit
      || fact.verifiedCommit !== baseline.commit
    ) {
      throw new Error('dual-baseline gate commit SHA or identity drift detected');
    }
    if (
      fact.executionCwd === command.runWorktreeRealpath
      || fact.executionCwd.length === 0
    ) {
      throw new Error('gate executed in the wrong cwd instead of its validation worktree');
    }
    if (result.timedOut) {
      throw new Error('dual-baseline gate timed out');
    }
    const structuredExpectation = typeof baseline.expectation === 'object'
      ? baseline.expectation
      : baseline.failingTestIds !== undefined
        ? {
            outcome: baseline.expectation === 'GREEN' ? 'green' as const : 'red' as const,
            failingTestIds: baseline.failingTestIds,
            allowedSkips: baseline.allowedSkips ?? [],
          }
        : undefined;
    const report = fact.testReport;
    if (structuredExpectation !== undefined) {
      if (
        typeof report !== 'object'
        || report === null
        || Array.isArray(report)
      ) {
        throw new Error('structured test report is missing or invalid JSON');
      }
      const reportValue = report as Record<string, unknown>;
      const actualFailingTestIds = stringArray(reportValue.failingTestIds);
      const actualSkips = skips(
        reportValue.actualSkips ?? reportValue.skips,
      );
      const reportArtifact = typeof reportValue.reportArtifact === 'object'
        && reportValue.reportArtifact !== null
        ? reportValue.reportArtifact as Record<string, unknown>
        : undefined;
      if (
        reportValue.outcomeKind !== 'test_result'
        || actualFailingTestIds === undefined
        || actualSkips === undefined
        || typeof reportArtifact?.id !== 'string'
      ) {
        throw new Error('structured test report is incomplete or unclassifiable');
      }
      const evidenceIds = new Set(result.evidence.map(({ id }) => id));
      if (!evidenceIds.has(reportArtifact.id)) {
        throw new Error('structured report artifact is not bound to Gate evidence');
      }
      const forbidden = new Set([
        ...(command.forbiddenSkipIds ?? []),
        ...(Array.isArray(command.gate.forbiddenSkipIds)
          ? command.gate.forbiddenSkipIds.map(String)
          : []),
      ]);
      const expectedOutcome = actualFailingTestIds.length === 0 ? 'green' : 'red';
      const matched = expectedOutcome === structuredExpectation.outcome
        && exactList(
          actualFailingTestIds,
          structuredExpectation.failingTestIds,
        )
        && exactSkips(actualSkips, structuredExpectation.allowedSkips)
        && actualSkips.every(({ id }) => !forbidden.has(id))
        && baseline.expectedExitCodes.includes(result.exitCode as number);
      observations.push({
        name: baseline.name,
        classification: (
          expectedOutcome === 'green' ? 'GREEN' : 'RED'
        ) as Classification,
        expected: structuredExpectation.outcome,
        matched,
        commit: baseline.commit,
        evidence: result.evidence,
        actualFailingTestIds,
        actualSkips,
      });
      if (await dependencies.workspace.currentHead() !== command.expectedCurrentHead) {
        throw new Error('run workspace HEAD drift detected during gate execution');
      }
      continue;
    }
    if (result.signal !== null || result.exitCode === null) {
      throw new Error('dual-baseline gate ended without a classifiable exit code');
    }
    const evidenceIds = new Set(result.evidence.map(({ id }) => id));
    if (
      baseline.requiredArtifactIds.some((artifactId) => !evidenceIds.has(artifactId))
    ) {
      throw new Error('dual-baseline gate is missing required artifact evidence');
    }
    const classification = classify(result);
    observations.push({
      name: baseline.name,
      classification,
      expected: baseline.expectation as Classification,
      matched:
        classification === baseline.expectation
        && baseline.expectedExitCodes.includes(result.exitCode),
      commit: baseline.commit,
      evidence: result.evidence,
    });
    if (await dependencies.workspace.currentHead() !== command.expectedCurrentHead) {
      throw new Error('run workspace HEAD drift detected during gate execution');
    }
  }
  const passed = observations.every(({ matched }) => matched);
  if (passed) dependencies.onPassed();
  return { passed, observations };
}
