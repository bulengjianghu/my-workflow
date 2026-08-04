import { describe, expect, test, vi } from 'vitest';

import * as application from '../src/index.js';

type QueryRunDetail = (
  dependencies: Readonly<Record<string, unknown>>,
  query: { readonly runId: string },
) => Promise<Readonly<Record<string, unknown>>>;

const queryRunDetail = (application as unknown as {
  readonly queryRunDetail: QueryRunDetail;
}).queryRunDetail;

const snapshot = {
  schemaVersion: '1',
  runId: 'run:m4-review',
  definitionRevisionId: 'revision:m4',
  definitionContentHash: `sha256:${'a'.repeat(64)}`,
  project: {
    baselineCommit: '1'.repeat(40),
  },
  inputs: {
    'input:requirements': 'Implement the approved workflow.',
  },
  workspace: {
    branch: 'my-workflow/run-m4-review',
    worktreeRealpath: '/tmp/my-workflow/run-m4-review',
  },
};

const result = {
  schemaVersion: '1',
  runId: 'run:m4-review',
  status: 'Completed',
  branch: 'my-workflow/run-m4-review',
  finalHead: '4'.repeat(40),
  commits: [
    { kind: 'checkpoint', commit: '2'.repeat(40) },
    { kind: 'collaboration_delivery', commit: '3'.repeat(40) },
    { kind: 'delivery', commit: '4'.repeat(40) },
  ],
  evidenceRefs: ['artifact:gate-green:stdout'],
};

const records = [
  {
    sequence: 8,
    type: 'RunFinalized',
    source: 'machine',
    runResultId: 'result:m4-review',
  },
  {
    sequence: 4,
    type: 'ModelOutcomeAccepted',
    source: 'model',
    activationId: 'activation:test:2',
    attemptId: 'attempt:test:2',
    executorId: 'executor:test',
    outcome: 'completed',
  },
  {
    sequence: 2,
    type: 'AttemptFinished',
    source: 'machine',
    activationId: 'activation:impl:1',
    attemptId: 'attempt:impl:1',
    processFactId: 'process:impl:1',
    exitCode: 0,
  },
  {
    sequence: 6,
    type: 'HumanDecisionResolved',
    source: 'human',
    decisionPointId: 'decision:resume',
    optionId: 'option:continue',
    input: 'Continue with a full prompt.',
  },
  {
    sequence: 1,
    type: 'ActivationStarted',
    source: 'machine',
    nodeId: 'implementation',
    activationId: 'activation:impl:1',
    attemptId: 'attempt:impl:1',
  },
  {
    sequence: 7,
    type: 'GateCompleted',
    source: 'machine',
    gateResultId: 'gate-result:green',
    gateId: 'gate:green',
    artifactIds: ['artifact:gate-green:stdout'],
    commit: '4'.repeat(40),
    status: 'passed',
  },
  {
    sequence: 5,
    type: 'CollaborationReturned',
    source: 'derived',
    frameId: 'frame:1',
    requesterActivationId: 'activation:impl:1',
    collaboratorActivationId: 'activation:test:2',
  },
  {
    sequence: 3,
    type: 'CollaborationAdmitted',
    source: 'machine',
    frameId: 'frame:1',
    checkpointCommit: '2'.repeat(40),
    collaboratorActivationId: 'activation:test:2',
  },
] as const;

function ports() {
  const readRunRecord = vi.fn(async () => ({
    snapshot,
    state: {
      status: 'Completed',
      currentNodeId: null,
      activeActivationId: null,
    },
    result,
    records: structuredClone(records),
  }));
  const getArtifactMetadata = vi.fn(async (id: string) => ({
    id,
    ownerRunId: snapshot.runId,
    contentHash: `sha256:${'b'.repeat(64)}`,
    sizeBytes: 42,
  }));
  const getCommit = vi.fn(async (commit: string) => ({
    commit,
    ownerRunId: snapshot.runId,
    subject: `owned ${commit.slice(0, 7)}`,
    ownershipEffectId: `effect:${commit.slice(0, 7)}`,
  }));
  return {
    readRunPort: { readRunRecord },
    artifactReadPort: { getArtifactMetadata },
    commitReadPort: { getCommit },
    spies: { readRunRecord, getArtifactMetadata, getCommit },
  };
}

