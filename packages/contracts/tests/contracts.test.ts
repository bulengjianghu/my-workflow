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
// S4 schemas (gateDefinitionSchema, gateCompletionFactSchema, workspace bootstrap schemas) do not
// exist yet; a namespace import lets those lookups resolve to `undefined` instead of a hard
// module-resolution error, so the S4 tests below fail with clear assertion diffs.
import * as contracts from '../src/index.js';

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

const executionCapabilities = {
  executable: true,
  cliVersion: '1.2.3',
  authenticated: true,
  structuredOutput: true,
  sessionStart: true,
  sessionResume: true,
  readOnlyStart: true,
  readOnlyResume: true,
  workspaceWriterStart: true,
  workspaceWriterResume: true,
  resumePreservesToolProfile: true,
  processGroupCancellation: true,
};

const codexEffectiveExecutionConfig = {
  executorId: 'executor:test',
  modelConfigId: 'model:test',
  writeScope: ['packages/**/tests/**'],
  adapterKind: 'codex',
  executable: 'codex',
  model: 'gpt-5.4',
  timeoutMs: 1_800_000,
  environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY'],
  toolProfile: 'workspace_writer',
  adapterOptions: {
    kind: 'codex',
    approvalPolicy: 'never',
    sandboxMode: 'workspace_write',
    ignoreUserConfig: true,
    ignoreRepositoryRules: true,
  },
  detectedCliVersion: '1.2.3',
  capabilities: executionCapabilities,
  configHash: digest,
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
    'executor:test': codexEffectiveExecutionConfig,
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

  test('requires a complete, deeply frozen EffectiveExecutionConfig with capabilities and canonical configHash', () => {
    const capabilities = {
      executable: true,
      cliVersion: '1.2.3',
      authenticated: true,
      structuredOutput: true,
      sessionStart: true,
      sessionResume: true,
      readOnlyStart: true,
      readOnlyResume: true,
      workspaceWriterStart: true,
      workspaceWriterResume: true,
      resumePreservesToolProfile: true,
      processGroupCancellation: true,
    };
    const codexEffectiveConfig = {
      executorId: 'executor:test',
      modelConfigId: 'model:codex',
      writeScope: ['packages/**/tests/**'],
      adapterKind: 'codex',
      executable: 'codex',
      model: 'gpt-5.4',
      timeoutMs: 1_800_000,
      environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY'],
      toolProfile: 'workspace_writer',
      adapterOptions: {
        kind: 'codex',
        approvalPolicy: 'never',
        sandboxMode: 'workspace_write',
        ignoreUserConfig: true,
        ignoreRepositoryRules: true,
      },
      detectedCliVersion: '1.2.3',
      capabilities,
      configHash: digest,
    };
    const claudeEffectiveConfig = {
      executorId: 'executor:claude',
      modelConfigId: 'model:claude',
      writeScope: ['packages/**/tests/**'],
      adapterKind: 'claude_code',
      executable: 'claude',
      model: 'sonnet',
      timeoutMs: 1_800_000,
      environmentRefs: ['HTTP_PROXY'],
      toolProfile: 'workspace_writer',
      adapterOptions: {
        kind: 'claude_code',
        permissionMode: 'accept_edits',
        safeMode: true,
        transport: 'claude_pty',
      },
      detectedCliVersion: '2.1.218',
      capabilities,
      configHash: digest,
    };
    const withEffectiveConfigs = {
      ...runSnapshot,
      executionConfigs: {
        'executor:test': codexEffectiveConfig,
        'executor:claude': claudeEffectiveConfig,
      },
    };

    const parsed = runSnapshotSchema.safeParse(withEffectiveConfigs);
    expect(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues)).toBe(true);

    for (const missingField of [
      'adapterKind',
      'executable',
      'model',
      'timeoutMs',
      'environmentRefs',
      'toolProfile',
      'adapterOptions',
      'detectedCliVersion',
      'capabilities',
      'configHash',
    ] as const) {
      const incomplete = structuredClone(withEffectiveConfigs);
      delete (incomplete.executionConfigs['executor:test'] as Record<string, unknown>)[missingField];
      expect(
        runSnapshotSchema.safeParse(incomplete).success,
        `missing ${missingField} must fail`,
      ).toBe(false);
    }

    for (const missingCapability of [
      'authenticated',
      'structuredOutput',
      'sessionResume',
      'workspaceWriterStart',
      'workspaceWriterResume',
      'resumePreservesToolProfile',
    ] as const) {
      const incomplete = structuredClone(withEffectiveConfigs);
      delete (incomplete.executionConfigs['executor:test'].capabilities as Record<string, unknown>)[
        missingCapability
      ];
      expect(
        runSnapshotSchema.safeParse(incomplete).success,
        `missing capability ${missingCapability} must fail`,
      ).toBe(false);
    }

    expect(
      runSnapshotSchema.safeParse({
        ...withEffectiveConfigs,
        executionConfigs: {
          ...withEffectiveConfigs.executionConfigs,
          'executor:test': {
            ...codexEffectiveConfig,
            unknownField: 'not allowed',
          },
        },
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...withEffectiveConfigs,
        executionConfigs: {
          ...withEffectiveConfigs.executionConfigs,
          'executor:test': {
            ...codexEffectiveConfig,
            adapterOptions: { ...claudeEffectiveConfig.adapterOptions },
          },
        },
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...withEffectiveConfigs,
        executionConfigs: {
          ...withEffectiveConfigs.executionConfigs,
          'executor:test': {
            ...codexEffectiveConfig,
            adapterKind: 'claude_code',
          },
        },
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...withEffectiveConfigs,
        executionConfigs: {
          ...withEffectiveConfigs.executionConfigs,
          'executor:test': {
            ...codexEffectiveConfig,
            adapterOptions: {
              ...codexEffectiveConfig.adapterOptions,
              approvalPolicy: 'on_failure',
            },
          },
        },
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...withEffectiveConfigs,
        executionConfigs: {
          ...withEffectiveConfigs.executionConfigs,
          'executor:claude': {
            ...claudeEffectiveConfig,
            adapterOptions: {
              ...claudeEffectiveConfig.adapterOptions,
              permissionMode: 'dont_ask',
            },
          },
        },
      }).success,
    ).toBe(false);

    const credentialLeak = {
      ...withEffectiveConfigs,
      executionConfigs: {
        ...withEffectiveConfigs.executionConfigs,
        'executor:test': {
          ...codexEffectiveConfig,
          apiKey: 'sk-should-never-be-a-schema-field',
        },
      },
    };
    expect(runSnapshotSchema.safeParse(credentialLeak).success).toBe(false);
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

type ContractsSafeParseable = { safeParse: (value: unknown) => { success: boolean } };

const safeParseOptional = (
  schema: ContractsSafeParseable | undefined,
  value: unknown,
) => (schema === undefined ? { success: false as const } : schema.safeParse(value));

const startHead = 'c'.repeat(40);

const exitCodeGateDefinition = {
  schemaVersion: '1',
  id: 'gate:lint',
  required: true,
  executable: 'pnpm',
  args: ['lint'],
  timeoutMs: 60_000,
  onFailure: 'fail',
  expectation: {
    type: 'exit_code',
    acceptedExitCodes: [0],
  },
};

const dualBaselineGateDefinition = {
  schemaVersion: '1',
  id: 'gate:unit-dual',
  required: true,
  executable: 'pnpm',
  args: ['test:unit'],
  timeoutMs: 120_000,
  onFailure: 'wait_for_user',
  expectation: {
    type: 'dual_baseline',
    clean: {
      outcome: 'red',
      failingTestIds: ['core rejects invalid state'],
      allowedSkips: [],
    },
    wip: {
      outcome: 'green',
      failingTestIds: [],
      allowedSkips: [{ id: 'flaky:legacy-timer', reason: 'quarantined pending fix' }],
    },
    forbiddenSkipIds: ['core rejects invalid state'],
  },
};

const exitCodeGateResult = {
  schemaVersion: '1',
  gateId: 'gate:lint',
  effectId: 'effect:gate-lint',
  activationId: 'activation-1',
  commit,
  expectationHash: digest,
  status: 'passed',
  observations: [
    {
      phase: 'wip',
      commit,
      exitCode: 0,
      signal: null,
      timedOut: false,
      actualFailingTestIds: [],
      actualSkips: [],
      startedAt: timestamp,
      finishedAt: timestamp,
      evidence: [],
    },
  ],
  evidence: [],
};

const dualBaselineGateResult = {
  schemaVersion: '1',
  gateId: 'gate:unit-dual',
  effectId: 'effect:gate-unit-dual',
  activationId: 'activation-1',
  commit,
  baselineCommit: startHead,
  expectationHash: digest,
  status: 'passed',
  observations: [
    {
      phase: 'clean',
      commit: startHead,
      exitCode: 1,
      signal: null,
      timedOut: false,
      actualFailingTestIds: ['core rejects invalid state'],
      actualSkips: [],
      startedAt: timestamp,
      finishedAt: timestamp,
      evidence: [],
    },
    {
      phase: 'wip',
      commit,
      exitCode: 0,
      signal: null,
      timedOut: false,
      actualFailingTestIds: [],
      actualSkips: [],
      startedAt: timestamp,
      finishedAt: timestamp,
      evidence: [],
    },
  ],
  evidence: [],
};

const gateCompletionFact = {
  schemaVersion: '1',
  activationId: 'activation-1',
  gateId: 'gate:unit-dual',
  deliveryCommit: commit,
  gateResultEffectId: 'effect:gate-unit-dual',
  status: 'passed',
};

const bootstrapDefinition = {
  schemaVersion: '1',
  id: 'bootstrap:pnpm-install',
  executable: 'pnpm',
  args: ['install', '--frozen-lockfile'],
  cwd: '.',
  timeoutMs: 300_000,
  environmentRefs: ['NPM_TOKEN'],
  configHash: digest,
};

const bootstrapResult = {
  schemaVersion: '1',
  effectId: 'effect:bootstrap-1',
  definitionId: 'bootstrap:pnpm-install',
  definitionHash: digest,
  target: 'run_worktree',
  worktreeRealpathHash: digest,
  commit,
  status: 'passed',
  exitCode: 0,
  signal: null,
  timedOut: false,
  evidence: [],
};

const runSnapshotWithBootstrap = {
  ...runSnapshot,
  bootstrapDefinitions: {
    'bootstrap:pnpm-install': bootstrapDefinition,
  },
  bootstrapDefinitionId: 'bootstrap:pnpm-install',
};

describe('S4 gate definitions, gate results, gate completion facts, and workspace bootstrap contracts', () => {
  test('exposes gateDefinitionSchema, gateCompletionFactSchema, and workspace bootstrap schemas', () => {
    expect(contracts.gateDefinitionSchema).toBeDefined();
    expect(contracts.gateCompletionFactSchema).toBeDefined();
    expect(contracts.workspaceBootstrapDefinitionSchema).toBeDefined();
    expect(contracts.workspaceBootstrapResultSchema).toBeDefined();
  });

  test('accepts a valid exit_code GateDefinition and rejects a required gate that continues on failure', () => {
    const schema = contracts.gateDefinitionSchema;
    expect(safeParseOptional(schema, exitCodeGateDefinition).success).toBe(true);
    expect(
      safeParseOptional(schema, { ...exitCodeGateDefinition, onFailure: 'continue' }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, {
        ...exitCodeGateDefinition,
        required: false,
        onFailure: 'continue',
      }).success,
    ).toBe(true);
    expect(
      safeParseOptional(schema, { ...exitCodeGateDefinition, futureField: true }).success,
    ).toBe(false);
  });

  test('accepts a valid dual_baseline GateDefinition with clean/wip TestExpectation and forbiddenSkipIds', () => {
    const schema = contracts.gateDefinitionSchema;
    expect(safeParseOptional(schema, dualBaselineGateDefinition).success).toBe(true);
    expect(
      safeParseOptional(schema, {
        ...dualBaselineGateDefinition,
        expectation: {
          ...dualBaselineGateDefinition.expectation,
          wip: {
            ...dualBaselineGateDefinition.expectation.wip,
            allowedSkips: [{ id: 'flaky:legacy-timer' }],
          },
        },
      }).success,
    ).toBe(false);
  });

  test('binds the new GateResult shape to activationId, commit, expectationHash, and ordered observations', () => {
    expect(gateResultSchema.safeParse(exitCodeGateResult).success).toBe(true);
    expect(gateResultSchema.safeParse(dualBaselineGateResult).success).toBe(true);
  });

  test.each([
    {
      name: 'dual baseline observations out of clean-then-wip order',
      value: {
        ...dualBaselineGateResult,
        observations: [
          dualBaselineGateResult.observations[1],
          dualBaselineGateResult.observations[0],
        ],
      },
    },
    {
      name: 'clean observation commit does not match baselineCommit',
      value: { ...dualBaselineGateResult, baselineCommit: 'd'.repeat(40) },
    },
    {
      name: 'wip observation commit does not match the top-level commit',
      value: { ...dualBaselineGateResult, commit: 'e'.repeat(40) },
    },
    {
      name: 'baselineCommit present with only a single wip observation',
      value: { ...exitCodeGateResult, baselineCommit: startHead },
    },
    {
      name: 'two observations present without a baselineCommit',
      value: Object.fromEntries(
        Object.entries(dualBaselineGateResult).filter(
          ([key]) => key !== 'baselineCommit',
        ),
      ),
    },
    {
      name: 'passed status with a timed-out observation',
      value: {
        ...exitCodeGateResult,
        observations: [{ ...exitCodeGateResult.observations[0], timedOut: true }],
      },
    },
    {
      name: 'passed status with a signaled observation',
      value: {
        ...exitCodeGateResult,
        observations: [
          { ...exitCodeGateResult.observations[0], exitCode: null, signal: 'SIGTERM' },
        ],
      },
    },
  ])('rejects an inconsistent GateResult: $name', ({ value }) => {
    expect(gateResultSchema.safeParse(value).success).toBe(false);
  });

  test('accepts a complete GateCompletionFact and rejects missing fields, short SHAs, and unknown fields', () => {
    const schema = contracts.gateCompletionFactSchema;
    expect(safeParseOptional(schema, gateCompletionFact).success).toBe(true);

    for (const field of [
      'schemaVersion',
      'activationId',
      'gateId',
      'deliveryCommit',
      'gateResultEffectId',
      'status',
    ] as const) {
      const incomplete = { ...gateCompletionFact } as Record<string, unknown>;
      delete incomplete[field];
      expect(
        safeParseOptional(schema, incomplete).success,
        `missing ${field} must fail`,
      ).toBe(false);
    }

    expect(
      safeParseOptional(schema, { ...gateCompletionFact, deliveryCommit: 'abc123' }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, { ...gateCompletionFact, futureField: true }).success,
    ).toBe(false);
  });

  test('accepts a valid WorkspaceBootstrapDefinition and rejects any cwd other than the frozen project root', () => {
    const schema = contracts.workspaceBootstrapDefinitionSchema;
    expect(safeParseOptional(schema, bootstrapDefinition).success).toBe(true);
    expect(
      safeParseOptional(schema, { ...bootstrapDefinition, cwd: './packages' }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, { ...bootstrapDefinition, cwd: '/tmp/project' }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, { ...bootstrapDefinition, futureField: true }).success,
    ).toBe(false);
  });

  test('accepts a valid WorkspaceBootstrapResult and rejects a passed result that conflicts with process facts', () => {
    const schema = contracts.workspaceBootstrapResultSchema;
    expect(safeParseOptional(schema, bootstrapResult).success).toBe(true);
    expect(
      safeParseOptional(schema, { ...bootstrapResult, exitCode: null }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, { ...bootstrapResult, exitCode: null, signal: 'SIGTERM' }).success,
    ).toBe(false);
    expect(
      safeParseOptional(schema, { ...bootstrapResult, target: 'run_container' }).success,
    ).toBe(false);
  });

  test('accepts RunSnapshot bootstrap definitions frozen by ID and rejects unknown references, foreign cwd, and inline credentials', () => {
    expect(runSnapshotSchema.safeParse(runSnapshotWithBootstrap).success).toBe(true);
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshotWithBootstrap,
        bootstrapDefinitionId: 'bootstrap:unknown',
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshotWithBootstrap,
        bootstrapDefinitions: {
          'bootstrap:pnpm-install': { ...bootstrapDefinition, cwd: './packages' },
        },
      }).success,
    ).toBe(false);
    expect(
      runSnapshotSchema.safeParse({
        ...runSnapshotWithBootstrap,
        bootstrapDefinitions: {
          'bootstrap:pnpm-install': {
            ...bootstrapDefinition,
            apiKey: 'sk-should-never-be-a-schema-field',
          },
        },
      }).success,
    ).toBe(false);
  });
});
