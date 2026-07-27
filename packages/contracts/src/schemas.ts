import { z } from 'zod';

export const CONTRACT_LIMITS = {
  maxTextBytes: 4096,
  maxCollectionItems: 1024,
  maxPayloadBytes: 65_536,
} as const;

const schemaVersionSchema = z.literal('1');
const stableIdSchema = z.string().min(1).regex(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/u);
const digestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/u);
const commitSchema = z.string().regex(/^[0-9a-f]{40}$/u);
const timestampSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
);
const boundedTextSchema = z.string().refine(
  (value) => new TextEncoder().encode(value).byteLength <= CONTRACT_LIMITS.maxTextBytes,
  'text exceeds the UTF-8 byte limit',
);
const limitedArray = <T extends z.ZodType>(item: T) =>
  z.array(item).max(CONTRACT_LIMITS.maxCollectionItems);
const limitedRecord = <K extends z.ZodType<string>, V extends z.ZodType>(
  key: K,
  value: V,
) => z.record(key, value).refine(
  (record) => Object.keys(record).length <= CONTRACT_LIMITS.maxCollectionItems,
  'record exceeds the item limit',
);
const withinPayloadLimit = (value: unknown): boolean => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength
      <= CONTRACT_LIMITS.maxPayloadBytes;
  } catch {
    return false;
  }
};
const relativePathSchema = z.string().min(1).refine((value) => {
  if (
    value.startsWith('/')
    || value.startsWith('./')
    || /^[A-Za-z]:[\\/]/u.test(value)
    || value.includes('\\')
  ) {
    return false;
  }
  return value.split('/').every((segment) => segment !== '..' && segment !== '.');
}, 'path must be normalized and project-relative');

const artifactRefSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  id: stableIdSchema,
  contentHash: digestSchema,
  sizeBytes: z.number().int().nonnegative(),
});

const failurePolicyReferenceFields = {
  failurePolicyId: stableIdSchema,
  commitPolicyId: stableIdSchema,
  admissionPolicyId: stableIdSchema,
  decisionPolicyIds: limitedArray(stableIdSchema),
};

const humanDecisionReasonSchema = z.enum([
  'contract_conflict',
  'collaboration_limit',
  'session_resume_failed',
  'role_review_uncertain',
  'sensitive_content',
  'external_modification',
  'effect_unknown',
]);

const humanDecisionOptionSchema = z.strictObject({
  id: stableIdSchema,
  action: z.enum([
    'retry',
    'start_new_session_full',
    'return_to_requester',
    'continue',
    'fail',
    'cancel',
  ]),
  input: z.enum(['none', 'required_text']),
});

export const decisionPolicySchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  id: stableIdSchema,
  reason: humanDecisionReasonSchema,
  options: limitedArray(humanDecisionOptionSchema).min(1),
}).refine(
  ({ options }) => new Set(options.map(({ id }) => id)).size === options.length,
  'decision option IDs must be unique',
).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const agentNodeSchema = z.strictObject({
  id: stableIdSchema,
  type: z.literal('agent'),
  executorId: stableIdSchema,
  inputIds: limitedArray(stableIdSchema),
  gateIds: limitedArray(stableIdSchema),
  writeScope: limitedArray(relativePathSchema),
  ...failurePolicyReferenceFields,
});

const commandNodeSchema = z.strictObject({
  id: stableIdSchema,
  type: z.literal('command'),
  commandId: stableIdSchema,
  inputIds: limitedArray(stableIdSchema),
  gateIds: limitedArray(stableIdSchema),
  writeScope: limitedArray(relativePathSchema),
  ...failurePolicyReferenceFields,
});

const collaborationAuthorizationSchema = z.strictObject({
  requesterNodeId: stableIdSchema,
  collaboratorNodeId: stableIdSchema,
  maxRounds: z.number().int().positive(),
  onLimit: z.enum(['fail', 'wait_for_user']),
  roleReviewPolicyId: stableIdSchema.optional(),
});

