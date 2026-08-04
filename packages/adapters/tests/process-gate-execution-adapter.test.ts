import { describe, expect, test } from 'vitest';

import {
  normalizeStructuredTestReport,
  parseStructuredTestReportOutput,
} from '../src/gate/process-gate-execution-adapter.js';

describe('ProcessGateExecutionAdapter structured test report normalization', () => {
  test('normalizes native Vitest JSON reporter assertions into exact failure and skip IDs', () => {
    expect(normalizeStructuredTestReport({
      testResults: [{
        assertionResults: [
          { status: 'passed', fullName: 'RunPanel existing behavior' },
          { status: 'failed', fullName: 'RunPanel reruns failed cases' },
          { status: 'pending', fullName: 'ExecutionPage browser-only case' },
        ],
      }],
    })).toEqual({
      failingTestIds: ['RunPanel reruns failed cases'],
      skips: [{
        id: 'ExecutionPage browser-only case',
        reason: 'vitest status pending',
      }],
    });
  });

  test('extracts a Vitest JSON report after npm lifecycle banner output', () => {
    expect(parseStructuredTestReportOutput(Buffer.from([
      '',
      '> auto-test-sdk@0.0.0 test',
      '> vitest run --reporter=json RunPanel.spec.ts',
      '',
      JSON.stringify({
        testResults: [{
          assertionResults: [{
            status: 'failed',
            fullName: 'RunPanel reruns failed cases',
          }],
        }],
      }),
    ].join('\n')))).toEqual({
      failingTestIds: ['RunPanel reruns failed cases'],
      skips: [],
    });
  });
});