describe('M4.3 RunDetail query from the run fact source', () => {
  test('builds summary, stable sequence timeline, attempts, gates, artifacts, and Git delivery from one read', async () => {
    const { spies, ...dependencies } = ports();
    const detail = await queryRunDetail(dependencies, { runId: snapshot.runId });

    expect(spies.readRunRecord).toHaveBeenCalledOnce();
    expect(spies.readRunRecord).toHaveBeenCalledWith(snapshot.runId);
    expect(detail).toMatchObject({
      schemaVersion: '1',
      runId: snapshot.runId,
      summary: {
        definitionRevisionId: snapshot.definitionRevisionId,
        definitionContentHash: snapshot.definitionContentHash,
        baselineCommit: snapshot.project.baselineCommit,
        status: 'Completed',
        finalHead: result.finalHead,
      },
      attempts: [{
        activationId: 'activation:impl:1',
        attemptId: 'attempt:impl:1',
        processFactRef: 'process:impl:1',
      }],
      gates: [{
        gateId: 'gate:green',
        gateResultRef: 'gate-result:green',
        commit: result.finalHead,
        artifactRefs: ['artifact:gate-green:stdout'],
      }],
      gitDelivery: {
        branch: result.branch,
        finalHead: result.finalHead,
        commits: result.commits,
      },
    });
    expect((detail.timeline as Array<{ sequence: number }>).map(
      ({ sequence }) => sequence,
    )).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test('does not require owned Git metadata for non-delivery machine commit facts', async () => {
    const portSet = ports();
    portSet.readRunPort.readRunRecord = vi.fn(async () => ({
      snapshot,
      state: { status: 'Completed' },
      result: {
        ...result,
        commits: [
          { kind: 'workspace_bootstrap', commit: '1'.repeat(40) },
          { kind: 'delivery', commit: '4'.repeat(40) },
        ],
      },
      records: [],
    }));
    portSet.commitReadPort.getCommit = vi.fn(async (commit: string) => (
      commit === '4'.repeat(40)
        ? { commit, ownerRunId: snapshot.runId, subject: 'owned delivery' }
        : undefined
    ));

    const detail = await queryRunDetail({
      readRunPort: portSet.readRunPort,
      artifactReadPort: portSet.artifactReadPort,
      commitReadPort: portSet.commitReadPort,
    }, { runId: snapshot.runId });

    expect(portSet.commitReadPort.getCommit).toHaveBeenCalledTimes(1);
    expect(detail.gitDelivery.commitEvidence).toHaveLength(1);
  });

  test('keeps machine, model, human, and derived sources distinct and never lets a model outcome replace machine facts', async () => {
    const portSet = ports();
    const dependencies = {
      readRunPort: portSet.readRunPort,
      artifactReadPort: portSet.artifactReadPort,
      commitReadPort: portSet.commitReadPort,
    };
    const detail = await queryRunDetail(dependencies, { runId: snapshot.runId });
    const timeline = detail.timeline as Array<{
      readonly sequence: number;
      readonly source: string;
      readonly traceRefs: readonly string[];
    }>;

    expect(timeline.map(({ sequence, source }) => ({ sequence, source }))).toEqual([
      { sequence: 1, source: 'machine' },
      { sequence: 2, source: 'machine' },
      { sequence: 3, source: 'machine' },
      { sequence: 4, source: 'model' },
      { sequence: 5, source: 'derived' },
      { sequence: 6, source: 'human' },
      { sequence: 7, source: 'machine' },
      { sequence: 8, source: 'machine' },
    ]);
    expect(timeline.find(({ sequence }) => sequence === 2)).toMatchObject({
      source: 'machine',
      traceRefs: ['activation:impl:1', 'attempt:impl:1', 'process:impl:1'],
    });
    expect(timeline.find(({ sequence }) => sequence === 4)).toMatchObject({
      source: 'model',
      traceRefs: ['activation:test:2', 'attempt:test:2', 'executor:test'],
    });
    expect(timeline.find(({ sequence }) => sequence === 6)).toMatchObject({
      source: 'human',
      traceRefs: ['decision:resume'],
    });
    expect(timeline.find(({ sequence }) => sequence === 7)).toMatchObject({
      source: 'machine',
      traceRefs: [
        'gate-result:green',
        'artifact:gate-green:stdout',
        result.finalHead,
      ],
    });
  });

  test('does not cache or persist a report projection between queries', async () => {
    let status = 'Running';
    const readRunRecord = vi.fn(async () => ({
      snapshot,
      state: { status },
      result: status === 'Completed' ? result : null,
      records: [],
    }));
    const dependencies = {
      readRunPort: { readRunRecord },
      artifactReadPort: { getArtifactMetadata: vi.fn() },
      commitReadPort: {
        getCommit: vi.fn(async (commit: string) => ({
          commit,
          ownerRunId: snapshot.runId,
        })),
      },
    };

    const first = await queryRunDetail(dependencies, { runId: snapshot.runId });
    status = 'Completed';
    const second = await queryRunDetail(dependencies, { runId: snapshot.runId });

    expect(readRunRecord).toHaveBeenCalledTimes(2);
    expect(first).toMatchObject({ summary: { status: 'Running' } });
    expect(second).toMatchObject({
      summary: { status: 'Completed', finalHead: result.finalHead },
    });
  });

  test('projects current execution identity and structured attempt failures without hiding machine facts', async () => {
    const failedRecord = {
      sequence: 9,
      type: 'AttemptFailed',
      source: 'machine',
      activationId: 'activation:test:1',
      attemptId: 'attempt:test:1',
      nodeId: 'test',
      executorId: 'executor:test',
      processFactId: 'process:test:1',
      exitCode: 0,
      signal: 'SIGTERM',
      timedOut: true,
      cancelled: false,
      errorCode: 'PROCESS_TIMEOUT',
      errorMessage: 'process timed out',
    };
    const dependencies = {
      readRunPort: {
        async readRunRecord() {
          return {
            snapshot,
            state: {
              status: 'Failed',
              currentNodeId: 'test',
              activeActivationId: null,
            },
            result: null,
            records: [failedRecord],
          };
        },
      },
      artifactReadPort: { getArtifactMetadata: vi.fn() },
      commitReadPort: { getCommit: vi.fn() },
    };

    const detail = await queryRunDetail(dependencies, { runId: snapshot.runId });

    expect(detail).toMatchObject({
      summary: {
        status: 'Failed',
        currentNodeId: 'test',
        activeActivationId: null,
        branch: 'my-workflow/run-m4-review',
        worktreeRealpath: '/tmp/my-workflow/run-m4-review',
      },
      attempts: [{
        id: 'attempt:test:1',
        status: 'failed',
        nodeId: 'test',
        activationId: 'activation:test:1',
        attemptId: 'attempt:test:1',
        processFactRef: 'process:test:1',
        exitCode: 0,
        signal: 'SIGTERM',
        timedOut: true,
        cancelled: false,
        errorCode: 'PROCESS_TIMEOUT',
        errorMessage: 'process timed out',
      }],
    });
  });

  test('rejects artifact or commit facts that are not owned by the requested run', async () => {
    const unownedArtifact = ports();
    unownedArtifact.artifactReadPort.getArtifactMetadata = vi.fn(async () => ({
      id: 'artifact:gate-green:stdout',
      runId: 'run:other',
      contentHash: `sha256:${'b'.repeat(64)}`,
      sizeBytes: 42,
    }));
    await expect(queryRunDetail(unownedArtifact, {
      runId: snapshot.runId,
    })).rejects.toThrow(/artifact|owner|run/i);

    const unownedCommit = ports();
    unownedCommit.commitReadPort.getCommit = vi.fn(async (commit: string) => ({
      commit,
      runId: 'run:other',
      ownershipEffectId: 'effect:other',
    }));
    await expect(queryRunDetail(unownedCommit, {
      runId: snapshot.runId,
    })).rejects.toThrow(/commit|owner|run/i);
  });
});
