type PendingEffectKind =
  | 'prepare_worktree'
  | 'start_process'
  | 'cancel_process'
  | 'write_artifact'
  | 'checkpoint'
  | 'collaboration_delivery'
  | 'delivery'
  | 'gate'
  | 'finalize';

interface PendingEffect {
  readonly schemaVersion: '1';
  readonly id: string;
  readonly kind: PendingEffectKind;
  readonly intentHash: string;
  readonly createdAtSequence: number;
}

type RecoveryResult =
  | { readonly disposition: 'completed'; readonly effectId: string }
  | { readonly disposition: 'continue_same_effect'; readonly effectId: string }
  | {
      readonly disposition: 'interrupted';
      readonly effectId: string;
      readonly reason: string;
    };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasString(proof: Readonly<Record<string, unknown>>, field: string): boolean {
  return typeof proof[field] === 'string' && String(proof[field]).length > 0;
}

function validCompletionProof(
  effect: PendingEffect,
  proof: Readonly<Record<string, unknown>>,
): boolean {
  switch (effect.kind) {
    case 'prepare_worktree':
      return hasString(proof, 'worktreeRealpath')
        && hasString(proof, 'branch')
        && /^[0-9a-f]{40}$/u.test(String(proof.baselineCommit));
    case 'start_process':
      return proof.started === true && isRecord(proof.terminalFact);
    case 'cancel_process':
      return proof.cancelRequested === true
        && Array.isArray(proof.signals)
        && Array.isArray(proof.survivingProcessIds)
        && proof.survivingProcessIds.length === 0;
    case 'write_artifact':
      return hasString(proof, 'finalPath')
        && typeof proof.sizeBytes === 'number'
        && proof.sizeBytes >= 0
        && /^sha256:[0-9a-f]{64}$/u.test(String(proof.contentHash));
    case 'checkpoint':
      return proof.ownershipEffectId === effect.id
        && /^[0-9a-f]{40}$/u.test(String(proof.commit))
        && /^[0-9a-f]{40}$/u.test(String(proof.parent));
    case 'collaboration_delivery':
      return proof.ownershipEffectId === effect.id
        && hasString(proof, 'frameId')
        && hasString(proof, 'activationId')
        && /^[0-9a-f]{40}$/u.test(String(proof.commit))
        && /^[0-9a-f]{40}$/u.test(String(proof.parent));
    case 'delivery':
      return proof.ownershipEffectId === effect.id
        && hasString(proof, 'activationId')
        && /^sha256:[0-9a-f]{64}$/u.test(String(proof.proposalHash))
        && /^[0-9a-f]{40}$/u.test(String(proof.commit))
        && /^[0-9a-f]{40}$/u.test(String(proof.parent));
    case 'gate':
      return proof.gateResultEffectId === effect.id
        && hasString(proof, 'gateId')
        && /^sha256:[0-9a-f]{64}$/u.test(String(proof.definitionContentHash))
        && /^[0-9a-f]{40}$/u.test(String(proof.commit));
    case 'finalize':
      return hasString(proof, 'runResultId')
        && Number.isSafeInteger(proof.terminalAuditSequence)
        && proof.committedAtomically === true;
  }
}

export function reconcilePendingEffect(input: {
  readonly effect: PendingEffect;
  readonly proof: unknown;
  readonly execute: (effect: PendingEffect) => unknown;
}): RecoveryResult {
  const { effect } = input;
  if (
    !isRecord(input.proof)
    || input.proof.effectId !== effect.id
    || input.proof.intentHash !== effect.intentHash
    || input.proof.kind !== effect.kind
  ) {
    return {
      disposition: 'interrupted',
      effectId: effect.id,
      reason: 'effect completion proof is unknown or conflicts with its intent',
    };
  }
  if (
    effect.kind === 'cancel_process'
    && input.proof.cancelRequested === true
    && input.proof.ownershipConfirmed === true
    && Array.isArray(input.proof.survivingProcessIds)
    && input.proof.survivingProcessIds.length > 0
  ) {
    input.execute(effect);
    return { disposition: 'continue_same_effect', effectId: effect.id };
  }
  if (!validCompletionProof(effect, input.proof)) {
    return {
      disposition: 'interrupted',
      effectId: effect.id,
      reason: 'effect completion proof is unknown or incomplete',
    };
  }
  return { disposition: 'completed', effectId: effect.id };
}

interface FailurePolicy {
  readonly schemaVersion: '1';
  readonly maxAttempts: number;
  readonly retryApproval: 'automatic' | 'human';
  readonly onExhausted: 'fail' | 'wait_for_user';
}

