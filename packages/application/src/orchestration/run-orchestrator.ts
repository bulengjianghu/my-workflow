import {
  applyWorkflowEvent,
  canonicalHash,
  nextSchedulingDecision,
  type SchedulingDecision,
} from '@my-workflow/core';

import { createHumanDecisionPoint } from '../run/human-decision.js';
import type {
  JsonObject,
  RunEffectExecutor,
  RunOrchestrationStore,
  StoredRunFacts,
} from './ports.js';
import {
  reduceRunFacts,
  type ReducedRunView,
} from './run-fact-reducer.js';

const TERMINAL_STATUSES = new Set([
  'Completed',
  'Failed',
  'Cancelled',
  'Interrupted',
]);

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function nextSequence(run: StoredRunFacts): number {
  return run.audit.reduce<number>((maximum, fact) => {
    const sequence = record(fact).sequence;
    return typeof sequence === 'number' && Number.isSafeInteger(sequence)
      ? Math.max(maximum, sequence)
      : maximum;
  }, 0) + 1;
}

function activeActivation(run: ReducedRunView): Readonly<Record<string, unknown>> {
  const activation = run.activations.find(
    ({ id }) => id === run.state.activeActivationId,
  );
  if (activation === undefined) {
    throw new Error('active activation is missing from persisted facts');
  }
  return activation;
}

function initialAttemptDecision(run: ReducedRunView): JsonObject | undefined {
  const activationId = String(run.state.activeActivationId ?? '');
  if (activationId.length === 0) return undefined;
  if (record(run.records.outcomeByActivation)[activationId] !== undefined) {
    return undefined;
  }
  const attempt = [...run.attempts].reverse().find(
    ({ activationId: owner }) => owner === activationId,
  );
  if (attempt?.status !== 'running') return undefined;
  const alreadyFinished = run.effects.some(({ intent, result }) =>
    record(intent).kind === 'start_process'
    && record(intent).attemptId === attempt.id
    && result !== null);
  return alreadyFinished
    ? undefined
    : {
      type: 'start_attempt',
      activationId,
      attemptId: String(attempt.id),
    };
}

function effectMatches(
  run: ReducedRunView,
  kind: string,
  activationId: string,
  gateId?: string,
  commit?: string,
): { readonly intent: unknown; readonly result: unknown | null } | undefined {
  return [...run.effects].reverse().find(({ intent }) => {
    const value = record(intent);
    return value.kind === kind
      && value.activationId === activationId
      && (gateId === undefined || value.gateId === gateId)
      && (
        commit === undefined
        || value.deliveryCommit === commit
        || value.commit === commit
      );
  });
}

function succeeded(result: unknown): boolean {
  const value = record(result);
  return value.status === undefined
    ? value.bootstrapId !== undefined || value.worktreeId !== undefined
      || value.cleaned === true
    : value.status === 'passed' || value.status === 'succeeded';
}

function prerequisiteDecision(
  run: ReducedRunView,
): JsonObject | undefined {
  const snapshot = record(run.snapshot);
  const bootstrapDefinitionId = snapshot.bootstrapDefinitionId;
  if (typeof bootstrapDefinitionId === 'string') {
    if (run.state.activeActivationId === null) return undefined;
    const activation = activeActivation(run);
    const activationId = String(activation.id);
    const startHead = String(activation.startHead ?? '');
    const recordedBootstrap = record(
      record(run.records.runBootstrapByCommit)[startHead],
    );
    const bootstrap = effectMatches(
      run,
      'workspace_bootstrap',
      activationId,
      undefined,
      startHead,
    );
    if (
      bootstrap === undefined
      && Object.keys(recordedBootstrap).length === 0
    ) {
      return {
        type: 'bootstrap_workspace',
        activationId,
        target: 'run_worktree',
        commit: startHead,
      };
    }
    if (bootstrap?.result === null) return undefined;
    if (
      bootstrap?.result !== undefined
      && !succeeded(bootstrap.result)
    ) return { type: 'finish', status: 'Failed' };
  }

  const uncleanedGate = [...run.effects].find(({ intent, result }) => {
    const value = record(intent);
    if (value.kind !== 'gate' || result === null) return false;
    if (effectMatches(
      run,
      'prepare_validation_worktree',
      String(value.activationId),
      String(value.gateId),
      String(value.deliveryCommit ?? value.commit),
    ) === undefined) return false;
    return effectMatches(
      run,
      'cleanup_validation_worktree',
      String(value.activationId),
      String(value.gateId),
      String(value.deliveryCommit ?? value.commit),
    ) === undefined;
  });
  if (uncleanedGate !== undefined) {
    const intent = record(uncleanedGate.intent);
    return {
      type: 'cleanup_validation',
      activationId: intent.activationId,
      gateId: intent.gateId,
      deliveryCommit: intent.deliveryCommit ?? intent.commit,
    };
  }

  const failedValidationBootstrap = [...run.effects].find(({ intent, result }) => {
    const value = record(intent);
    if (
      value.kind !== 'workspace_bootstrap'
      || value.target !== 'validation_worktree'
      || result === null
      || succeeded(result)
    ) return false;
    return effectMatches(
      run,
      'cleanup_validation_worktree',
      String(value.activationId),
      String(value.gateId),
      String(value.deliveryCommit ?? value.commit),
    ) === undefined;
  });
  if (failedValidationBootstrap !== undefined) {
    const intent = record(failedValidationBootstrap.intent);
    return {
      type: 'cleanup_validation',
      activationId: intent.activationId,
      gateId: intent.gateId,
      deliveryCommit: intent.deliveryCommit ?? intent.commit,
    };
  }
  return undefined;
}

