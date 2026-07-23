import { describe, expect, test } from 'vitest';

import {
  CONTRACT_LIMITS,
  collaborationAdmissionResultSchema,
  collaborationIssueSchema,
  commitProposalSchema,
  definitionRevisionSchema,
  gateResultSchema,
  gitFactSchema,
  humanDecisionPointSchema,
  humanDecisionResponseSchema,
  nodeOutcomeSchema,
  processFactSchema,
  runSnapshotSchema,
} from '../src/index.js';

const digest = `sha256:${'a'.repeat(64)}`;
const commit = 'b'.repeat(40);
const timestamp = '2026-07-23T04:05:06.007Z';

const artifact = {
  schemaVersion: '1',
  id: 'artifact-1',
  contentHash: digest,
  sizeBytes: 12,
};

const issue = {
  schemaVersion: '1',
  classification: 'implementation_defect',
  reproduction: {
    command: 'pnpm test:unit',
    steps: ['run the target unit test'],
    failingIds: ['core rejects invalid state'],
  },
  expected: 'the workflow state is rejected',
  actual: 'the workflow advanced',
  evidence: [artifact],
  workspace: { startHead: commit, currentHead: commit },
  progress: {
    completedParts: ['reproduced'],
    remainingParts: ['repair implementation'],
  },
  requestedAction: 'make the state transition honor the invariant',
};

const agentNode = {
  id: 'test',
  type: 'agent',
  executorId: 'executor:test',
  inputIds: ['input:requirements'],
  gateIds: ['gate:unit'],
  writeScope: ['packages/**/tests/**'],
  failurePolicyId: 'failure:default',
  commitPolicyId: 'commit:test',
  admissionPolicyId: 'admission:hard-check',
  decisionPolicyIds: ['decision:contract-conflict'],
};

const definitionRevision = {
  schemaVersion: '1',
  id: 'revision-1',
  contentHash: digest,
  createdAt: timestamp,
  nodes: [agentNode],
  linearOrder: ['test'],
  nextNodeById: { test: null },
  collaborationByRequester: {},
};

const runSnapshot = {
  schemaVersion: '1',
  id: 'run-1',
  contentHash: digest,
  createdAt: timestamp,
  definitionRevisionId: 'revision-1',
  definitionContentHash: digest,
  definition: definitionRevision,
  project: {
    id: 'project-1',
    rootRealpath: '/tmp/project',
    baselineCommit: commit,
  },
  executionConfigs: {
    'executor:test': {
      executorId: 'executor:test',
      modelConfigId: 'model:test',
      writeScope: ['packages/**/tests/**'],
    },
  },
  inputs: { 'input:requirements': 'requirements' },
  context: [artifact],
  securityPolicyId: 'security:default',
};

