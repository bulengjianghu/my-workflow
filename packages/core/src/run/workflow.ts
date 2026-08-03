type MutableRecord = Record<string, unknown>;

interface MutableWorkflowRun {
  revision: MutableRecord & {
    linearOrder: string[];
    nextNodeById: Record<string, string | null>;
    collaborationByRequester: Record<string, MutableRecord>;
    failurePolicyByNode?: Record<string, MutableRecord>;
    gateIdsByNode?: Record<string, string[]>;
    requiredGateIds?: string[];
    optionalGateIds?: string[];
    optionalGateFailurePolicy?: string;
    gateFailurePolicyByGate?: Record<string, MutableRecord>;
  };
  state: MutableRecord & {
    status: string;
    currentNodeId: string;
    activeActivationId: string | null;
    activeCollaborationFrame: MutableRecord | MutableRecord[] | null;
    collaborationRounds: Record<string, number>;
    pendingEffect: MutableRecord | null;
  };
  activations: MutableRecord[];
  attempts: MutableRecord[];
  records: MutableRecord & {
    outcomeByActivation: Record<string, MutableRecord>;
    retryApprovedActivationIds: string[];
    restoredActivationIds: string[];
    deliveryByActivation: Record<string, MutableRecord>;
    requiredGatePassedActivationIds: string[];
    collaborationRequestByFrame: Record<string, MutableRecord>;
    hardCheckPassedFrameIds: string[];
    checkpointByFrame: Record<string, MutableRecord>;
    roleReviewByFrame: Record<string, MutableRecord>;
    admissionByFrame: Record<string, MutableRecord>;
    collaborationDeliveryByFrame: Record<string, MutableRecord>;
    gateCompletionFacts?: MutableRecord[] | Record<string, MutableRecord>;
  };
}

const terminalStatuses = new Set([
  'Completed',
  'Failed',
  'Cancelled',
  'Interrupted',
]);
const workflowStatuses = new Set([
  'Preparing',
  'Running',
  'WaitingForUser',
  'Finalizing',
  ...terminalStatuses,
]);
const pendingEffectKinds = new Set([
  'prepare_worktree',
  'start_process',
  'cancel_process',
  'write_artifact',
  'checkpoint',
  'collaboration_delivery',
  'delivery',
  'gate',
  'finalize',
]);

export class WorkflowError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new WorkflowError(code, message);
}

function mutableRun(input: unknown): MutableWorkflowRun {
  return input as MutableWorkflowRun;
}

function activeActivation(run: MutableWorkflowRun): MutableRecord | undefined {
  return run.activations.find(
    ({ id }) => id === run.state.activeActivationId,
  );
}

function frameOf(run: MutableWorkflowRun): MutableRecord | null {
  const frame = run.state.activeCollaborationFrame;
  return frame !== null && !Array.isArray(frame) ? frame : null;
}

function deactivateAll(run: MutableWorkflowRun): void {
  for (const activation of run.activations) {
    if (activation.status === 'active') {
      activation.status = 'inactive';
    }
  }
}

function isCompleteCollaborationIssue(issue: unknown): boolean {
  if (typeof issue !== 'object' || issue === null || Array.isArray(issue)) {
    return false;
  }
  const value = issue as MutableRecord;
  const reproduction = value.reproduction;
  const workspace = value.workspace;
  return value.schemaVersion === '1'
    && typeof value.classification === 'string'
    && typeof value.expected === 'string'
    && value.expected.length > 0
    && typeof value.actual === 'string'
    && value.actual.length > 0
    && Array.isArray(value.evidence)
    && typeof value.requestedAction === 'string'
    && value.requestedAction.length > 0
    && typeof reproduction === 'object'
    && reproduction !== null
    && (
      typeof (reproduction as MutableRecord).command === 'string'
      || Array.isArray((reproduction as MutableRecord).steps)
      || Array.isArray((reproduction as MutableRecord).failingIds)
    )
    && typeof workspace === 'object'
    && workspace !== null
    && typeof (workspace as MutableRecord).startHead === 'string'
    && typeof (workspace as MutableRecord).currentHead === 'string';
}

