import {
  nodeOutcomeSchema,
  type NodeOutcome,
} from '@my-workflow/contracts';

interface ProcessResult {
  readonly type?: 'spawn_failed';
  readonly errorCode?: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

function failed(code: string, message: string): NodeOutcome {
  return {
    schemaVersion: '1',
    type: 'failed',
    code,
    message,
  };
}

export function normalizeAttemptOutcome(input: {
  readonly process: ProcessResult;
  readonly outcomeEnvelopes: readonly unknown[];
  readonly protocolErrors: readonly string[];
  readonly diagnostics?: readonly string[];
}): NodeOutcome {
  if (input.process.type === 'spawn_failed') {
    return failed(
      'PROCESS_SPAWN_FAILED',
      `process spawn failed${input.process.errorCode === undefined
        ? ''
        : ` with ${input.process.errorCode}`}`,
    );
  }
  if (input.process.cancelled) {
    return { schemaVersion: '1', type: 'cancelled', reason: 'user cancelled' };
  }
  if (input.process.timedOut) {
    return failed('PROCESS_TIMEOUT', 'process timed out');
  }
  if (input.process.signal !== null) {
    return failed('PROCESS_SIGNAL', `process exited from ${input.process.signal}`);
  }
  if (input.process.exitCode !== 0) {
    const diagnostic = input.diagnostics
      ?.map((value) => value.replace(/\s+/gu, ' ').trim())
      .filter((value) => value.length > 0)
      .at(-1)
      ?.slice(0, 1_000);
    return failed(
      'PROCESS_EXIT_NONZERO',
      `process exited with ${input.process.exitCode}${diagnostic === undefined
        ? ''
        : `: ${diagnostic}`}`,
    );
  }
  if (
    input.protocolErrors.length > 0
    || input.outcomeEnvelopes.length !== 1
  ) {
    return failed('OUTCOME_PROTOCOL_ERROR', 'exactly one valid terminal outcome is required');
  }
  const parsed = nodeOutcomeSchema.safeParse(input.outcomeEnvelopes[0]);
  return parsed.success
    ? parsed.data
    : failed('OUTCOME_PROTOCOL_ERROR', 'terminal outcome schema is invalid');
}