function decide(run: ReducedRunView): SchedulingDecision | JsonObject {
  const prerequisite = prerequisiteDecision(run);
  if (prerequisite !== undefined) return prerequisite;
  const initial = initialAttemptDecision(run);
  if (initial !== undefined) return initial;
  const decision = nextSchedulingDecision(run);
  if (decision.type !== 'request_gate' || decision.gateId === undefined) {
    return decision;
  }
  if (typeof record(run.snapshot).bootstrapDefinitionId !== 'string') {
    return decision;
  }
  const activationId = decision.activationId;
  const gateId = decision.gateId;
  const deliveryCommit = String(decision.deliveryCommit);
  const prepared = effectMatches(
    run,
    'prepare_validation_worktree',
    activationId,
    gateId,
    deliveryCommit,
  );
  if (prepared === undefined) {
    return {
      type: 'prepare_validation',
      activationId,
      gateId,
      deliveryCommit,
    };
  }
  if (prepared.result === null) return decision;
  const bootstrapped = effectMatches(
    run,
    'workspace_bootstrap',
    activationId,
    gateId,
    deliveryCommit,
  );
  if (bootstrapped === undefined) {
    return {
      type: 'bootstrap_validation',
      activationId,
      gateId,
      deliveryCommit,
      target: 'validation_worktree',
    };
  }
  if (bootstrapped.result === null || !succeeded(bootstrapped.result)) {
    return decision;
  }
  return decision;
}

function eventFromTerminalOutcome(
  run: ReducedRunView,
  idGenerator: () => string,
): JsonObject | undefined {
  if (run.state.activeCollaborationFrame !== null) return undefined;
  const activationId = String(run.state.activeActivationId ?? '');
  const outcome = record(record(run.records.outcomeByActivation)[activationId]);
  if (outcome.type === 'collaboration_requested') {
    const authorization = record(
      record(run.revision.collaborationByRequester)[
        String(run.state.currentNodeId)
      ],
    );
    const collaboratorNodeId = authorization.collaboratorNodeId;
    if (typeof collaboratorNodeId !== 'string') {
      throw new Error('collaboration outcome has no frozen historical target');
    }
    return {
      type: 'collaboration_requested',
      frameId: idGenerator(),
      collaboratorNodeId,
    };
  }
  if (outcome.type === 'cancelled') {
    return { type: 'run_terminated', status: 'Cancelled' };
  }
  if (outcome.type === 'failed') {
    return { type: 'run_terminated', status: 'Failed' };
  }
  return undefined;
}

function effectKind(
  run: ReducedRunView,
  decision: Readonly<Record<string, unknown>>,
): string | undefined {
  switch (decision.type) {
    case 'start_attempt':
      return 'start_process';
    case 'request_delivery':
      return activeActivation(run).role === 'collaborator'
        ? 'collaboration_delivery'
        : 'delivery';
    case 'request_gate':
      return 'gate';
    case 'bootstrap_workspace':
    case 'bootstrap_validation':
      return 'workspace_bootstrap';
    case 'prepare_validation':
      return 'prepare_validation_worktree';
    case 'cleanup_validation':
      return 'cleanup_validation_worktree';
    case 'request_checkpoint':
      return 'checkpoint';
    case 'request_collaboration_check':
    case 'request_role_review':
    case 'restore':
      return 'write_artifact';
    case 'finalize':
      return 'finalize';
    default:
      return undefined;
  }
}