describe('M0.1 strict versioned wire contracts', () => {
  test('accepts a DefinitionRevision and a deeply frozen RunSnapshot shape', () => {
    expect(definitionRevisionSchema.parse(definitionRevision)).toEqual(definitionRevision);
    expect(runSnapshotSchema.parse(runSnapshot)).toEqual(runSnapshot);
  });

  test.each([
    ['DefinitionRevision', definitionRevisionSchema, definitionRevision],
    ['RunSnapshot', runSnapshotSchema, runSnapshot],
    [
      'NodeOutcome',
      nodeOutcomeSchema,
      {
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'done', data: {} },
        commitProposal: {
          schemaVersion: '1',
          subject: 'test: add contract coverage',
          body: 'Cover the approved wire behavior.',
          expectedPaths: ['packages/contracts/tests/contracts.test.ts'],
        },
      },
    ],
    [
      'CommitProposal',
      commitProposalSchema,
      {
        schemaVersion: '1',
        subject: 'test: add contract coverage',
        expectedPaths: ['packages/contracts/tests/contracts.test.ts'],
      },
    ],
    ['CollaborationIssue', collaborationIssueSchema, issue],
    [
      'CollaborationAdmissionResult',
      collaborationAdmissionResultSchema,
      {
        schemaVersion: '1',
        frameId: 'frame-1',
        hardCheck: 'passed',
        disposition: 'admit',
        reviewEvidence: [artifact],
      },
    ],
    [
      'HumanDecisionPoint',
      humanDecisionPointSchema,
      {
        schemaVersion: '1',
        id: 'decision-1',
        runId: 'run-1',
        reason: 'contract_conflict',
        options: [
          { id: 'fail', action: 'fail', input: 'none' },
          { id: 'explain', action: 'return_to_requester', input: 'required_text' },
        ],
        openedAtSequence: 7,
      },
    ],
    [
      'HumanDecisionResponse',
      humanDecisionResponseSchema,
      {
        schemaVersion: '1',
        decisionPointId: 'decision-1',
        optionId: 'fail',
        idempotencyKey: 'decision-1:response-1',
      },
    ],
    [
      'GateResult',
      gateResultSchema,
      {
        schemaVersion: '1',
        gateId: 'gate:unit',
        effectId: 'effect-1',
        definitionContentHash: digest,
        commit,
        status: 'passed',
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: timestamp,
        finishedAt: timestamp,
        evidence: [artifact],
      },
    ],
    [
      'ProcessFact',
      processFactSchema,
      {
        schemaVersion: '1',
        type: 'exited',
        effectId: 'effect-1',
        processId: 'process-1',
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
    ],
    [
      'GitFact',
      gitFactSchema,
      {
        schemaVersion: '1',
        type: 'status',
        effectId: 'effect-1',
        head: commit,
        staged: false,
        changes: [
          {
            kind: 'modified',
            path: 'packages/core/src/index.ts',
          },
        ],
      },
    ],
  ])('accepts a valid %s payload and rejects unknown fields', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
    expect(schema.safeParse({ ...value, futureField: true }).success).toBe(false);
  });

  test.each([
    definitionRevisionSchema,
    runSnapshotSchema,
    nodeOutcomeSchema,
    commitProposalSchema,
    collaborationIssueSchema,
    collaborationAdmissionResultSchema,
    humanDecisionPointSchema,
    humanDecisionResponseSchema,
    gateResultSchema,
    processFactSchema,
    gitFactSchema,
  ])('rejects missing, numeric, and unknown schema versions', (schema) => {
    const valid = schema === definitionRevisionSchema
      ? definitionRevision
      : schema === runSnapshotSchema
        ? runSnapshot
        : schema === nodeOutcomeSchema
          ? { schemaVersion: '1', type: 'cancelled' }
          : schema === commitProposalSchema
            ? { schemaVersion: '1', subject: 'subject', expectedPaths: ['file.ts'] }
            : schema === collaborationIssueSchema
              ? issue
              : schema === collaborationAdmissionResultSchema
                ? {
                    schemaVersion: '1',
                    frameId: 'frame-1',
                    hardCheck: 'passed',
                    disposition: 'admit',
                  }
                : schema === humanDecisionPointSchema
                  ? {
                      schemaVersion: '1',
                      id: 'decision-1',
                      runId: 'run-1',
                      reason: 'contract_conflict',
                      options: [{ id: 'fail', action: 'fail', input: 'none' }],
                      openedAtSequence: 1,
                    }
                  : schema === humanDecisionResponseSchema
                    ? {
                        schemaVersion: '1',
                        decisionPointId: 'decision-1',
                        optionId: 'fail',
                        idempotencyKey: 'key',
                      }
                    : schema === gateResultSchema
                      ? {
                          schemaVersion: '1',
                          gateId: 'gate',
                          effectId: 'effect',
                          definitionContentHash: digest,
                          commit,
                          status: 'failed',
                          exitCode: 1,
                          signal: null,
                          timedOut: false,
                          startedAt: timestamp,
                          finishedAt: timestamp,
                          evidence: [],
                        }
                      : schema === processFactSchema
                        ? {
                            schemaVersion: '1',
                            type: 'spawn_failed',
                            effectId: 'effect',
                            message: 'ENOENT',
                          }
                        : {
                            schemaVersion: '1',
                            type: 'status',
                            effectId: 'effect',
                            head: commit,
                            staged: false,
                            changes: [],
                          };

    const withoutVersion = { ...valid } as Record<string, unknown>;
    delete withoutVersion.schemaVersion;
    expect(schema.safeParse(withoutVersion).success).toBe(false);
    expect(schema.safeParse({ ...valid, schemaVersion: 1 }).success).toBe(false);
    expect(schema.safeParse({ ...valid, schemaVersion: '2' }).success).toBe(false);
  });
});