function ensureUniqueHistory(run: MutableWorkflowRun): void {
  if (new Set(run.activations.map(({ id }) => id)).size !== run.activations.length) {
    fail('DUPLICATE_ACTIVATION_ID', 'activation IDs must be unique');
  }
  if (new Set(run.attempts.map(({ id }) => id)).size !== run.attempts.length) {
    fail('DUPLICATE_ATTEMPT_ID', 'attempt IDs must be unique');
  }
}

export function assertWorkflowInvariants(input: unknown): void {
  const run = mutableRun(input);
  if (
    !workflowStatuses.has(run.state.status)
    || !run.revision.linearOrder.includes(run.state.currentNodeId)
  ) {
    fail('INVALID_WORKFLOW_STATE', 'workflow status or current node is not frozen');
  }
  const active = run.activations.filter(({ status }) => status === 'active');
  if (active.length > 1) {
    fail('MULTIPLE_ACTIVE_ACTIVATIONS', 'only one activation may be active');
  }
  const frames = Array.isArray(run.state.activeCollaborationFrame)
    ? run.state.activeCollaborationFrame.length
    : run.state.activeCollaborationFrame === null ? 0 : 1;
  if (frames > 1) {
    fail('MULTIPLE_COLLABORATION_FRAMES', 'only one collaboration frame may be active');
  }
  ensureUniqueHistory(run);
  for (const activation of run.activations) {
    if (
      typeof activation.startHead !== 'string'
      || !/^[0-9a-f]{40}$/u.test(activation.startHead)
    ) {
      fail(
        'ACTIVATION_MISSING_START_HEAD',
        'every activation requires a full frozen start HEAD',
      );
    }
  }
  if (
    run.state.pendingEffect !== null
    && !pendingEffectKinds.has(String(run.state.pendingEffect.kind))
  ) {
    fail('INVALID_WORKFLOW_STATE', 'pending effect kind is not frozen');
  }
  for (const [requesterId, rounds] of Object.entries(run.state.collaborationRounds)) {
    if (!Number.isSafeInteger(rounds) || rounds < 0) {
      fail(
        'INVALID_COLLABORATION_ROUNDS',
        'collaboration rounds must be bounded non-negative integers',
      );
    }
    const authorization = run.revision.collaborationByRequester[requesterId];
    const maximum = authorization?.maxRounds;
    if (typeof maximum !== 'number' || rounds > maximum) {
      fail(
        'COLLABORATION_ROUNDS_EXCEEDED',
        'collaboration rounds exceed the frozen authorization',
      );
    }
  }
  if (
    (run.state.activeActivationId === null) !== (active.length === 0)
    || (
      run.state.activeActivationId !== null
      && active[0]?.id !== run.state.activeActivationId
    )
  ) {
    fail('INVALID_WORKFLOW_STATE', 'active activation state is inconsistent');
  }
  if (terminalStatuses.has(run.state.status)) {
    if (active.length !== 0 || run.state.activeActivationId !== null) {
      fail('INVALID_WORKFLOW_STATE', 'terminal workflow cannot own an active activation');
    }
    if (run.state.pendingEffect !== null) {
      fail('TERMINAL_STATE_CLOSED', 'terminal workflow cannot own a pending effect');
    }
    return;
  }
  const activation = active[0];
  if (!activation) {
    fail('INVALID_WORKFLOW_STATE', 'non-terminal workflow needs an active activation');
  }
  const frame = frameOf(run);
  if (activation.role === 'mainline') {
    if (activation.nodeId !== run.state.currentNodeId) {
      fail('INVALID_WORKFLOW_STATE', 'mainline activation must belong to current');
    }
  } else if (activation.role === 'collaborator') {
    if (
      frame === null
      || activation.collaborationFrameId !== frame.id
      || activation.nodeId !== frame.collaboratorNodeId
    ) {
      fail('INVALID_WORKFLOW_STATE', 'collaborator activation must bind the active frame');
    }
    const hasCompletedHistory = run.activations.some((historical) =>
      historical.id !== activation.id
      && historical.nodeId === activation.nodeId
      && historical.role === 'mainline'
      && run.records.outcomeByActivation[String(historical.id)]?.type === 'completed');
    if (!hasCompletedHistory) {
      fail('INVALID_WORKFLOW_STATE', 'collaborator requires completed mainline history');
    }
  } else {
    fail('INVALID_WORKFLOW_STATE', 'active activation role is invalid');
  }
  const activeAttempts = run.attempts.filter(
    ({ activationId }) => activationId === activation.id,
  );
  if (
    activeAttempts.length === 0
    || (
      frame === null
      && activeAttempts.at(-1)?.status !== 'running'
      && !(
        activeAttempts.at(-1)?.status === 'failed'
        && run.state.pendingEffect?.kind === 'start_process'
      )
    )
  ) {
    fail('INVALID_WORKFLOW_STATE', 'active activation attempt history is invalid');
  }
}