function intentFor(input: {
  readonly id: string;
  readonly run: ReducedRunView;
  readonly decision: Readonly<Record<string, unknown>>;
  readonly kind: string;
  readonly sequence: number;
  readonly createdAt: string;
}): JsonObject {
  const activationId = String(
    input.decision.activationId
    ?? input.run.state.activeActivationId
    ?? '',
  );
  const activation = input.run.activations.find(({ id }) => id === activationId);
  const node = input.run.revision.nodes instanceof Array
    ? input.run.revision.nodes
      .map(record)
      .find(({ id }) => id === activation?.nodeId)
    : undefined;
  const delivery = record(
    record(input.run.records.deliveryByActivation)[activationId],
  );
  const body = {
    schemaVersion: '1',
    id: input.id,
    kind: input.kind,
    decisionType: input.decision.type,
    runId: input.run.runId,
    ...(activationId.length === 0 ? {} : { activationId }),
    ...(input.decision.attemptId === undefined
      ? {}
      : { attemptId: input.decision.attemptId }),
    ...(input.decision.frameId === undefined
      ? (
        input.run.state.activeCollaborationFrame === null
          ? {}
          : {
            frameId: record(input.run.state.activeCollaborationFrame).id,
          }
      )
      : { frameId: input.decision.frameId }),
    ...(input.kind === 'gate'
      ? {
        gateId: String(
          input.decision.gateId
          ?? (Array.isArray(node?.gateIds) ? node.gateIds[0] : ''),
        ),
        deliveryCommit: String(
          input.decision.deliveryCommit ?? input.decision.commit
          ?? delivery.commit ?? '',
        ),
        commit: String(
          input.decision.deliveryCommit ?? input.decision.commit
          ?? delivery.commit ?? '',
        ),
      }
      : {}),
    ...([
      'workspace_bootstrap',
      'prepare_validation_worktree',
      'cleanup_validation_worktree',
    ].includes(input.kind)
      ? {
          ...(input.decision.target === undefined
            ? {}
            : { target: input.decision.target }),
          ...(input.decision.gateId === undefined
            ? {}
            : { gateId: input.decision.gateId }),
          ...(input.decision.deliveryCommit === undefined
            ? {}
            : { deliveryCommit: input.decision.deliveryCommit }),
          ...(input.decision.commit === undefined
            && input.decision.deliveryCommit === undefined
            ? {}
            : {
                commit: input.decision.commit
                  ?? input.decision.deliveryCommit,
              }),
          ...(record(input.run.snapshot).bootstrapDefinitionId === undefined
            ? {}
            : {
                bootstrapDefinitionId:
                  record(input.run.snapshot).bootstrapDefinitionId,
              }),
        }
      : {}),
    createdAtSequence: input.sequence,
    createdAt: input.createdAt,
  };
  return {
    ...body,
    intentHash: canonicalHash(body, '1'),
  };
}

