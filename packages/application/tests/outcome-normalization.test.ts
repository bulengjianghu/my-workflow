import { describe, expect, test } from 'vitest';

import { normalizeAttemptOutcome } from '../src/index.js';

const completed = {
  schemaVersion: '1' as const,
  type: 'completed' as const,
  output: { summary: 'claimed success', data: {} },
};

describe('M1.3 process-fact outcome normalization', () => {
  test.each([
    {
      name: 'timeout',
      process: { exitCode: null, signal: 'SIGKILL', timedOut: true, cancelled: false },
      code: 'PROCESS_TIMEOUT',
    },
    {
      name: 'signal',
      process: { exitCode: null, signal: 'SIGTERM', timedOut: false, cancelled: false },
      code: 'PROCESS_SIGNAL',
    },
    {
      name: 'nonzero exit',
      process: { exitCode: 7, signal: null, timedOut: false, cancelled: false },
      code: 'PROCESS_EXIT_NONZERO',
    },
  ])('does not let completed model text override a $name fact', ({ process, code }) => {
    expect(normalizeAttemptOutcome({
      process,
      outcomeEnvelopes: [completed],
      protocolErrors: [],
    })).toMatchObject({ type: 'failed', code });
  });

  test('cancellation takes priority and duplicate terminal outcomes are protocol failures', () => {
    expect(normalizeAttemptOutcome({
      process: { exitCode: null, signal: 'SIGTERM', timedOut: false, cancelled: true },
      outcomeEnvelopes: [completed],
      protocolErrors: [],
    })).toMatchObject({ type: 'cancelled' });

    expect(normalizeAttemptOutcome({
      process: { exitCode: 0, signal: null, timedOut: false, cancelled: false },
      outcomeEnvelopes: [completed, completed],
      protocolErrors: [],
    })).toMatchObject({ type: 'failed', code: 'OUTCOME_PROTOCOL_ERROR' });
  });
});