export const definitionRevisionSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  id: stableIdSchema,
  contentHash: digestSchema,
  createdAt: timestampSchema,
  nodes: limitedArray(
    z.discriminatedUnion('type', [agentNodeSchema, commandNodeSchema]),
  ).min(1),
  linearOrder: limitedArray(stableIdSchema).min(1),
  nextNodeById: limitedRecord(stableIdSchema, stableIdSchema.nullable()),
  collaborationByRequester: limitedRecord(
    stableIdSchema,
    collaborationAuthorizationSchema,
  ),
  decisionPolicies: limitedRecord(
    stableIdSchema,
    decisionPolicySchema,
  ).optional(),
}).superRefine((revision, context) => {
  const nodeIds = revision.nodes.map(({ id }) => id);
  if (
    new Set(nodeIds).size !== nodeIds.length
    || new Set(revision.linearOrder).size !== revision.linearOrder.length
    || revision.linearOrder.length !== nodeIds.length
    || revision.linearOrder.some((id) => !nodeIds.includes(id))
  ) {
    context.addIssue({
      code: 'custom',
      path: ['linearOrder'],
      message: 'linear order must uniquely cover every node',
    });
  }
  const successorMismatch = revision.linearOrder.some(
    (id, index) =>
      revision.nextNodeById[id] !== (revision.linearOrder[index + 1] ?? null),
  ) || Object.keys(revision.nextNodeById).length !== revision.linearOrder.length;
  if (successorMismatch) {
    context.addIssue({
      code: 'custom',
      path: ['nextNodeById'],
      message: 'successor map must exactly match linear order',
    });
  }
  for (const [requesterId, authorization] of Object.entries(
    revision.collaborationByRequester,
  )) {
    const requesterIndex = revision.linearOrder.indexOf(requesterId);
    const collaboratorIndex = revision.linearOrder.indexOf(
      authorization.collaboratorNodeId,
    );
    if (
      authorization.requesterNodeId !== requesterId
      || collaboratorIndex < 0
      || collaboratorIndex >= requesterIndex
    ) {
      context.addIssue({
        code: 'custom',
        path: ['collaborationByRequester', requesterId],
        message: 'collaborator must be an earlier node',
      });
    }
  }
  if (revision.decisionPolicies !== undefined) {
    for (const [policyId, policy] of Object.entries(revision.decisionPolicies)) {
      if (policy.id !== policyId) {
        context.addIssue({
          code: 'custom',
          path: ['decisionPolicies', policyId, 'id'],
          message: 'decision policy ID must match its map key',
        });
      }
    }
    for (const [nodeIndex, node] of revision.nodes.entries()) {
      for (const [policyIndex, policyId] of node.decisionPolicyIds.entries()) {
        if (revision.decisionPolicies[policyId] === undefined) {
          context.addIssue({
            code: 'custom',
            path: ['nodes', nodeIndex, 'decisionPolicyIds', policyIndex],
            message: 'decision policy reference is not frozen in the revision',
          });
        }
      }
    }
  }
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const executionConfigSchema = z.strictObject({
  executorId: stableIdSchema,
  modelConfigId: stableIdSchema,
  writeScope: limitedArray(relativePathSchema),
});

export const runSnapshotSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  id: stableIdSchema,
  contentHash: digestSchema,
  createdAt: timestampSchema,
  definitionRevisionId: stableIdSchema,
  definitionContentHash: digestSchema,
  definition: definitionRevisionSchema,
  project: z.strictObject({
    id: stableIdSchema,
    rootRealpath: z.string().min(1),
    baselineCommit: commitSchema,
  }),
  executionConfigs: limitedRecord(stableIdSchema, executionConfigSchema),
  inputs: limitedRecord(stableIdSchema, boundedTextSchema),
  context: limitedArray(artifactRefSchema),
  securityPolicyId: stableIdSchema,
  gateDefinitions: limitedRecord(
    stableIdSchema,
    z.strictObject({
      schemaVersion: schemaVersionSchema,
      id: stableIdSchema,
      required: z.boolean(),
      executable: z.string().min(1),
      args: limitedArray(z.string()),
      acceptedExitCodes: limitedArray(z.number().int()).min(1),
      timeoutMs: z.number().int().positive(),
      onFailure: z.enum(['fail', 'wait_for_user', 'continue']),
    }),
  ).optional(),
  workspace: z.strictObject({
    branch: z.string().min(1),
    worktreeRealpath: z.string().min(1),
    baselineCommit: commitSchema,
  }).optional(),
  utilityOwnerId: stableIdSchema.optional(),
}).superRefine((snapshot, context) => {
  if (snapshot.definitionRevisionId !== snapshot.definition.id) {
    context.addIssue({
      code: 'custom',
      path: ['definitionRevisionId'],
      message: 'revision ID does not match nested definition',
    });
  }
  if (snapshot.definitionContentHash !== snapshot.definition.contentHash) {
    context.addIssue({
      code: 'custom',
      path: ['definitionContentHash'],
      message: 'revision hash does not match nested definition',
    });
  }
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export const commitProposalSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  subject: boundedTextSchema.min(1),
  body: boundedTextSchema.optional(),
  expectedPaths: limitedArray(relativePathSchema).min(1),
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const reproductionSchema = z.strictObject({
  command: boundedTextSchema.optional(),
  steps: limitedArray(boundedTextSchema).min(1).optional(),
  failingIds: limitedArray(boundedTextSchema.min(1)).min(1).optional(),
}).refine(
  ({ command, steps, failingIds }) =>
    command !== undefined || steps !== undefined || failingIds !== undefined,
  'reproduction must contain a command, steps, or failing IDs',
);

export const collaborationIssueSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  classification: z.enum([
    'test_fixture_defect',
    'test_migration_defect',
    'implementation_defect',
    'contract_conflict',
    'environment_capability',
    'unknown',
  ]),
  reproduction: reproductionSchema,
  expected: boundedTextSchema.min(1),
  actual: boundedTextSchema.min(1),
  evidence: limitedArray(artifactRefSchema),
  workspace: z.strictObject({
    startHead: commitSchema,
    currentHead: commitSchema,
  }),
  progress: z.strictObject({
    completedParts: limitedArray(boundedTextSchema).optional(),
    remainingParts: limitedArray(boundedTextSchema).optional(),
  }).optional(),
  requestedAction: boundedTextSchema.min(1),
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const nodeOutputSchema = z.strictObject({
  summary: boundedTextSchema,
  data: limitedRecord(z.string(), z.unknown()),
});

export const nodeOutcomeSchema = z.discriminatedUnion('type', [
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('completed'),
    output: nodeOutputSchema,
    commitProposal: commitProposalSchema.optional(),
  }),
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('collaboration_requested'),
    issue: collaborationIssueSchema,
  }),
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('waiting_for_user'),
    question: boundedTextSchema.min(1),
  }),
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('failed'),
    code: stableIdSchema,
    message: boundedTextSchema.min(1),
  }),
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('cancelled'),
    reason: boundedTextSchema.optional(),
  }),
]).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export const collaborationAdmissionResultSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  frameId: stableIdSchema,
  hardCheck: z.literal('passed'),
  disposition: z.enum(['admit', 'return_to_requester', 'wait_for_user']),
  reviewEvidence: limitedArray(artifactRefSchema).optional(),
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export const humanDecisionPointSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  id: stableIdSchema,
  runId: stableIdSchema,
  reason: humanDecisionReasonSchema,
  options: limitedArray(humanDecisionOptionSchema).min(1),
  openedAtSequence: z.number().int().nonnegative(),
}).refine(
  ({ options }) => new Set(options.map(({ id }) => id)).size === options.length,
  'decision option IDs must be unique',
).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export const humanDecisionResponseSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  decisionPointId: stableIdSchema,
  optionId: stableIdSchema,
  input: boundedTextSchema.optional(),
  idempotencyKey: stableIdSchema,
}).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export const gateResultSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  gateId: stableIdSchema,
  effectId: stableIdSchema,
  definitionContentHash: digestSchema,
  commit: commitSchema,
  status: z.enum(['passed', 'failed', 'cancelled', 'error']),
  exitCode: z.number().int().nullable(),
  signal: z.string().min(1).nullable(),
  timedOut: z.boolean(),
  startedAt: timestampSchema,
  finishedAt: timestampSchema,
  evidence: limitedArray(artifactRefSchema),
}).refine(
  ({ status, exitCode, signal, timedOut }) =>
    status !== 'passed' || (exitCode !== null && signal === null && !timedOut),
  'a passed gate must have successful process facts',
).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const exitedProcessFactSchema = z.strictObject({
  schemaVersion: schemaVersionSchema,
  type: z.literal('exited'),
  effectId: stableIdSchema,
  processId: stableIdSchema,
  exitCode: z.number().int().nullable(),
  signal: z.string().min(1).nullable(),
  timedOut: z.boolean(),
  cancelled: z.boolean(),
}).refine(
  ({ exitCode, signal }) => (exitCode === null) !== (signal === null),
  'an exited process must have exactly one of exitCode or signal',
);

