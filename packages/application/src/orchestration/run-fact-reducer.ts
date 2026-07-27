import type { StoredRunFacts } from './ports.js';

type MutableRecord = Record<string, unknown>;

function record(value: unknown): MutableRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as MutableRecord
    : {};
}

function recordsTemplate(): MutableRecord {
  return {
    outcomeByActivation: {},
    retryApprovedActivationIds: [],
    restoredActivationIds: [],
    deliveryByActivation: {},
    requiredGatePassedActivationIds: [],
    collaborationRequestByFrame: {},
    hardCheckPassedFrameIds: [],
    checkpointByFrame: {},
    roleReviewByFrame: {},
    admissionByFrame: {},
    collaborationDeliveryByFrame: {},
    decisionPoints: {},
    decisionResponses: [],
    openDecisionPoint: null,
    activeProcess: null,
    cancellationRequested: false,
  };
}

function auditHistory(
  audit: readonly unknown[],
  field: 'activation' | 'attempt',
): MutableRecord[] {
  return audit
    .map((entry) => record(entry)[field])
    .filter((value): value is MutableRecord =>
      typeof value === 'object' && value !== null && !Array.isArray(value))
    .map((value) => structuredClone(value));
}

function effectKind(effect: Readonly<{ intent: unknown }>): string {
  return String(record(effect.intent).kind ?? '');
}

export interface ReducedRunView extends StoredRunFacts {
  readonly revision: MutableRecord;
  readonly state: MutableRecord;
  readonly activations: MutableRecord[];
  readonly attempts: MutableRecord[];
  readonly records: MutableRecord;
  readonly effects: readonly {
    readonly intent: unknown;
    readonly result: unknown | null;
  }[];
}

export function reduceRunFacts(run: StoredRunFacts): ReducedRunView {
  const snapshot = record(run.snapshot);
  const definition = record(snapshot.definition);
  const revision = Object.keys(record(run.revision)).length > 0
    ? structuredClone(record(run.revision))
    : structuredClone(definition);
  const activations = Array.isArray(run.activations)
    ? run.activations.map((value) => structuredClone(record(value)))
    : auditHistory(run.audit, 'activation');
  const attempts = Array.isArray(run.attempts)
    ? run.attempts.map((value) => structuredClone(record(value)))
    : auditHistory(run.audit, 'attempt');
  const workflowRecords = {
    ...recordsTemplate(),
    ...structuredClone(record(run.records)),
  };
  const outcomeByActivation = record(workflowRecords.outcomeByActivation);
  const deliveryByActivation = record(workflowRecords.deliveryByActivation);
  const gatePassed = new Set(
    Array.isArray(workflowRecords.requiredGatePassedActivationIds)
      ? workflowRecords.requiredGatePassedActivationIds.map(String)
      : [],
  );
  const effects = run.effects ?? [];

  for (const effect of effects) {
    if (effect.result === null) continue;
    const intent = record(effect.intent);
    const result = record(effect.result);
    const activationId = String(
      result.activationId
      ?? intent.activationId
      ?? record(run.state).activeActivationId
      ?? '',
    );
    switch (effectKind(effect)) {
      case 'start_process': {
        const outcome = result.outcome;
        if (activationId.length > 0 && outcome !== undefined) {
          outcomeByActivation[activationId] = structuredClone(outcome);
          for (const attempt of attempts) {
            if (
              attempt.activationId === activationId
              && attempt.status === 'running'
            ) {
              attempt.status = record(outcome).type === 'failed'
                ? 'failed'
                : 'completed';
            }
          }
        }
        break;
      }
      case 'delivery':
        if (activationId.length > 0) {
          deliveryByActivation[activationId] = {
            commit: result.commit,
            changed: result.changed,
            effectId: result.effectId,
          };
        }
        break;
      case 'collaboration_delivery': {
        const frameId = String(result.frameId ?? intent.frameId ?? '');
        if (frameId.length > 0) {
          record(workflowRecords.collaborationDeliveryByFrame)[frameId] = {
            activationId,
            commit: result.commit,
            requiredGatesPassed: result.requiredGatesPassed === true,
          };
        }
        break;
      }
      case 'gate': {
        const gateResult = record(result.gateResult);
        if (activationId.length > 0 && gateResult.status === 'passed') {
          gatePassed.add(activationId);
          for (
            const delivery of Object.values(
              record(workflowRecords.collaborationDeliveryByFrame),
            )
          ) {
            const collaborationDelivery = record(delivery);
            if (collaborationDelivery.activationId === activationId) {
              collaborationDelivery.requiredGatesPassed = true;
            }
          }
        }
        break;
      }
      case 'checkpoint': {
        const frameId = String(result.frameId ?? intent.frameId ?? '');
        if (frameId.length > 0) {
          record(workflowRecords.checkpointByFrame)[frameId] = {
            commit: result.commit,
            effectId: result.effectId,
          };
        }
        break;
      }
      case 'write_artifact': {
        const frameId = String(result.frameId ?? intent.frameId ?? '');
        const decisionType = String(intent.decisionType ?? '');
        if (
          decisionType === 'request_collaboration_check'
          && frameId.length > 0
        ) {
          if (result.hardCheck === 'passed') {
            const passed = workflowRecords.hardCheckPassedFrameIds;
            workflowRecords.hardCheckPassedFrameIds = [
              ...(Array.isArray(passed) ? passed : []),
              frameId,
            ];
          }
          if (typeof result.disposition === 'string') {
            record(workflowRecords.admissionByFrame)[frameId] = {
              disposition: result.disposition,
            };
          }
        }
        if (
          decisionType === 'request_role_review'
          && frameId.length > 0
        ) {
          record(workflowRecords.roleReviewByFrame)[frameId] =
            structuredClone(result);
          if (typeof result.disposition === 'string') {
            record(workflowRecords.admissionByFrame)[frameId] = {
              disposition: result.disposition,
            };
          }
        }
        if (decisionType === 'restore' && activationId.length > 0) {
          const restored = workflowRecords.restoredActivationIds;
          workflowRecords.restoredActivationIds = [
            ...(Array.isArray(restored) ? restored : []),
            activationId,
          ];
        }
        break;
      }
    }
  }

  workflowRecords.outcomeByActivation = outcomeByActivation;
  workflowRecords.deliveryByActivation = deliveryByActivation;
  workflowRecords.requiredGatePassedActivationIds = [...gatePassed];

  return {
    ...run,
    revision,
    state: structuredClone(record(run.state)),
    activations,
    attempts,
    records: workflowRecords,
    effects,
  };
}