function stateAfterResult(
  run: ReducedRunView,
  kind: string,
  result: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (
    kind === 'workspace_bootstrap'
    && result.target === 'run_worktree'
    && !succeeded(result)
  ) {
    return {
      ...run.state,
      status: 'Failed',
      activeActivationId: null,
      pendingEffect: null,
    };
  }
  if (kind === 'cleanup_validation_worktree') {
    const activationId = String(result.activationId ?? '');
    const gateId = String(result.gateId ?? '');
    const commit = String(result.deliveryCommit ?? result.commit ?? '');
    const bootstrap = effectMatches(
      run,
      'workspace_bootstrap',
      activationId,
      gateId,
      commit,
    );
    if (
      bootstrap?.result !== null
      && bootstrap?.result !== undefined
      && !succeeded(bootstrap.result)
    ) {
      return {
        ...run.state,
        status: 'Failed',
        activeActivationId: null,
        pendingEffect: null,
      };
    }
    const gate = effectMatches(run, 'gate', activationId, gateId, commit);
    const gateEffectResult = record(gate?.result);
    const gateResult = record(gateEffectResult.gateResult);
    if (gateResult.status !== undefined && gateResult.status !== 'passed') {
      if (gateEffectResult.onFailure === 'wait_for_user') {
        return { ...run.state, status: 'WaitingForUser', pendingEffect: null };
      }
      if (
        gateEffectResult.required === true
        || gateEffectResult.onFailure === 'fail'
      ) {
        return {
          ...run.state,
          status: 'Failed',
          activeActivationId: null,
          pendingEffect: null,
        };
      }
    }
  }
  if (kind === 'finalize') {
    if (result.runResult === undefined) {
      throw new Error('finalize effect completed without a RunResult');
    }
    return {
      ...run.state,
      status: 'Completed',
      activeActivationId: null,
      activeCollaborationFrame: null,
      pendingEffect: null,
    };
  }
  if (kind === 'gate') {
    const gateResult = record(result.gateResult);
    const validationPrepared = effectMatches(
      run,
      'prepare_validation_worktree',
      String(result.activationId ?? ''),
      String(result.gateId ?? ''),
      String(result.deliveryCommit ?? result.commit ?? ''),
    ) !== undefined;
    if (
      !validationPrepared
      && gateResult.status !== 'passed'
      && result.onFailure === 'wait_for_user'
    ) {
      return {
        ...run.state,
        status: 'WaitingForUser',
        pendingEffect: null,
      };
    }
    if (
      !validationPrepared
      && gateResult.status !== 'passed'
      && (result.required === true || result.onFailure === 'fail')
    ) {
      return {
        ...run.state,
        status: 'Failed',
        activeActivationId: null,
        pendingEffect: null,
      };
    }
  }
  return { ...run.state, pendingEffect: null };
}

function openDecision(
  run: ReducedRunView,
  openedAtSequence: number,
): ReturnType<typeof createHumanDecisionPoint> {
  const existing = record(run.records.openDecisionPoint);
  if (typeof existing.id === 'string') {
    return existing as unknown as ReturnType<typeof createHumanDecisionPoint>;
  }
  const activationId = String(run.state.activeActivationId ?? '');
  const activation = run.activations.find(({ id }) => id === activationId);
  const node = Array.isArray(run.revision.nodes)
    ? run.revision.nodes.map(record).find(({ id }) => id === activation?.nodeId)
    : undefined;
  const policyIds = Array.isArray(node?.decisionPolicyIds)
    ? node.decisionPolicyIds.map(String)
    : [];
  const policies = record(run.revision.decisionPolicies);
  const policy = policyIds
    .map((id) => record(policies[id]))
    .find(({ id }) => typeof id === 'string');
  if (policy === undefined) {
    throw new Error('WaitingForUser requires a frozen DecisionPolicy definition');
  }
  const frame = record(run.state.activeCollaborationFrame);
  const frameId = typeof frame.id === 'string' ? frame.id : undefined;
  const checkpoint = frameId === undefined
    ? record(record(run.records.deliveryByActivation)[activationId])
    : record(record(run.records.checkpointByFrame)[frameId]);
  if (
    typeof checkpoint.effectId !== 'string'
    || typeof checkpoint.commit !== 'string'
  ) {
    throw new Error('WaitingForUser requires a completed durable checkpoint');
  }
  return createHumanDecisionPoint({
    runId: run.runId,
    reason: policy.reason as Parameters<
      typeof createHumanDecisionPoint
    >[0]['reason'],
    responsibleActivationId: activationId,
    openedAtSequence,
    options: Array.isArray(policy.options)
      ? policy.options as Parameters<
        typeof createHumanDecisionPoint
      >[0]['options']
      : [],
    checkpoint: {
      effectId: checkpoint.effectId,
      commit: checkpoint.commit,
    },
  });
}

function recordsWithOpenDecision(
  run: ReducedRunView,
  point: ReturnType<typeof createHumanDecisionPoint>,
): Readonly<Record<string, unknown>> {
  return {
    ...run.records,
    openDecisionPoint: structuredClone(point),
    decisionPoints: {
      ...record(run.records.decisionPoints),
      [point.id]: structuredClone(point),
    },
    decisionResponses: Array.isArray(run.records.decisionResponses)
      ? structuredClone(run.records.decisionResponses)
      : [],
  };
}

