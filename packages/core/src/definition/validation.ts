import { decisionPolicySchema } from '@my-workflow/contracts';

import { canonicalHash } from './canonical.js';

export interface ValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface WriteScopeContext {
  readonly projectRootRealpath: string;
  readonly resolvedTargetsByPattern: Readonly<Record<string, string>>;
  readonly requireVerifiedTargets?: boolean;
}

export interface ExecutionCapabilityCatalog {
  readonly executorIds: readonly string[];
  readonly commandIds: readonly string[];
  readonly inputIds: readonly string[];
  readonly gateIds: readonly string[];
  readonly failurePolicyIds: readonly string[];
  readonly commitPolicyIds: readonly string[];
  readonly admissionPolicyIds: readonly string[];
  readonly decisionPolicyIds: readonly string[];
  readonly roleReviewPolicyIds: readonly string[];
}

export interface DefinitionValidationOptions {
  readonly writeScopeContext?: WriteScopeContext;
  readonly capabilityCatalog?: ExecutionCapabilityCatalog;
}

type WriteScopeResult =
  | { readonly success: true; readonly normalized: readonly string[] }
  | { readonly success: false; readonly issues: readonly ValidationIssue[] };

const stableReferencePattern = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/u;
const scopeSegmentPattern = /^(?:\*\*|[A-Za-z0-9._-]+)$/u;

function issue(code: string, path: string, message: string): ValidationIssue {
  return { code, path, message };
}

function validateScopeSyntax(scope: string): boolean {
  return scope.length > 0
    && !scope.startsWith('/')
    && !scope.startsWith('./')
    && !/^[A-Za-z]:[\\/]/u.test(scope)
    && !scope.includes('\\')
    && scope.split('/').every(
      (segment) =>
        segment !== '.'
        && segment !== '..'
        && scopeSegmentPattern.test(segment),
    );
}