export type SchedulingDecision =
  | { readonly type: 'await_effect'; readonly effectId: string }
  | { readonly type: 'finish'; readonly status: string }
  | { readonly type: 'wait_for_user' }
  | { readonly type: 'start_attempt'; readonly activationId: string }
  | { readonly type: 'restore'; readonly activationId: string }
  | { readonly type: 'request_delivery'; readonly activationId: string }
  | {
      readonly type: 'request_gate';
      readonly activationId: string;
      readonly gateId?: string;
      readonly deliveryCommit?: string;
    }
  | { readonly type: 'request_collaboration_check'; readonly frameId: string }
  | {
      readonly type: 'request_checkpoint';
      readonly activationId: string;
      readonly reason: 'collaboration';
    }
  | { readonly type: 'request_role_review'; readonly frameId: string }
  | { readonly type: 'activate_collaborator'; readonly frameId: string }
  | { readonly type: 'return_to_current'; readonly frameId: string }
  | { readonly type: 'advance'; readonly from: string; readonly to: string }
  | { readonly type: 'finalize' };

function gateCompletions(run: MutableWorkflowRun): MutableRecord[] {
  const facts = run.records.gateCompletionFacts;
  return Array.isArray(facts)
    ? facts
    : Object.values(facts ?? {});
}

function exactGateDecision(
  run: MutableWorkflowRun,
  activationId: string,
  deliveryCommit: string,
): SchedulingDecision | null {
  const activation = run.activations.find(({ id }) => id === activationId);
  const gateIdsByNode = run.revision.gateIdsByNode;
  if (activation === undefined) return null;
  const frozenNode = Array.isArray(run.revision.nodes)
    ? run.revision.nodes
        .map((value) => value as MutableRecord)
        .find(({ id }) => id === activation.nodeId)
    : undefined;
  const nodeGateIds = Array.isArray(frozenNode?.gateIds)
    ? frozenNode.gateIds.map(String)
    : undefined;
  const gateIds = gateIdsByNode !== undefined
    ? gateIdsByNode[String(activation.nodeId)] ?? []
    : nodeGateIds ?? [
      ...(run.revision.requiredGateIds ?? []),
      ...(run.revision.optionalGateIds ?? []),
    ];
  if (
    gateIdsByNode === undefined
    && nodeGateIds === undefined
    && run.revision.requiredGateIds === undefined
  ) {
    return null;
  }
  const optional = new Set(run.revision.optionalGateIds ?? []);
  const facts = gateCompletions(run);
  for (const gateId of gateIds) {
    const fact = facts.find((candidate) =>
      candidate.activationId === activationId
      && candidate.gateId === gateId
      && candidate.deliveryCommit === deliveryCommit);
    if (fact === undefined) {
      return { type: 'request_gate', activationId, gateId, deliveryCommit };
    }
    const recordedResult = fact.result ?? fact.status ?? 'passed';
    if (recordedResult !== 'passed') {
      const onFailure = String(
        run.revision.gateFailurePolicyByGate?.[gateId]?.onFailure
        ?? (
          optional.has(gateId)
            ? run.revision.optionalGateFailurePolicy === 'ignore'
              ? 'continue'
              : 'fail'
            : 'fail'
        ),
      );
      if (onFailure === 'continue' && optional.has(gateId)) continue;
      return onFailure === 'wait_for_user'
        ? { type: 'wait_for_user' }
        : { type: 'finish', status: 'Failed' };
    }
  }
  return { type: 'finish', status: '__gates_complete__' };
}