describe('M0.1 size limits and illegal combinations', () => {
  test('accepts the documented text byte boundary and rejects one byte more', () => {
    expect(Number.isSafeInteger(CONTRACT_LIMITS.maxTextBytes)).toBe(true);
    expect(CONTRACT_LIMITS.maxTextBytes).toBeGreaterThan(0);

    const atLimit = 'a'.repeat(CONTRACT_LIMITS.maxTextBytes);
    const overLimit = `${atLimit}a`;
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: atLimit,
        expectedPaths: ['file.ts'],
      }).success,
    ).toBe(true);
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: overLimit,
        expectedPaths: ['file.ts'],
      }).success,
    ).toBe(false);
  });

  test('measures limits in UTF-8 bytes rather than JavaScript code units', () => {
    const multibyte = '测'.repeat(Math.floor(CONTRACT_LIMITS.maxTextBytes / 3) + 1);
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: multibyte,
        expectedPaths: ['file.ts'],
      }).success,
    ).toBe(false);
  });

  test('rejects illegal outcome, proposal, issue, admission, and decision combinations', () => {
    expect(
      nodeOutcomeSchema.safeParse({
        schemaVersion: '1',
        type: 'completed',
        output: { summary: 'done', data: {} },
        issue,
      }).success,
    ).toBe(false);
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: 'subject',
        expectedPaths: [],
      }).success,
    ).toBe(false);
    expect(
      collaborationIssueSchema.safeParse({
        ...issue,
        reproduction: {},
      }).success,
    ).toBe(false);
    expect(
      collaborationAdmissionResultSchema.safeParse({
        schemaVersion: '1',
        frameId: 'frame-1',
        hardCheck: 'failed',
        disposition: 'admit',
      }).success,
    ).toBe(false);
    expect(
      humanDecisionPointSchema.safeParse({
        schemaVersion: '1',
        id: 'decision-1',
        runId: 'run-1',
        reason: 'contract_conflict',
        options: [],
        openedAtSequence: 1,
      }).success,
    ).toBe(false);
    expect(
      humanDecisionPointSchema.safeParse({
        schemaVersion: '1',
        id: 'decision-1',
        runId: 'run-1',
        reason: 'contract_conflict',
        options: [
          { id: 'same', action: 'fail', input: 'none' },
          { id: 'same', action: 'cancel', input: 'none' },
        ],
        openedAtSequence: 1,
      }).success,
    ).toBe(false);
  });

  test('accepts a nonzero passed GateResult because accepted-exit membership is application policy', () => {
    expect(
      gateResultSchema.safeParse({
        schemaVersion: '1',
        gateId: 'gate',
        effectId: 'effect',
        definitionContentHash: digest,
        commit,
        status: 'passed',
        exitCode: 2,
        signal: null,
        timedOut: false,
        startedAt: timestamp,
        finishedAt: timestamp,
        evidence: [],
      }).success,
    ).toBe(true);
  });

  test('rejects facts that claim impossible process, gate, or Git states', () => {
    expect(
      gateResultSchema.safeParse({
        schemaVersion: '1',
        gateId: 'gate',
        effectId: 'effect',
        definitionContentHash: digest,
        commit,
        status: 'passed',
        exitCode: null,
        signal: null,
        timedOut: false,
        startedAt: timestamp,
        finishedAt: timestamp,
        evidence: [],
      }).success,
    ).toBe(false);
    expect(
      processFactSchema.safeParse({
        schemaVersion: '1',
        type: 'exited',
        effectId: 'effect',
        processId: 'process',
        exitCode: 0,
        signal: 'SIGTERM',
        timedOut: false,
        cancelled: false,
      }).success,
    ).toBe(false);
    expect(
      gitFactSchema.safeParse({
        schemaVersion: '1',
        type: 'status',
        effectId: 'effect',
        head: commit,
        staged: false,
        changes: [{ kind: 'renamed', path: 'new.ts' }],
      }).success,
    ).toBe(false);
  });

  test('rejects malformed hashes, commits, timestamps, and unsafe paths', () => {
    expect(
      definitionRevisionSchema.safeParse({
        ...definitionRevision,
        contentHash: 'sha256:ABC',
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshot,
        project: { ...runSnapshot.project, baselineCommit: 'HEAD' },
      }).success,
    ).toBe(false);
    expect(
      gateResultSchema.safeParse({
        schemaVersion: '1',
        gateId: 'gate',
        effectId: 'effect',
        definitionContentHash: digest,
        commit,
        status: 'failed',
        exitCode: 1,
        signal: null,
        timedOut: false,
        startedAt: '2026-07-23T04:05:06Z',
        finishedAt: timestamp,
        evidence: [],
      }).success,
    ).toBe(false);
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: 'subject',
        expectedPaths: ['../outside.ts'],
      }).success,
    ).toBe(false);
  });

  test.each([
    {
      name: 'duplicate linear order',
      value: { ...definitionRevision, linearOrder: ['test', 'test'] },
    },
    {
      name: 'successor map inconsistent with order',
      value: { ...definitionRevision, nextNodeById: { test: 'ghost' } },
    },
    {
      name: 'future collaboration target',
      value: {
        ...definitionRevision,
        nodes: [
          agentNode,
          { ...agentNode, id: 'implementation', executorId: 'executor:implementation' },
        ],
        linearOrder: ['test', 'implementation'],
        nextNodeById: { test: 'implementation', implementation: null },
        collaborationByRequester: {
          test: {
            requesterNodeId: 'test',
            collaboratorNodeId: 'implementation',
            maxRounds: 1,
            onLimit: 'fail',
          },
        },
      },
    },
  ])('rejects DefinitionRevision illegal combination: $name', ({ value }) => {
    expect(definitionRevisionSchema.safeParse(value).success).toBe(false);
  });

  test.each([
    {
      definitionRevisionId: 'revision-other',
    },
    {
      definitionContentHash: `sha256:${'c'.repeat(64)}`,
    },
  ])('rejects RunSnapshot metadata inconsistent with its nested definition', (override) => {
    expect(
      runSnapshotSchema.safeParse({ ...runSnapshot, ...override }).success,
    ).toBe(false);
  });

  test('enforces collection item boundaries', () => {
    expect(Number.isSafeInteger(CONTRACT_LIMITS.maxCollectionItems)).toBe(true);
    expect(CONTRACT_LIMITS.maxCollectionItems).toBeGreaterThan(0);
    const atLimit = Array.from(
      { length: CONTRACT_LIMITS.maxCollectionItems },
      (_, index) => `path-${index}.ts`,
    );
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: 'bounded collection',
        expectedPaths: atLimit,
      }).success,
    ).toBe(true);
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: 'oversized collection',
        expectedPaths: [...atLimit, 'one-more.ts'],
      }).success,
    ).toBe(false);
  });

  test('enforces the total serialized payload byte boundary', () => {
    expect(Number.isSafeInteger(CONTRACT_LIMITS.maxPayloadBytes)).toBe(true);
    expect(CONTRACT_LIMITS.maxPayloadBytes).toBeGreaterThan(
      CONTRACT_LIMITS.maxTextBytes,
    );
    const oversized = 'a'.repeat(CONTRACT_LIMITS.maxPayloadBytes);
    expect(
      nodeOutcomeSchema.safeParse({
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: 'done',
          data: { oversized },
        },
      }).success,
    ).toBe(false);
  });

  test('limits NodeOutput data record entries', () => {
    const oversizedData = Object.fromEntries(
      Array.from(
        { length: CONTRACT_LIMITS.maxCollectionItems + 1 },
        (_, index) => [`field-${index}`, index],
      ),
    );
    expect(
      nodeOutcomeSchema.safeParse({
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: 'done',
          data: oversizedData,
        },
      }).success,
    ).toBe(false);
  });

  test('rejects oldPath on a Git change that is not a rename', () => {
    expect(
      gitFactSchema.safeParse({
        schemaVersion: '1',
        type: 'status',
        effectId: 'effect-1',
        head: commit,
        staged: false,
        changes: [{
          kind: 'modified',
          path: 'new.ts',
          oldPath: 'old.ts',
        }],
      }).success,
    ).toBe(false);
  });

  test('rejects dot path segments instead of normalizing them implicitly', () => {
    expect(
      commitProposalSchema.safeParse({
        schemaVersion: '1',
        subject: 'invalid dot segment',
        expectedPaths: ['a/./b'],
      }).success,
    ).toBe(false);
  });

  test('applies collection limits to node references and snapshot maps', () => {
    const oversizedIds = Array.from(
      { length: CONTRACT_LIMITS.maxCollectionItems + 1 },
      (_, index) => `decision:${index}`,
    );
    expect(
      definitionRevisionSchema.safeParse({
        ...definitionRevision,
        nodes: [{ ...agentNode, decisionPolicyIds: oversizedIds }],
      }).success,
    ).toBe(false);

    const oversizedInputs = Object.fromEntries(
      oversizedIds.map((id) => [`input:${id}`, 'value']),
    );
    const oversizedConfigs = Object.fromEntries(
      oversizedIds.map((id) => [
        `executor:${id}`,
        {
          executorId: `executor:${id}`,
          modelConfigId: 'model:test',
          writeScope: [],
        },
      ]),
    );
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshot,
        inputs: oversizedInputs,
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshot,
        executionConfigs: oversizedConfigs,
      }).success,
    ).toBe(false);

    const oversizedNext = Object.fromEntries(
      oversizedIds.map((id) => [`node:${id}`, null]),
    );
    const oversizedCollaboration = Object.fromEntries(
      oversizedIds.map((id) => [
        `node:${id}`,
        {
          requesterNodeId: `node:${id}`,
          collaboratorNodeId: 'test',
          maxRounds: 1,
          onLimit: 'fail',
        },
      ]),
    );
    for (const [field, value] of [
      ['nextNodeById', oversizedNext],
      ['collaborationByRequester', oversizedCollaboration],
    ] as const) {
      const result = definitionRevisionSchema.safeParse({
        ...definitionRevision,
        [field]: value,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({ path: [field] }),
        );
      }
    }
  });

  test('applies total payload limits to every top-level wire schema', () => {
    const huge = 'a'.repeat(CONTRACT_LIMITS.maxPayloadBytes);
    const cases = [
      [definitionRevisionSchema, { ...definitionRevision, id: huge }],
      [runSnapshotSchema, { ...runSnapshot, id: huge }],
      [commitProposalSchema, {
        schemaVersion: '1',
        subject: 'subject',
        expectedPaths: [huge],
      }],
      [collaborationIssueSchema, { ...issue, requestedAction: huge }],
      [collaborationAdmissionResultSchema, {
        schemaVersion: '1',
        frameId: huge,
        hardCheck: 'passed',
        disposition: 'admit',
      }],
      [humanDecisionPointSchema, {
        schemaVersion: '1',
        id: huge,
        runId: 'run-1',
        reason: 'contract_conflict',
        options: [{ id: 'fail', action: 'fail', input: 'none' }],
        openedAtSequence: 1,
      }],
      [humanDecisionResponseSchema, {
        schemaVersion: '1',
        decisionPointId: huge,
        optionId: 'fail',
        idempotencyKey: 'key',
      }],
      [gateResultSchema, {
        schemaVersion: '1',
        gateId: huge,
        effectId: 'effect',
        definitionContentHash: digest,
        commit,
        status: 'failed',
        exitCode: 1,
        signal: null,
        timedOut: false,
        startedAt: timestamp,
        finishedAt: timestamp,
        evidence: [],
      }],
      [processFactSchema, {
        schemaVersion: '1',
        type: 'spawn_failed',
        effectId: huge,
        message: 'failure',
      }],
      [gitFactSchema, {
        schemaVersion: '1',
        type: 'status',
        effectId: huge,
        head: commit,
        staged: false,
        changes: [],
      }],
    ] as const;
    for (const [schema, value] of cases) {
      expect(schema.safeParse(value).success).toBe(false);
    }
  });

  test('accepts a silent machine-passed GateResult and remains strict', () => {
    const silentPassed = {
      schemaVersion: '1',
      gateId: 'gate:silent',
      effectId: 'effect:gate-silent',
      definitionContentHash: digest,
      commit,
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt: timestamp,
      finishedAt: timestamp,
      evidence: [],
    };

    expect(gateResultSchema.parse(silentPassed)).toEqual(silentPassed);
    expect(gateResultSchema.safeParse({
      ...silentPassed,
      unexpected: true,
    }).success).toBe(false);
  });
});