function publicResult(run: StoredRunFacts): JsonObject {
  if (run.runResult !== undefined) return record(run.runResult);
  const state = record(run.state);
  return {
    runId: run.runId,
    status: String(state.status ?? 'Unknown'),
    ...(typeof record(record(run.records).openDecisionPoint).id === 'string'
      ? {
          decisionPoint: structuredClone(
            record(record(run.records).openDecisionPoint),
          ),
        }
      : {}),
    ...(state.pendingEffect === null || state.pendingEffect === undefined
      ? {}
      : { pendingEffectId: String(record(state.pendingEffect).id ?? '') }),
  };
}

function internalEvent(
  decision: Readonly<Record<string, unknown>>,
  run: StoredRunFacts,
  idGenerator: () => string,
): JsonObject | undefined {
  const records = record(run.records);
  const state = record(run.state);
  switch (decision.type) {
    case 'start_attempt':
      return decision.attemptId === undefined
        ? {
          type: 'retry_started',
          activationId: decision.activationId,
          attemptId: idGenerator(),
        }
        : undefined;
    case 'advance':
      {
        const activationId = String(state.activeActivationId);
        const delivery = record(
          record(records.deliveryByActivation)[activationId],
        );
      return {
        type: 'advance',
        from: decision.from,
        to: decision.to,
        activationId: idGenerator(),
        attemptId: idGenerator(),
        startHead: delivery.commit,
      };
      }
    case 'activate_collaborator':
      {
        const checkpoint = record(
          record(records.checkpointByFrame)[String(decision.frameId)],
        );
      return {
        type: 'collaborator_activated',
        frameId: decision.frameId,
        activationId: idGenerator(),
        attemptId: idGenerator(),
        startHead: checkpoint.commit,
      };
      }
    case 'return_to_current':
      {
        const frameId = String(decision.frameId);
        const delivery = record(
          record(records.collaborationDeliveryByFrame)[frameId],
        );
        const checkpoint = record(
          record(records.checkpointByFrame)[frameId],
        );
      return {
        type: 'returned_to_current',
        frameId: decision.frameId,
        activationId: idGenerator(),
        attemptId: idGenerator(),
        startHead: delivery.commit ?? checkpoint.commit,
      };
      }
    default:
      return undefined;
  }
}

export interface RunOrchestrator {
  advanceRun(command: {
    readonly runId: string;
    readonly commandId?: string;
    readonly maxSteps?: number;
  }): Promise<JsonObject>;
  runUntilStable(command: {
    readonly runId: string;
    readonly commandId?: string;
    readonly maxSteps?: number;
  }): Promise<JsonObject>;
}