export function planRetry(input: {
  readonly activationId: string;
  readonly attemptCount: number;
  readonly failurePolicy: FailurePolicy;
  readonly restored: boolean;
  readonly humanApproved: boolean;
}):
  | { readonly type: 'restore'; readonly activationId: string }
  | { readonly type: 'wait_for_user' }
  | { readonly type: 'finish'; readonly status: 'Failed' }
  | {
      readonly type: 'start_attempt';
      readonly activationId: string;
      readonly attemptNumber: number;
    } {
  if (
    !Number.isSafeInteger(input.failurePolicy.maxAttempts)
    || input.failurePolicy.maxAttempts < 1
    || !Number.isSafeInteger(input.attemptCount)
    || input.attemptCount < 1
  ) {
    throw new Error('retry policy and attempt count must be positive integers');
  }
  if (input.attemptCount >= input.failurePolicy.maxAttempts) {
    return input.failurePolicy.onExhausted === 'wait_for_user'
      ? { type: 'wait_for_user' }
      : { type: 'finish', status: 'Failed' };
  }
  if (!input.restored) {
    return { type: 'restore', activationId: input.activationId };
  }
  if (
    input.failurePolicy.retryApproval === 'human'
    && !input.humanApproved
  ) {
    return { type: 'wait_for_user' };
  }
  return {
    type: 'start_attempt',
    activationId: input.activationId,
    attemptNumber: input.attemptCount + 1,
  };
}

export function planCancellation(input: {
  readonly runStatus: string;
  readonly pendingEffect: { readonly id: string; readonly kind: string } | null;
  readonly activeProcess: {
    readonly effectId: string;
    readonly processId: string;
    readonly survivingProcessIds?: readonly number[];
  } | null;
}):
  | { readonly type: 'finish'; readonly status: 'Cancelled' }
  | { readonly type: 'await_effect'; readonly effectId: string }
  | {
      readonly type: 'cancel_process';
      readonly effectId: string;
      readonly processId: string;
    } {
  if (!['Preparing', 'Running', 'WaitingForUser', 'Finalizing'].includes(
    input.runStatus,
  )) {
    throw new Error('run cannot be cancelled from its current lifecycle status');
  }
  if (input.pendingEffect !== null) {
    return { type: 'await_effect', effectId: input.pendingEffect.id };
  }
  if (input.activeProcess !== null) {
    return {
      type: 'cancel_process',
      effectId: input.activeProcess.effectId,
      processId: input.activeProcess.processId,
    };
  }
  return { type: 'finish', status: 'Cancelled' };
}

interface FinalizationInput {
  readonly runId: string;
  readonly branch: string;
  readonly finalHead: string;
  readonly status: string;
  readonly activeActivationId: string | null;
  readonly activeCollaborationFrame: unknown | null;
  readonly pendingEffect: unknown | null;
  readonly workspaceCompliant: boolean;
  readonly lastNodeDelivered: boolean;
  readonly requiredGates: readonly {
    readonly gateId: string;
    readonly commit: string;
    readonly passed: boolean;
    readonly evidence: readonly string[];
  }[];
  readonly commits: readonly {
    readonly kind: string;
    readonly commit: string;
  }[];
  readonly changeSummary: {
    readonly filesChanged: number;
    readonly insertions: number;
    readonly deletions: number;
  };
  readonly evidenceRefs: readonly string[];
}

export function finalizeRun(input: FinalizationInput) {
  if (input.status !== 'Finalizing') {
    throw new Error('run must be Finalizing before producing a result');
  }
  if (input.activeActivationId !== null) {
    throw new Error('active activation prevents finalization');
  }
  if (input.activeCollaborationFrame !== null) {
    throw new Error('active collaboration frame prevents finalization');
  }
  if (input.pendingEffect !== null) {
    throw new Error('pending effect prevents finalization');
  }
  if (!input.workspaceCompliant) {
    throw new Error('workspace policy prevents finalization');
  }
  if (!input.lastNodeDelivered) {
    throw new Error('last node delivery is incomplete');
  }
  if (input.requiredGates.some(({ passed }) => !passed)) {
    throw new Error('required gate is incomplete or failed');
  }
  if (!/^[0-9a-f]{40}$/u.test(input.finalHead)) {
    throw new Error('final HEAD must be a full commit SHA');
  }
  return {
    schemaVersion: '1' as const,
    runId: input.runId,
    status: 'Completed' as const,
    branch: input.branch,
    finalHead: input.finalHead,
    commits: structuredClone(input.commits),
    changeSummary: structuredClone(input.changeSummary),
    evidenceRefs: [...input.evidenceRefs],
  };
}
