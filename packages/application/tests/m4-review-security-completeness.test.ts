import { describe, expect, test, vi } from 'vitest';

import * as application from '../src/index.js';

type QueryRunDetail = (
  dependencies: Readonly<Record<string, unknown>>,
  query: { readonly runId: string },
) => Promise<Readonly<Record<string, unknown>>>;

type ExportRunMarkdown = (
  dependencies: Readonly<Record<string, unknown>>,
  command: {
    readonly runId: string;
    readonly destination: string;
  },
) => Promise<Readonly<Record<string, unknown>>>;

const queryRunDetail = (application as unknown as {
  readonly queryRunDetail: QueryRunDetail;
}).queryRunDetail;
const exportRunMarkdown = (application as unknown as {
  readonly exportRunMarkdown: ExportRunMarkdown;
}).exportRunMarkdown;

const runId = 'run:m4-secure-review';
const commit = '4'.repeat(40);
const artifactId = 'artifact:gate:stdout';

function reviewSource() {
  return {
    snapshot: {
      schemaVersion: '1',
      runId,
      definitionRevisionId: 'revision:m4',
      project: { baselineCommit: '1'.repeat(40) },
      inputs: {},
    },
    state: { status: 'Completed' },
    result: {
      schemaVersion: '1',
      runId,
      status: 'Completed',
      finalHead: commit,
      branch: 'my-workflow/run-m4-secure-review',
      commits: [{ kind: 'delivery', commit }],
    },
    records: [{
      sequence: 1,
      type: 'GateCompleted',
      source: 'machine',
      gateId: 'gate:unit',
      gateResultId: 'gate-result:unit',
      artifactIds: [artifactId],
      commit,
      status: 'passed',
    }],
  };
}

function queryDependencies(overrides: {
  readonly artifact?: unknown;
  readonly commit?: unknown;
} = {}) {
  return {
    readRunPort: {
      readRunRecord: vi.fn(async () => reviewSource()),
    },
    artifactReadPort: {
      getArtifactMetadata: vi.fn(async () => (
        'artifact' in overrides
          ? overrides.artifact
          : {
              id: artifactId,
              ownerRunId: runId,
              contentHash: `sha256:${'a'.repeat(64)}`,
              sizeBytes: 42,
            }
      )),
    },
    commitReadPort: {
      getCommit: vi.fn(async () => (
        'commit' in overrides
          ? overrides.commit
          : {
              commit,
              ownerRunId: runId,
              subject: 'owned delivery',
            }
      )),
    },
  };
}

describe('M4.3 fail-closed review evidence ownership', () => {
  test.each([
    ['artifact metadata is missing', { artifact: undefined }, /artifact|missing|not found/i],
    ['artifact owner is absent', {
      artifact: {
        id: artifactId,
        contentHash: `sha256:${'a'.repeat(64)}`,
        sizeBytes: 42,
      },
    }, /artifact|owner/i],
    ['commit metadata is missing', { commit: undefined }, /commit|missing|not found/i],
    ['commit owner is absent', {
      commit: {
        commit,
        subject: 'unattributed delivery',
      },
    }, /commit|owner/i],
  ] as const)('rejects when %s', async (_label, overrides, message) => {
    await expect(queryRunDetail(
      queryDependencies(overrides),
      { runId },
    )).rejects.toThrow(message);
  });
});