export function createRunOrchestrator(dependencies: {
  readonly runStore: RunOrchestrationStore;
  readonly effectExecutor: RunEffectExecutor;
  readonly idGenerator: () => string;
  readonly clock: () => Date;
}): RunOrchestrator {
  const advanceRun: RunOrchestrator['advanceRun'] = async ({ runId }) => {
    const stored = await dependencies.runStore.getRun(runId);
    if (stored === undefined) throw new Error(`run not found: ${runId}`);
    const run = reduceRunFacts(stored);
    const status = String(run.state.status);
    if (
      TERMINAL_STATUSES.has(status)
      || status === 'WaitingForUser'
      || run.state.pendingEffect !== null
    ) {
      return publicResult(run);
    }

    const outcomeEvent = eventFromTerminalOutcome(
      run,
      dependencies.idGenerator,
    );
    if (outcomeEvent !== undefined) {
      const next = applyWorkflowEvent(run, outcomeEvent);
      const persisted = await dependencies.runStore.commitEffectTransition({
        runId,
        expectedVersion: run.version,
        nextState: next.state,
        activations: next.activations,
        attempts: next.attempts,
        records: next.records,
        audit: {
          sequence: nextSequence(run),
          type: 'OutcomeTransitionApplied',
          event: outcomeEvent,
        },
      });
      return publicResult(persisted);
    }

    const decision = record(decide(run));
    if (
      decision.type === 'finish'
      || decision.type === 'await_effect'
    ) {
      return publicResult(run);
    }
    if (decision.type === 'wait_for_user') {
      const sequence = nextSequence(run);
      const point = openDecision(run, sequence);
      const persisted = await dependencies.runStore.commitEffectTransition({
        runId,
        expectedVersion: run.version,
        nextState: {
          ...run.state,
          status: 'WaitingForUser',
          pendingEffect: null,
        },
        records: recordsWithOpenDecision(run, point),
        audit: {
          sequence,
          type: 'HumanDecisionOpened',
          source: 'machine',
          decisionPointId: point.id,
          decisionPoint: point,
        },
      });
      return publicResult(persisted);
    }

    const internal = internalEvent(decision, run, dependencies.idGenerator);
    if (internal !== undefined) {
      const next = applyWorkflowEvent(run, internal);
      const persisted = await dependencies.runStore.commitEffectTransition({
        runId,
        expectedVersion: run.version,
        nextState: next.state,
        activations: next.activations,
        attempts: next.attempts,
        records: next.records,
        audit: {
          sequence: nextSequence(run),
          type: 'WorkflowTransitionApplied',
          decision,
          event: internal,
        },
      });
      return publicResult(persisted);
    }

    const kind = effectKind(run, decision);
    if (kind === undefined) {
      throw new Error(`unsupported scheduling decision: ${String(decision.type)}`);
    }
    const sequence = nextSequence(run);
    const effect = intentFor({
      id: dependencies.idGenerator(),
      run,
      decision,
      kind,
      sequence,
      createdAt: dependencies.clock().toISOString(),
    });
    const withIntent = await dependencies.runStore.commitEffectTransition({
      runId,
      expectedVersion: run.version,
      nextState: kind === 'finalize'
        ? {
          ...run.state,
          status: 'Finalizing',
          activeActivationId: null,
          activeCollaborationFrame: null,
          pendingEffect: effect,
        }
        : { ...run.state, pendingEffect: effect },
      audit: {
        sequence,
        type: 'EffectIntentRecorded',
        effectId: effect.id,
        effectKind: kind,
        decision,
      },
      effectIntent: effect,
    });

    let result: JsonObject;
    try {
      result = await dependencies.effectExecutor.execute({
        run: withIntent,
        effect,
        decision,
      });
    } catch (error) {
      const current = await dependencies.runStore.getRun(runId);
      if (current === undefined) throw error;
      const currentView = reduceRunFacts(current);
      if (
        TERMINAL_STATUSES.has(String(currentView.state.status))
        || currentView.records.cancellationRequested === true
      ) {
        return publicResult(currentView);
      }
      const unknownResult = {
        schemaVersion: '1',
        effectId: effect.id,
        kind,
        status: 'unknown',
        error: error instanceof Error ? error.message : String(error),
      };
      await dependencies.runStore.commitEffectTransition({
        runId,
        expectedVersion: currentView.version,
        nextState: {
          ...currentView.state,
          status: 'Interrupted',
          activeActivationId: null,
          pendingEffect: null,
        },
        audit: {
          sequence: nextSequence(currentView),
          type: 'EffectResultUnknown',
          effectId: effect.id,
        },
        effectResult: unknownResult,
      });
      throw error;
    }

    if (
      result.effectId !== effect.id
      || result.kind !== kind
      || (
        result.intentHash !== undefined
        && result.intentHash !== effect.intentHash
      )
    ) {
      throw new Error('effect result identity does not match its durable intent');
    }
    result = {
      ...result,
      intentHash: effect.intentHash,
      ...(result.activationId === undefined && effect.activationId !== undefined
        ? { activationId: effect.activationId }
        : {}),
      ...(result.gateId === undefined && effect.gateId !== undefined
        ? { gateId: effect.gateId }
        : {}),
      ...(result.deliveryCommit === undefined
        && effect.deliveryCommit !== undefined
        ? { deliveryCommit: effect.deliveryCommit }
        : {}),
      ...(result.target === undefined && effect.target !== undefined
        ? { target: effect.target }
        : {}),
    };
    const current = await dependencies.runStore.getRun(runId);
    if (current === undefined) throw new Error(`run not found: ${runId}`);
    const currentView = reduceRunFacts(current);
    if (
      TERMINAL_STATUSES.has(String(currentView.state.status))
      || currentView.records.cancellationRequested === true
    ) {
      return publicResult(currentView);
    }
    const completionSequence = nextSequence(currentView);
    const nextState = stateAfterResult(currentView, kind, result);
    const point = nextState.status === 'WaitingForUser'
      ? openDecision(currentView, completionSequence + 1)
      : undefined;
    const activeProcess = record(currentView.records.activeProcess);
    const gateResult = record(result.gateResult);
    const outcome = record(result.outcome);
    const semanticAudit = kind === 'start_process'
      ? {
          sequence: completionSequence,
          type: outcome.type === 'failed' ? 'AttemptFailed' : 'AttemptFinished',
          source: 'machine',
          activationId: result.activationId,
          attemptId: result.attemptId,
          processFactId: activeProcess.processId,
          exitCode: record(result.process).exitCode,
          signal: record(result.process).signal,
          timedOut: record(result.process).timedOut,
          cancelled: record(result.process).cancelled,
          nodeId: record(
            currentView.activations.find(({ id }) => id === result.activationId),
          ).nodeId,
          errorCode: outcome.type === 'failed' ? outcome.code : undefined,
          errorMessage: outcome.type === 'failed' ? outcome.message : undefined,
        }
      : kind === 'gate'
        ? {
            sequence: completionSequence,
            type: 'GateCompleted',
            source: 'machine',
            effectId: result.effectId,
            activationId: result.activationId,
            gateResultId: `gate-result:${String(result.effectId)}`,
            gateId: result.gateId,
            commit: result.commit,
            status: gateResult.status,
            artifactIds: Array.isArray(gateResult.evidence)
              ? gateResult.evidence.map((value) => String(record(value).id))
              : [],
          }
        : {
            sequence: completionSequence,
            type: kind === 'finalize' ? 'RunFinalized' : 'EffectResultRecorded',
            source: 'machine',
            effectId: effect.id,
            effectKind: kind,
          };
    let completedRecords: Readonly<Record<string, unknown>> | undefined;
    if (kind === 'delivery') {
      completedRecords = { ...currentView.records, runWorktreeHead: result.commit };
    } else if (kind === 'workspace_bootstrap') {
      if (result.target === 'run_worktree' && succeeded(result)) {
        completedRecords = {
          ...currentView.records,
          runWorktreeHead: result.commit,
          runBootstrapByCommit: {
            ...record(currentView.records.runBootstrapByCommit),
            [String(result.commit)]: structuredClone(result),
          },
        };
      } else if (result.target === 'validation_worktree' && succeeded(result)) {
        const byGate = record(currentView.records.validationBootstrapByGateCommit);
        const gateId = String(result.gateId);
        completedRecords = {
          ...currentView.records,
          validationWorktreeHead: result.commit,
          validationBootstrapByGateCommit: {
            ...byGate,
            [gateId]: {
              ...record(byGate[gateId]),
              [String(result.commit)]: structuredClone(result),
            },
          },
        };
      }
    } else if (kind === 'cleanup_validation_worktree') {
      completedRecords = {
        ...currentView.records,
        validationWorktreeHead: undefined,
      };
    }
    const persisted = await dependencies.runStore.commitEffectTransition({
      runId,
      expectedVersion: currentView.version,
      nextState,
      audit: semanticAudit,
      ...(point === undefined
        ? (completedRecords === undefined ? {} : { records: completedRecords })
        : {
            records: recordsWithOpenDecision({
              ...currentView,
              records: completedRecords ?? currentView.records,
            }, point),
            additionalAudit: [{
              sequence: completionSequence + 1,
              type: 'HumanDecisionOpened',
              source: 'machine',
              decisionPointId: point.id,
              decisionPoint: point,
            }],
          }),
      effectResult: result,
      ...(kind === 'finalize' ? { runResult: result.runResult } : {}),
    });
    return publicResult(persisted);
  };

  return {
    advanceRun,
    async runUntilStable(command) {
      const maximum = command.maxSteps ?? 100;
      if (!Number.isSafeInteger(maximum) || maximum < 1) {
        throw new Error('maxSteps must be a positive integer');
      }
      let result: JsonObject = { runId: command.runId, status: 'Unknown' };
      for (let index = 0; index < maximum; index += 1) {
        result = await advanceRun(command);
        const status = String(result.status);
        if (
          TERMINAL_STATUSES.has(status)
          || status === 'WaitingForUser'
          || typeof result.pendingEffectId === 'string'
        ) {
          return result;
        }
      }
      throw new Error('run orchestration exceeded its bounded step limit');
    },
  };
}
