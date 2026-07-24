import type { GateResult } from '@my-workflow/contracts';
import { gateResultSchema } from '@my-workflow/contracts';

type Classification = 'RED' | 'GREEN' | 'SKIP';

interface BaselineDefinition {
  readonly name: 'clean' | 'wip';
  readonly commit: string;
  readonly expectation: Classification;
  readonly expectedExitCodes: readonly number[];
  readonly requiredArtifactIds: readonly string[];
  readonly effectId: string;
}

interface GateExecutionFact {
  readonly gateResult: GateResult;
  readonly executionCwd: string;
  readonly verifiedCommit: string;
}

type GateResultWithExecutionFacts = GateResult & {
  readonly validationWorktreeRealpath: string;
};

function executionFact(
  value: GateExecutionFact | GateResultWithExecutionFacts,
): GateExecutionFact {
  if ('gateResult' in value) return value;
  return {
    gateResult: value,
    executionCwd: value.validationWorktreeRealpath,
    verifiedCommit: value.commit,
  };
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
    readonly gate: Readonly<Record<string, unknown>> & {
      readonly id: string;
    };
    readonly baselines: readonly BaselineDefinition[];
  },
): Promise<{
  readonly passed: boolean;
  readonly observations: readonly {
    readonly name: 'clean' | 'wip';
    readonly classification: Classification;
    readonly expected: Classification;
    readonly matched: boolean;
    readonly commit: string;
    readonly evidence: GateResult['evidence'];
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
    }));
    const result = gateResultSchema.parse(fact.gateResult);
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
      expected: baseline.expectation,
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
