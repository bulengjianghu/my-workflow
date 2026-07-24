import type {
  HumanDecisionPoint,
  HumanDecisionResponse,
} from '@my-workflow/contracts';
import {
  humanDecisionPointSchema,
  humanDecisionResponseSchema,
} from '@my-workflow/contracts';
import { canonicalHash, canonicalJson } from '@my-workflow/core';

type DecisionReason = HumanDecisionPoint['reason'];
type DecisionOption = HumanDecisionPoint['options'][number];

export interface OpenHumanDecisionPoint extends HumanDecisionPoint {
  readonly responsibleActivationId: string;
  readonly checkpoint: {
    readonly effectId: string;
    readonly commit: string;
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export function createHumanDecisionPoint(input: {
  readonly runId: string;
  readonly reason: DecisionReason;
  readonly responsibleActivationId: string;
  readonly openedAtSequence: number;
  readonly options: readonly DecisionOption[];
  readonly checkpoint: {
    readonly effectId: string;
    readonly commit: string;
  } | null;
}): OpenHumanDecisionPoint {
  if (input.checkpoint === null) {
    throw new Error('human decision requires a completed checkpoint');
  }
  const openingFact = {
    runId: input.runId,
    reason: input.reason,
    responsibleActivationId: input.responsibleActivationId,
    openedAtSequence: input.openedAtSequence,
    options: input.options,
    checkpoint: input.checkpoint,
  };
  const id = `decision:${canonicalHash(openingFact, '1').slice('sha256:'.length)}`;
  const wirePoint = humanDecisionPointSchema.parse({
    schemaVersion: '1',
    id,
    runId: input.runId,
    reason: input.reason,
    options: input.options,
    openedAtSequence: input.openedAtSequence,
  });
  return deepFreeze({
    ...wirePoint,
    responsibleActivationId: input.responsibleActivationId,
    checkpoint: structuredClone(input.checkpoint),
  });
}

export function resolveHumanDecision(input: {
  readonly point: OpenHumanDecisionPoint;
  readonly priorResponses: readonly HumanDecisionResponse[];
  readonly response: HumanDecisionResponse;
}): {
  readonly status: 'Running' | 'Failed' | 'Cancelled';
  readonly resumeActivationId: string | null;
  readonly response: HumanDecisionResponse;
} {
  const response = humanDecisionResponseSchema.parse(input.response);
  if (response.decisionPointId !== input.point.id) {
    throw new Error('decision response references a different decision point');
  }
  const sameKey = input.priorResponses.find(
    ({ idempotencyKey }) => idempotencyKey === response.idempotencyKey,
  );
  if (sameKey !== undefined) {
    if (
      canonicalJson(sameKey, '1') !== canonicalJson(response, '1')
    ) {
      throw new Error('decision response idempotency key conflicts with prior content');
    }
    return resolutionFor(input.point, sameKey);
  }
  if (input.priorResponses.length > 0) {
    throw new Error('decision point is closed by an already recorded response');
  }
  const option = input.point.options.find(({ id }) => id === response.optionId);
  if (option === undefined) {
    throw new Error('decision response references an option outside the frozen set');
  }
  if (
    option.input === 'required_text'
    && (response.input === undefined || response.input.trim().length === 0)
  ) {
    throw new Error('selected decision option requires supplemental input');
  }
  return resolutionFor(input.point, response);
}

function resolutionFor(
  point: OpenHumanDecisionPoint,
  response: HumanDecisionResponse,
): {
  readonly status: 'Running' | 'Failed' | 'Cancelled';
  readonly resumeActivationId: string | null;
  readonly response: HumanDecisionResponse;
} {
  const option = point.options.find(({ id }) => id === response.optionId);
  if (option === undefined) {
    throw new Error('recorded decision response references an unknown option');
  }
  if (option.action === 'fail') {
    return { status: 'Failed', resumeActivationId: null, response };
  }
  if (option.action === 'cancel') {
    return { status: 'Cancelled', resumeActivationId: null, response };
  }
  return {
    status: 'Running',
    resumeActivationId: point.responsibleActivationId,
    response,
  };
}