export const processFactSchema = z.discriminatedUnion('type', [
  exitedProcessFactSchema,
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('spawn_failed'),
    effectId: stableIdSchema,
    message: boundedTextSchema.min(1),
  }),
]).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

const gitChangeSchema = z.strictObject({
  kind: z.enum(['added', 'modified', 'deleted', 'renamed', 'mode_changed', 'untracked']),
  path: relativePathSchema,
  oldPath: relativePathSchema.optional(),
}).refine(
  ({ kind, oldPath }) => (kind === 'renamed') === (oldPath !== undefined),
  'oldPath is present if and only if the change is a rename',
);

export const gitFactSchema = z.discriminatedUnion('type', [
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('status'),
    effectId: stableIdSchema,
    head: commitSchema,
    staged: z.boolean(),
    changes: limitedArray(gitChangeSchema),
  }),
  z.strictObject({
    schemaVersion: schemaVersionSchema,
    type: z.literal('commit_created'),
    effectId: stableIdSchema,
    commit: commitSchema,
    parent: commitSchema,
  }),
]).refine(withinPayloadLimit, 'payload exceeds the serialized byte limit');

export type DefinitionRevision = z.infer<typeof definitionRevisionSchema>;
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;
export type NodeOutcome = z.infer<typeof nodeOutcomeSchema>;
export type CommitProposal = z.infer<typeof commitProposalSchema>;
export type CollaborationIssue = z.infer<typeof collaborationIssueSchema>;
export type CollaborationAdmissionResult = z.infer<
  typeof collaborationAdmissionResultSchema
>;
export type HumanDecisionPoint = z.infer<typeof humanDecisionPointSchema>;
export type HumanDecisionResponse = z.infer<typeof humanDecisionResponseSchema>;
export type DecisionPolicy = z.infer<typeof decisionPolicySchema>;
export type GateResult = z.infer<typeof gateResultSchema>;
export type ProcessFact = z.infer<typeof processFactSchema>;
export type GitFact = z.infer<typeof gitFactSchema>;