export function nextSchedulingDecision(input: unknown): SchedulingDecision {
  const run = mutableRun(input);
  if (!workflowStatuses.has(run.state.status)) {
    fail('INVALID_WORKFLOW_STATUS', 'top-level workflow status is unknown');
  }
  if (!run.revision.linearOrder.includes(run.state.currentNodeId)) {
    fail('INVALID_WORKFLOW_STATE', 'current node is outside the frozen order');
  }
  if (
    terminalStatuses.has(run.state.status)
    && run.state.activeActivationId !== null
  ) {
    fail('INVALID_WORKFLOW_STATE', 'terminal workflow cannot own an active activation');
  }
  if (
    terminalStatuses.has(run.state.status)
    && run.state.pendingEffect !== null
  ) {
    fail('TERMINAL_STATE_CLOSED', 'terminal workflow cannot own a pending effect');
  }
  const pendingEffect = run.state.pendingEffect;
  if (pendingEffect !== null) {
    return {
      type: 'await_effect',
      effectId: String(pendingEffect.id),
    };
  }
  if (terminalStatuses.has(run.state.status)) {
    return { type: 'finish', status: run.state.status };
  }
  if (run.state.status === 'WaitingForUser') {
    return { type: 'wait_for_user' };
  }
  if (run.state.status === 'Preparing' || run.state.status === 'Finalizing') {
    fail('INVALID_WORKFLOW_STATE', 'top-level effect state has no pending effect');
  }

  const activationId = run.state.activeActivationId;
  if (activationId === null) {
    fail('INVALID_WORKFLOW_STATE', 'running workflow has no active activation');
  }
  const latestAttempt = [...run.attempts]
    .reverse()
    .find((attempt) => attempt.activationId === activationId);
  if (
    latestAttempt?.status === 'failed'
    && run.records.retryApprovedActivationIds.includes(activationId)
  ) {
    return run.records.restoredActivationIds.includes(activationId)
      ? { type: 'start_attempt', activationId }
      : { type: 'restore', activationId };
  }

  const frame = frameOf(run);
  if (frame) {
    const frameId = String(frame.id);
    const admission = run.records.admissionByFrame[frameId];
    if (admission?.disposition === 'return_to_requester') {
      return { type: 'return_to_current', frameId };
    }
    const collaborationDelivery =
      run.records.collaborationDeliveryByFrame[frameId];
    if (collaborationDelivery !== undefined) {
      const deliveredActivationId = String(collaborationDelivery.activationId);
      const exact = exactGateDecision(
        run,
        deliveredActivationId,
        String(collaborationDelivery.commit),
      );
      if (exact !== null && !(exact.type === 'finish'
        && exact.status === '__gates_complete__')) {
        return exact;
      }
      if (
        exact === null
        && collaborationDelivery.requiredGatesPassed !== true
      ) {
        return {
          type: 'request_gate',
          activationId: deliveredActivationId,
        };
      }
      return { type: 'return_to_current', frameId };
    }
    if (!run.records.hardCheckPassedFrameIds.includes(frameId)) {
      return { type: 'request_collaboration_check', frameId };
    }
    if (run.records.checkpointByFrame[frameId] === undefined) {
      return {
        type: 'request_checkpoint',
        activationId: String(frame.requesterActivationId),
        reason: 'collaboration',
      };
    }
    if (
      frame.roleReviewPolicyId !== undefined
      && run.records.roleReviewByFrame[frameId] === undefined
    ) {
      return { type: 'request_role_review', frameId };
    }
    if (admission?.disposition === 'wait_for_user') {
      return { type: 'wait_for_user' };
    }
    if (admission?.disposition === 'admit') {
      const active = activeActivation(run);
      if (active?.role === 'collaborator') {
        const collaboratorOutcome =
          run.records.outcomeByActivation[String(active.id)];
        if (collaboratorOutcome?.type === 'completed') {
          return {
            type: 'request_delivery',
            activationId: String(active.id),
          };
        }
        fail('INVALID_WORKFLOW_STATE', 'active collaborator has no completed outcome');
      }
      return { type: 'activate_collaborator', frameId };
    }
    fail('INVALID_WORKFLOW_STATE', 'collaboration frame has no admission decision');
  }

  const outcome = run.records.outcomeByActivation[activationId];
  if (outcome?.type === 'completed') {
    const delivery = run.records.deliveryByActivation[activationId];
    if (delivery === undefined) {
      return { type: 'request_delivery', activationId };
    }
    const exact = exactGateDecision(run, activationId, String(delivery.commit));
    if (exact !== null && !(exact.type === 'finish'
      && exact.status === '__gates_complete__')) {
      return exact;
    }
    if (
      exact === null
      && !run.records.requiredGatePassedActivationIds.includes(activationId)
    ) {
      return { type: 'request_gate', activationId };
    }
    const successor = run.revision.nextNodeById[run.state.currentNodeId];
    if (successor === undefined) {
      fail('INVALID_WORKFLOW_STATE', 'current node has no frozen successor entry');
    }
    return successor === null
      ? { type: 'finalize' }
      : { type: 'advance', from: run.state.currentNodeId, to: successor };
  }
  if (outcome?.type === 'collaboration_requested') {
    fail('INVALID_WORKFLOW_STATE', 'collaboration outcome has no active frame');
  }
  fail('INVALID_WORKFLOW_STATE', 'workflow has no legal next action');
}