describe('M4.3 safe and complete Markdown application result', () => {
  test('does not return the adapter absolute path across the Application/Renderer boundary', async () => {
    const absolutePath = `/private/run-files/${runId}/report.md`;
    const exported = await exportRunMarkdown({
      queryRunDetail: vi.fn(async () => ({
        schemaVersion: '1',
        runId,
        summary: { status: 'Completed' },
        timeline: [],
        attempts: [],
        gates: [],
        artifacts: [],
        gitDelivery: { commits: [], commitEvidence: [] },
      })),
      safetyPort: {
        redactAndScan: vi.fn(async (content: string) => ({
          safe: true,
          content,
          findings: [],
        })),
      },
      markdownExportPort: {
        writeAtomically: vi.fn(async () => ({
          schemaVersion: '1',
          id: `report:${runId}`,
          ownerRunId: runId,
          relativePath: 'report.md',
          path: absolutePath,
          contentHash: `sha256:${'b'.repeat(64)}`,
          sizeBytes: 123,
        })),
      },
    }, {
      runId,
      destination: 'report.md',
    });

    expect(JSON.stringify(exported)).not.toContain(absolutePath);
    expect(exported).toMatchObject({
      artifact: {
        id: `report:${runId}`,
        ownerRunId: runId,
        relativePath: 'report.md',
        contentHash: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 123,
      },
    });
    expect((exported.artifact as Readonly<Record<string, unknown>>))
      .not.toHaveProperty('path');
  });

  test('renders attempts, safe session/prompt facts, errors, proposals, artifact metadata, and commit evidence', async () => {
    const captured: string[] = [];
    await exportRunMarkdown({
      queryRunDetail: vi.fn(async () => ({
        schemaVersion: '1',
        runId,
        summary: {
          definitionRevisionId: 'revision:m4',
          status: 'Completed',
          finalHead: commit,
        },
        timeline: [
          {
            sequence: 1,
            source: 'machine',
            type: 'AttemptFailed',
            errorCode: 'CLI_TIMEOUT',
            errorMessage: 'executor exceeded the frozen timeout',
            traceRefs: ['attempt:impl:1'],
          },
          {
            sequence: 2,
            source: 'model',
            type: 'CommitProposalAccepted',
            proposalId: 'proposal:impl:1',
            proposalMessage: 'Implement the reviewed contract',
            expectedPaths: ['packages/application/src/review/run-detail.ts'],
            traceRefs: ['attempt:impl:2'],
          },
        ],
        attempts: [{
          activationId: 'activation:impl:1',
          attemptId: 'attempt:impl:2',
          executorId: 'executor:implementation',
          cli: 'codex',
          model: 'gpt-5',
          sessionGeneration: 2,
          promptMode: 'resume_delta',
          promptHash: `sha256:${'c'.repeat(64)}`,
          sessionRef: 'session:codex:generation-2',
          fallback: 'resume_failed_then_full',
          processFactRef: 'process:impl:2',
        }],
        gates: [{
          gateId: 'gate:unit',
          status: 'passed',
          artifactRefs: [artifactId],
          commit,
        }],
        artifacts: [{
          id: artifactId,
          ownerRunId: runId,
          contentHash: `sha256:${'d'.repeat(64)}`,
          sizeBytes: 4096,
        }],
        gitDelivery: {
          branch: 'my-workflow/run-m4-secure-review',
          finalHead: commit,
          commits: [{ kind: 'delivery', commit }],
          commitEvidence: [{
            commit,
            ownerRunId: runId,
            subject: 'Implement secure review export',
            diffSummary: {
              filesChanged: 2,
              insertions: 40,
              deletions: 3,
            },
          }],
        },
      })),
      safetyPort: {
        redactAndScan: vi.fn(async (content: string) => {
          captured.push(content);
          return { safe: true, content, findings: [] };
        }),
      },
      markdownExportPort: {
        writeAtomically: vi.fn(async () => ({
          id: `report:${runId}`,
          ownerRunId: runId,
          relativePath: 'report.md',
          contentHash: `sha256:${'e'.repeat(64)}`,
          sizeBytes: 1024,
        })),
      },
    }, {
      runId,
      destination: 'report.md',
    });

    expect(captured).toHaveLength(1);
    const markdown = captured[0]!;
    for (const expected of [
      '## Attempts',
      'attempt:impl:2',
      'executor:implementation',
      'codex',
      'gpt-5',
      'generation-2',
      'resume_delta',
      `sha256:${'c'.repeat(64)}`,
      'resume_failed_then_full',
      'CLI_TIMEOUT',
      'executor exceeded the frozen timeout',
      'proposal:impl:1',
      'Implement the reviewed contract',
      'packages/application/src/review/run-detail.ts',
      '## Artifacts',
      artifactId,
      `sha256:${'d'.repeat(64)}`,
      '4096',
      '## Commit evidence',
      'Implement secure review export',
      'filesChanged',
      'insertions',
      'deletions',
    ]) {
      expect(markdown, `Markdown is missing ${expected}`).toContain(expected);
    }
  });
});