export function validateWriteScope(
  scopes: readonly string[],
  context: WriteScopeContext,
): WriteScopeResult {
  const issues: ValidationIssue[] = [];
  for (const [index, scope] of scopes.entries()) {
    if (!validateScopeSyntax(scope)) {
      issues.push(issue(
        'INVALID_WRITE_SCOPE',
        `writeScope.${index}`,
        'write scope must be an explicit normalized project-relative pattern',
      ));
      continue;
    }
    const target = context.resolvedTargetsByPattern[scope];
    const root = context.projectRootRealpath.replace(/\/+$/u, '');
    if (target === undefined && context.requireVerifiedTargets === true) {
      issues.push(issue(
        'UNVERIFIED_WRITE_SCOPE',
        `writeScope.${index}`,
        'write scope has no verified realpath target',
      ));
      continue;
    }
    if (
      target !== undefined
      && target !== root
      && !target.startsWith(`${root}/`)
    ) {
      issues.push(issue(
        'SYMLINK_SCOPE_ESCAPE',
        `writeScope.${index}`,
        'resolved write scope escapes the project root',
      ));
    }
  }
  return issues.length > 0
    ? { success: false, issues }
    : { success: true, normalized: [...new Set(scopes)].sort() };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function validateReferences(
  node: Record<string, unknown>,
  nodeIndex: number,
  issues: ValidationIssue[],
  catalog?: ExecutionCapabilityCatalog,
): void {
  const scalarFields = node.type === 'agent'
    ? ['executorId', 'failurePolicyId', 'commitPolicyId', 'admissionPolicyId']
    : ['commandId', 'failurePolicyId', 'commitPolicyId', 'admissionPolicyId'];
  const listFields = ['inputIds', 'gateIds', 'decisionPolicyIds'];
  for (const field of scalarFields) {
    const value = node[field];
    if (typeof value !== 'string' || value.length === 0) {
      issues.push(issue(
        'MISSING_STABLE_REFERENCE',
        `nodes.${nodeIndex}.${field}`,
        'stable reference is required',
      ));
    } else if (!stableReferencePattern.test(value)) {
      issues.push(issue(
        'INVALID_STABLE_REFERENCE',
        `nodes.${nodeIndex}.${field}`,
        'stable reference has an invalid format',
      ));
    } else if (
      catalog !== undefined
      && !catalogValues(catalog, field).includes(value)
    ) {
      issues.push(issue(
        'UNKNOWN_STABLE_REFERENCE',
        `nodes.${nodeIndex}.${field}`,
        'stable reference does not exist in the execution capability catalog',
      ));
    }
  }
  for (const field of listFields) {
    const values = node[field];
    if (!Array.isArray(values)) {
      issues.push(issue(
        'MISSING_STABLE_REFERENCE',
        `nodes.${nodeIndex}.${field}`,
        'stable reference list is required',
      ));
      continue;
    }
    for (const [referenceIndex, value] of values.entries()) {
      if (typeof value !== 'string' || !stableReferencePattern.test(value)) {
        issues.push(issue(
          'INVALID_STABLE_REFERENCE',
          `nodes.${nodeIndex}.${field}.${referenceIndex}`,
          'stable reference has an invalid format',
        ));
      } else if (
        catalog !== undefined
        && !catalogValues(catalog, field).includes(value)
      ) {
        issues.push(issue(
          'UNKNOWN_STABLE_REFERENCE',
          `nodes.${nodeIndex}.${field}.${referenceIndex}`,
          'stable reference does not exist in the execution capability catalog',
        ));
      }
    }
  }
}

function catalogValues(
  catalog: ExecutionCapabilityCatalog,
  field: string,
): readonly string[] {
  const catalogFieldByNodeField: Record<string, keyof ExecutionCapabilityCatalog> = {
    executorId: 'executorIds',
    commandId: 'commandIds',
    inputIds: 'inputIds',
    gateIds: 'gateIds',
    failurePolicyId: 'failurePolicyIds',
    commitPolicyId: 'commitPolicyIds',
    admissionPolicyId: 'admissionPolicyIds',
    decisionPolicyIds: 'decisionPolicyIds',
  };
  return catalog[catalogFieldByNodeField[field]!];
}

export type DefinitionValidationResult =
  | {
      readonly success: true;
      readonly normalized: Readonly<Record<string, unknown>> & {
        readonly nodes: readonly Record<string, unknown>[];
        readonly linearOrder: readonly string[];
        readonly nextNodeById: Readonly<Record<string, string | null>>;
        readonly collaborationByRequester: Readonly<Record<string, unknown>>;
      };
      readonly contentHash: string;
    }
  | { readonly success: false; readonly issues: readonly ValidationIssue[] };

export function validateWorkflowDefinition(
  input: unknown,
  options: DefinitionValidationOptions = {},
): DefinitionValidationResult {
  const definition = asRecord(input);
  if (!definition) {
    return {
      success: false,
      issues: [issue('INVALID_DEFINITION', '$', 'definition must be an object')],
    };
  }

  const issues: ValidationIssue[] = [];
  if (definition.schemaVersion !== '1') {
    issues.push(issue(
      'INVALID_SCHEMA_VERSION',
      'schemaVersion',
      'definition schemaVersion must be 1',
    ));
  }
  for (const field of ['credential', 'currentNodeId', 'nextNodeSuggestedByModel']) {
    if (field in definition) {
      issues.push(issue(
        'FORBIDDEN_DEFINITION_FIELD',
        field,
        'definition contains a forbidden control or credential field',
      ));
    }
  }
  const allowedDefinitionFields = new Set([
    'schemaVersion',
    'nodes',
    'linearOrder',
    'nextNodeById',
    'collaborationByRequester',
    'decisionPolicies',
  ]);
  for (const field of Object.keys(definition)) {
    if (!allowedDefinitionFields.has(field)) {
      issues.push(issue(
        'FORBIDDEN_DEFINITION_FIELD',
        field,
        'definition contains an unknown field',
      ));
    }
  }

  const rawNodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const nodes: Record<string, unknown>[] = rawNodes.flatMap((value, nodeIndex) => {
    const node = asRecord(value);
    if (!node) {
      issues.push(issue('INVALID_NODE', `nodes.${nodeIndex}`, 'node must be an object'));
      return [];
    }
    if (node.type !== 'agent' && node.type !== 'command') {
      issues.push(issue(
        'UNSUPPORTED_NODE_TYPE',
        `nodes.${nodeIndex}.type`,
        'only Agent and Command nodes are supported',
      ));
      return [];
    }
    const allowedFields = new Set([
      'id',
      'type',
      node.type === 'agent' ? 'executorId' : 'commandId',
      'inputIds',
      'gateIds',
      'writeScope',
      'failurePolicyId',
      'commitPolicyId',
      'admissionPolicyId',
      'decisionPolicyIds',
    ]);
    for (const field of Object.keys(node)) {
      if (!allowedFields.has(field)) {
        issues.push(issue(
          'FORBIDDEN_NODE_FIELD',
          `nodes.${nodeIndex}.${field}`,
          'node contains a forbidden or unknown field',
        ));
      }
    }
    const nodeId = node.id;
    if (typeof nodeId !== 'string' || nodeId.length === 0) {
      issues.push(issue('MISSING_NODE_ID', `nodes.${nodeIndex}.id`, 'node ID is required'));
    } else if (!stableReferencePattern.test(nodeId)) {
      issues.push(issue(
        'INVALID_NODE_ID',
        `nodes.${nodeIndex}.id`,
        'node ID must be a stable reference',
      ));
    }
    validateReferences(node, nodeIndex, issues, options.capabilityCatalog);
    const rawWriteScope = node.writeScope;
    const writeScope = rawWriteScope === undefined
      ? []
      : Array.isArray(rawWriteScope)
        ? rawWriteScope.filter((scope): scope is string => typeof scope === 'string')
        : [];
    if (
      rawWriteScope !== undefined
      && (
        !Array.isArray(rawWriteScope)
        || rawWriteScope.some((scope) => typeof scope !== 'string')
      )
    ) {
      issues.push(issue(
        'INVALID_WRITE_SCOPE',
        `nodes.${nodeIndex}.writeScope`,
        'write scope must contain only explicit string patterns',
      ));
    }
    const scopeResult = validateWriteScope(writeScope, {
      projectRootRealpath: options.writeScopeContext?.projectRootRealpath ?? '/',
      resolvedTargetsByPattern:
        options.writeScopeContext?.resolvedTargetsByPattern ?? {},
      requireVerifiedTargets:
        options.writeScopeContext?.requireVerifiedTargets ?? false,
    });
    if (!scopeResult.success) {
      issues.push(...scopeResult.issues.map((scopeIssue) => ({
        ...scopeIssue,
        path: `nodes.${nodeIndex}.${scopeIssue.path}`,
      })));
    }
    return [{
      ...node,
      writeScope: scopeResult.success ? scopeResult.normalized : writeScope,
    }];
  });

  const nodeIds = nodes.map(({ id }) => id).filter(
    (id): id is string => typeof id === 'string',
  );
  const order = Array.isArray(definition.linearOrder)
    ? definition.linearOrder.filter((id): id is string => typeof id === 'string')
    : [];
  if (nodes.length === 0) {
    issues.push(issue('EMPTY_WORKFLOW', 'nodes', 'workflow must contain a node'));
  }
  if (new Set(nodeIds).size !== nodeIds.length) {
    issues.push(issue('DUPLICATE_NODE_ID', 'nodes', 'node IDs must be unique'));
  }
  if (new Set(order).size !== order.length) {
    issues.push(issue(
      'DUPLICATE_LINEAR_NODE',
      'linearOrder',
      'linear order contains a duplicate node',
    ));
  }
  if (nodeIds.some((id) => !order.includes(id))) {
    issues.push(issue(
      'LINEAR_ORDER_NOT_EXHAUSTIVE',
      'linearOrder',
      'linear order must cover every node',
    ));
  }
  if (order.some((id) => !nodeIds.includes(id))) {
    issues.push(issue(
      'UNKNOWN_LINEAR_NODE',
      'linearOrder',
      'linear order contains an unknown node',
    ));
  }

  const rawNext = asRecord(definition.nextNodeById) ?? {};
  const expectedNext = Object.fromEntries(
    order.map((id, index) => [id, order[index + 1] ?? null]),
  ) as Record<string, string | null>;
  for (const [id, successor] of Object.entries(rawNext)) {
    if (Array.isArray(successor)) {
      issues.push(issue(
        'NON_LINEAR_SUCCESSOR',
        `nextNodeById.${id}`,
        'a node can have at most one successor',
      ));
    } else if (expectedNext[id] !== successor) {
      issues.push(issue(
        'NEXT_NODE_MISMATCH',
        `nextNodeById.${id}`,
        'successor does not match the frozen linear order',
      ));
    }
  }
  if (Object.keys(expectedNext).some((id) => !(id in rawNext))) {
    issues.push(issue(
      'NEXT_NODE_MISMATCH',
      'nextNodeById',
      'successor map does not cover the frozen linear order',
    ));
  }

  const rawDecisionPolicies = definition.decisionPolicies;
  const normalizedDecisionPolicies: Record<string, unknown> = {};
  if (rawDecisionPolicies !== undefined) {
    const decisionPolicies = asRecord(rawDecisionPolicies) ?? {};
    for (const [policyId, value] of Object.entries(decisionPolicies)) {
      const parsed = decisionPolicySchema.safeParse(value);
      if (!parsed.success) {
        issues.push(issue(
          'INVALID_DECISION_POLICY',
          `decisionPolicies.${policyId}`,
          'decision policy must contain frozen valid options',
        ));
      } else if (parsed.data.id !== policyId) {
        issues.push(issue(
          'DECISION_POLICY_ID_MISMATCH',
          `decisionPolicies.${policyId}.id`,
          'decision policy ID must match its map key',
        ));
      } else {
        normalizedDecisionPolicies[policyId] = parsed.data;
      }
    }
    for (const [nodeIndex, node] of nodes.entries()) {
      const policyIds = Array.isArray(node.decisionPolicyIds)
        ? node.decisionPolicyIds
        : [];
      for (const [policyIndex, policyId] of policyIds.entries()) {
        if (
          typeof policyId === 'string'
          && normalizedDecisionPolicies[policyId] === undefined
        ) {
          issues.push(issue(
            'UNKNOWN_DECISION_POLICY',
            `nodes.${nodeIndex}.decisionPolicyIds.${policyIndex}`,
            'decision policy reference is not frozen in the definition',
          ));
        }
      }
    }
  }

  const collaboration = asRecord(definition.collaborationByRequester) ?? {};
  const normalizedCollaboration: Record<string, unknown> = {};
  for (const [requesterId, rawAuthorization] of Object.entries(collaboration)) {
    const authorization = asRecord(rawAuthorization);
    if (!authorization) {
      issues.push(issue(
        'INVALID_COLLABORATION',
        `collaborationByRequester.${requesterId}`,
        'collaboration authorization must be an object',
      ));
      continue;
    }
    const allowedAuthorizationFields = new Set([
      'requesterNodeId',
      'collaboratorNodeId',
      'maxRounds',
      'onLimit',
      'roleReviewPolicyId',
    ]);
    for (const field of Object.keys(authorization)) {
      if (!allowedAuthorizationFields.has(field)) {
        issues.push(issue(
          'FORBIDDEN_COLLABORATION_FIELD',
          `collaborationByRequester.${requesterId}.${field}`,
          'collaboration authorization contains an unknown field',
        ));
      }
    }
    const requesterIndex = order.indexOf(requesterId);
    const collaboratorId = authorization.collaboratorNodeId;
    const collaboratorIndex = typeof collaboratorId === 'string'
      ? order.indexOf(collaboratorId)
      : -1;
    if (
      authorization.requesterNodeId !== requesterId
      || requesterIndex < 0
      || collaboratorIndex < 0
      || collaboratorIndex >= requesterIndex
    ) {
      issues.push(issue(
        'COLLABORATOR_NOT_HISTORICAL',
        `collaborationByRequester.${requesterId}.collaboratorNodeId`,
        'collaborator must be an earlier mainline node',
      ));
    }
    if (
      typeof authorization.maxRounds !== 'number'
      || !Number.isInteger(authorization.maxRounds)
      || authorization.maxRounds <= 0
      || !Number.isSafeInteger(authorization.maxRounds)
    ) {
      issues.push(issue(
        'INVALID_COLLABORATION_ROUNDS',
        `collaborationByRequester.${requesterId}.maxRounds`,
        'maximum rounds must be a positive bounded integer',
      ));
    }
    if (authorization.onLimit !== 'fail' && authorization.onLimit !== 'wait_for_user') {
      issues.push(issue(
        'INVALID_COLLABORATION_LIMIT_ACTION',
        `collaborationByRequester.${requesterId}.onLimit`,
        'collaboration limit action must be frozen to fail or wait_for_user',
      ));
    }
    const reviewPolicyId = authorization.roleReviewPolicyId;
    if (
      reviewPolicyId !== undefined
      && (
        typeof reviewPolicyId !== 'string'
        || !stableReferencePattern.test(reviewPolicyId)
      )
    ) {
      issues.push(issue(
        'INVALID_STABLE_REFERENCE',
        `collaborationByRequester.${requesterId}.roleReviewPolicyId`,
        'role review policy must be a stable reference',
      ));
    } else if (
      typeof reviewPolicyId === 'string'
      && options.capabilityCatalog !== undefined
      && !options.capabilityCatalog.roleReviewPolicyIds.includes(reviewPolicyId)
    ) {
      issues.push(issue(
        'UNKNOWN_STABLE_REFERENCE',
        `collaborationByRequester.${requesterId}.roleReviewPolicyId`,
        'role review policy does not exist in the capability catalog',
      ));
    }
    normalizedCollaboration[requesterId] = {
      requesterNodeId: authorization.requesterNodeId,
      collaboratorNodeId: authorization.collaboratorNodeId,
      maxRounds: authorization.maxRounds,
      onLimit: authorization.onLimit,
      ...(typeof reviewPolicyId === 'string' ? { roleReviewPolicyId: reviewPolicyId } : {}),
    };
  }

  if (issues.length > 0) {
    return { success: false, issues };
  }
  const normalized = {
    schemaVersion: '1',
    nodes,
    linearOrder: order,
    nextNodeById: expectedNext,
    collaborationByRequester: Object.fromEntries(
      Object.entries(normalizedCollaboration).sort(([left], [right]) =>
      left < right ? -1 : 1),
    ),
    ...(rawDecisionPolicies === undefined
      ? {}
      : {
          decisionPolicies: Object.fromEntries(
            Object.entries(normalizedDecisionPolicies).sort(([left], [right]) =>
              left < right ? -1 : 1),
          ),
        }),
  };
  return {
    success: true,
    normalized,
    contentHash: canonicalHash(normalized, '1'),
  };
}