function addActivationAndAttempt(
  run: MutableWorkflowRun,
  activation: MutableRecord,
  attemptId: string,
): void {
  if (run.activations.some(({ id }) => id === activation.id)) {
    fail('DUPLICATE_ACTIVATION_ID', 'activation ID already exists');
  }
  if (run.attempts.some(({ id }) => id === attemptId)) {
    fail('DUPLICATE_ATTEMPT_ID', 'attempt ID already exists');
  }
  deactivateAll(run);
  run.activations.push({ ...activation, status: 'active' });
  run.attempts.push({
    id: attemptId,
    activationId: activation.id,
    number: 1,
    status: 'running',
  });
  run.state.activeActivationId = String(activation.id);
}

export function applyWorkflowEvent<T>(input: T, eventInput: unknown): T {
  const current = mutableRun(input);
  const event = eventInput as MutableRecord;
  if (terminalStatuses.has(current.state.status)) {
    if (event.type === 'observe') {
      return input;
    }
    fail('TERMINAL_STATE_CLOSED', 'terminal workflows reject further transitions');
  }

  const run = structuredClone(current);
  switch (event.type) {
    case 'observe':
      assertWorkflowInvariants(run);
      return run as T;
    case 'advance': {
      const expected = run.revision.nextNodeById[run.state.currentNodeId];
      if (
        event.from !== run.state.currentNodeId
        || event.to !== expected
        || typeof event.to !== 'string'
      ) {
        fail('NON_MONOTONIC_CURRENT', 'current may only advance to its immediate successor');
      }
      if (run.state.activeCollaborationFrame !== null) {
        fail('COLLABORATION_IN_PROGRESS', 'current cannot advance during collaboration');
      }
      if (run.activations.some(({ id }) => id === event.activationId)) {
        fail('DUPLICATE_ACTIVATION_ID', 'activation ID already exists');
      }
      if (run.attempts.some(({ id }) => id === event.attemptId)) {
        fail('DUPLICATE_ATTEMPT_ID', 'attempt ID already exists');
      }
      const activationId = run.state.activeActivationId;
      const outcome = activationId === null
        ? undefined
        : run.records.outcomeByActivation[activationId];
      const failedAttempt = run.attempts.some(
        (attempt) => attempt.activationId === activationId && attempt.status === 'failed',
      );
      const delivery = run.records.deliveryByActivation[String(activationId)];
      const exactGate = delivery === undefined
        ? null
        : exactGateDecision(
            run,
            String(activationId),
            String(delivery.commit),
          );
      const exactGatesComplete = exactGate?.type === 'finish'
        && exactGate.status === '__gates_complete__';
      const barrierPending = (
        outcome?.type !== 'completed'
        || delivery === undefined
        || (
          exactGate === null
            ? !run.records.requiredGatePassedActivationIds.includes(
                String(activationId),
              )
            : !exactGatesComplete
        )
      ) || (
        failedAttempt
        && !run.records.restoredActivationIds.includes(String(activationId))
      );
      if (barrierPending) {
        fail('ADVANCE_BARRIER_PENDING', 'delivery, gate, or restore is incomplete');
      }
      const deliveryCommit = run.records.deliveryByActivation[
        String(activationId)
      ]?.commit;
      if (event.startHead !== undefined && event.startHead !== deliveryCommit) {
        fail(
          'ACTIVATION_START_HEAD_MISMATCH',
          'flow-next activation must start from the predecessor delivery',
        );
      }
      addActivationAndAttempt(run, {
        id: event.activationId,
        nodeId: event.to,
        role: 'mainline',
        cause: 'flow_next',
        startHead: deliveryCommit,
      }, String(event.attemptId));
      run.state.currentNodeId = event.to;
      break;
    }
    case 'retry_started': {
      if (run.attempts.some(({ id }) => id === event.attemptId)) {
        fail('DUPLICATE_ATTEMPT_ID', 'attempt ID already exists');
      }
      const attempts = run.attempts.filter(
        ({ activationId }) => activationId === event.activationId,
      );
      if (
        attempts.length === 0
        || attempts.at(-1)?.status !== 'failed'
        || event.activationId !== run.state.activeActivationId
      ) {
        fail('INVALID_RETRY', 'retry requires the failed active activation');
      }
      if (!run.records.retryApprovedActivationIds.includes(String(event.activationId))) {
        fail('RETRY_NOT_APPROVED', 'retry has no frozen approval fact');
      }
      if (!run.records.restoredActivationIds.includes(String(event.activationId))) {
        fail('RETRY_NOT_RESTORED', 'retry cannot start before restore completes');
      }
      const activation = activeActivation(run);
      const nodeId = String(activation?.nodeId);
      const maximum = run.revision.failurePolicyByNode?.[nodeId]?.maxAttempts;
      if (typeof maximum !== 'number' || attempts.length >= maximum) {
        fail('RETRY_ATTEMPTS_EXHAUSTED', 'retry exceeds the frozen attempt limit');
      }
      run.attempts.push({
        id: event.attemptId,
        activationId: event.activationId,
        number: attempts.length + 1,
        status: 'running',
      });
      break;
    }
    case 'collaboration_requested': {
      const active = activeActivation(run);
      if (active?.role === 'collaborator') {
        fail('NESTED_COLLABORATION', 'a collaborator cannot request collaboration');
      }
      if (run.state.activeCollaborationFrame !== null || active?.role !== 'mainline') {
        fail('INVALID_COLLABORATION_REQUEST', 'collaboration request is not admissible');
      }
      const authorization =
        run.revision.collaborationByRequester[run.state.currentNodeId];
      if (
        authorization === undefined
        || authorization.collaboratorNodeId !== event.collaboratorNodeId
      ) {
        fail('INVALID_COLLABORATION_REQUEST', 'request is outside frozen authorization');
      }
      const round = (run.state.collaborationRounds[run.state.currentNodeId] ?? 0) + 1;
      if (round > Number(authorization.maxRounds)) {
        fail('COLLABORATION_ROUNDS_EXCEEDED', 'collaboration limit has been reached');
      }
      const outcome = run.records.outcomeByActivation[
        String(run.state.activeActivationId)
      ];
      if (outcome?.type !== 'collaboration_requested') {
        fail(
          'COLLABORATION_OUTCOME_REQUIRED',
          'collaboration requires a verified structured outcome',
        );
      }
      if (!isCompleteCollaborationIssue(outcome.issue)) {
        fail('INVALID_COLLABORATION_ISSUE', 'collaboration issue is incomplete');
      }
      run.state.collaborationRounds[run.state.currentNodeId] = round;
      run.state.activeCollaborationFrame = {
        id: event.frameId,
        requesterActivationId: run.state.activeActivationId,
        requesterNodeId: run.state.currentNodeId,
        collaboratorNodeId: event.collaboratorNodeId,
        round,
        ...(typeof authorization.roleReviewPolicyId === 'string'
          ? { roleReviewPolicyId: authorization.roleReviewPolicyId }
          : {}),
      };
      run.records.collaborationRequestByFrame[String(event.frameId)] = outcome;
      break;
    }
    case 'collaborator_activated': {
      const frame = frameOf(run);
      if (frame === null || frame.id !== event.frameId) {
        fail('INVALID_COLLABORATION_FRAME', 'collaboration frame does not match');
      }
      if (
        activeActivation(run)?.role === 'collaborator'
        && activeActivation(run)?.collaborationFrameId === frame.id
      ) {
        fail('COLLABORATOR_ALREADY_ACTIVATED', 'collaborator is already active');
      }
      const frameId = String(frame.id);
      const admitted = run.records.admissionByFrame[frameId]?.disposition === 'admit';
      const reviewReady = frame.roleReviewPolicyId === undefined
        || run.records.roleReviewByFrame[frameId] !== undefined;
      const historicalReady = run.activations.some((activation) =>
        activation.nodeId === frame.collaboratorNodeId
        && activation.role === 'mainline'
        && run.records.outcomeByActivation[String(activation.id)]?.type === 'completed'
        && run.records.deliveryByActivation[String(activation.id)] !== undefined
        && run.records.requiredGatePassedActivationIds.includes(String(activation.id)));
      if (
        !run.records.hardCheckPassedFrameIds.includes(frameId)
        || run.records.checkpointByFrame[frameId] === undefined
        || !reviewReady
        || !admitted
        || !historicalReady
      ) {
        fail(
          'COLLABORATION_ACTIVATION_NOT_ADMITTED',
          'collaboration admission prerequisites are incomplete',
        );
      }
      const checkpointCommit = run.records.checkpointByFrame[frameId]?.commit;
      if (event.startHead !== undefined && event.startHead !== checkpointCommit) {
        fail(
          'ACTIVATION_START_HEAD_MISMATCH',
          'collaborator activation must start from the collaboration checkpoint',
        );
      }
      addActivationAndAttempt(run, {
        id: event.activationId,
        nodeId: frame.collaboratorNodeId,
        role: 'collaborator',
        cause: 'collaboration_target',
        collaborationFrameId: frame.id,
        startHead: checkpointCommit,
      }, String(event.attemptId));
      break;
    }
    case 'returned_to_current': {
      const frame = frameOf(run);
      if (frame === null || frame.id !== event.frameId) {
        fail('INVALID_COLLABORATION_FRAME', 'collaboration frame does not match');
      }
      const frameId = String(frame.id);
      const delivery = run.records.collaborationDeliveryByFrame[frameId];
      const returnReady =
        run.records.admissionByFrame[frameId]?.disposition === 'return_to_requester'
        || (
          delivery !== undefined
          && delivery.requiredGatesPassed === true
        );
      if (!returnReady) {
        fail(
          'COLLABORATION_RETURN_NOT_READY',
          'collaboration delivery and required gates are incomplete',
        );
      }
      const returnHead = delivery?.commit
        ?? run.records.checkpointByFrame[frameId]?.commit;
      if (event.startHead !== undefined && event.startHead !== returnHead) {
        fail(
          'ACTIVATION_START_HEAD_MISMATCH',
          'collaboration return must start from its delivery boundary',
        );
      }
      addActivationAndAttempt(run, {
        id: event.activationId,
        nodeId: run.state.currentNodeId,
        role: 'mainline',
        cause: 'collaboration_return',
        collaborationFrameId: frame.id,
        startHead: returnHead,
      }, String(event.attemptId));
      run.state.activeCollaborationFrame = null;
      break;
    }
    case 'effect_started':
      if (run.state.pendingEffect !== null) {
        fail('PENDING_EFFECT_EXISTS', 'a second effect cannot start');
      }
      if (typeof event.effect !== 'object' || event.effect === null) {
        fail('EFFECT_NOT_DECIDED', 'effect payload is invalid');
      }
      {
        const effect = event.effect as MutableRecord;
      if (run.state.status === 'Running') {
        let decision: SchedulingDecision;
        try {
          decision = nextSchedulingDecision(run);
        } catch {
          fail('EFFECT_NOT_DECIDED', 'effect has no matching scheduling decision');
        }
        const expectedEffectByDecision: Readonly<Record<string, string>> = {
          request_delivery:
            activeActivation(run)?.role === 'collaborator'
              ? 'collaboration_delivery'
              : 'delivery',
          request_gate: 'gate',
          request_checkpoint: 'checkpoint',
          start_attempt: 'start_process',
        };
        if (expectedEffectByDecision[decision.type] !== effect.kind) {
          fail('EFFECT_NOT_DECIDED', 'effect does not match the scheduling decision');
        }
        if (
          decision.type === 'request_gate'
          && (
            (decision.gateId !== undefined && effect.gateId !== decision.gateId)
            || (
              decision.gateId !== undefined
              && effect.activationId !== decision.activationId
            )
            || (
              decision.deliveryCommit !== undefined
              && effect.deliveryCommit !== decision.deliveryCommit
            )
          )
        ) {
          fail('EFFECT_NOT_DECIDED', 'gate effect identity is not the exact decision');
        }
      }
      if (
        (run.state.status === 'Preparing' && effect.kind !== 'prepare_worktree')
        || (run.state.status === 'Finalizing' && effect.kind !== 'finalize')
        || (
          run.state.status === 'Running'
          && (effect.kind === 'prepare_worktree' || effect.kind === 'finalize')
        )
        || run.state.status === 'WaitingForUser'
      ) {
        fail('EFFECT_NOT_DECIDED', 'effect does not match the unique scheduling decision');
      }
      run.state.pendingEffect = structuredClone(effect);
      }
      break;
    case 'effect_resolved': {
      const pending = run.state.pendingEffect;
      if (pending === null || pending.id !== event.effectId) {
        fail('UNKNOWN_EFFECT', 'effect result does not match the pending effect');
      }
      if (
        event.result !== 'succeeded'
        && event.result !== 'failed'
        && event.result !== 'unknown'
      ) {
        fail('INVALID_EFFECT_RESULT', 'effect result is outside the frozen result set');
      }
      const resolvedKind = pending.kind;
      run.state.pendingEffect = null;
      if (
        run.state.status === 'Preparing'
        && resolvedKind === 'prepare_worktree'
        && event.result === 'succeeded'
      ) {
        run.state.status = 'Running';
      } else if (
        run.state.status === 'Finalizing'
        && resolvedKind === 'finalize'
        && event.result === 'succeeded'
      ) {
        deactivateAll(run);
        run.state.activeActivationId = null;
        run.state.status = 'Completed';
      } else if (event.result === 'failed' || event.result === 'unknown') {
        deactivateAll(run);
        run.state.activeActivationId = null;
        run.state.status = event.result === 'failed' ? 'Failed' : 'Interrupted';
      }
      break;
    }
    case 'attempt_completed': {
      const attempt = [...run.attempts].reverse().find(
        (candidate) =>
          candidate.activationId === event.activationId
          && candidate.status === 'running',
      );
      if (!attempt) {
        fail('INVALID_ATTEMPT_COMPLETION', 'no running attempt exists');
      }
      attempt.status = 'completed';
      break;
    }
    case 'run_terminated':
      if (!terminalStatuses.has(String(event.status))) {
        fail('INVALID_TERMINAL_STATUS', 'run termination requires a terminal status');
      }
      deactivateAll(run);
      run.state.activeActivationId = null;
      run.state.status = String(event.status);
      break;
    default:
      fail('UNKNOWN_WORKFLOW_EVENT', 'workflow event type is unknown');
  }
  assertWorkflowInvariants(run);
  return run as T;
}
