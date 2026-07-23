import { describe, expect, test } from 'vitest';

import {
  assemblePrompt,
  selectSessionPrompt,
} from '../src/index.js';

const sections = {
  executor: 'ROLE=test author; WRITE_SCOPE=packages/**/tests/**',
  node: 'CURRENT_TASK=write failing tests',
  runInput: 'REQUIREMENT=M1',
  context: 'CONTEXT=approved documents',
  predecessorOutput: 'PREDECESSOR=none',
  collaborationInput: 'COLLABORATION=none',
  workspace: `WORKTREE=/managed/run-1\nHEAD=${'1'.repeat(40)}`,
  resultProtocol: 'RESULT_PROTOCOL=NodeOutcome v1',
};

describe('M1.2 PromptAssembler and session cursor', () => {
  test('generates critical repeated constraints from structured fields', () => {
    const payload = assemblePrompt({
      mode: 'resume_delta',
      criticalConstraints: {
        role: 'test author',
        writeScope: ['packages/**/tests/**'],
        currentTask: 'write failing tests',
        worktreeRealpath: '/managed/run-1',
        currentHead: '1'.repeat(40),
        resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      },
      sections: {
        runInput: 'UNCHANGED_SOURCE=run-input@sha256:aaa',
        context: 'UNCHANGED_SOURCE=context@sha256:bbb',
        predecessorOutput: 'NEW_RECORDS=record-8..record-12',
        collaborationInput: 'COLLABORATION=none',
      },
      fromRecordSequence: 7,
      toRecordSequence: 12,
      contextManifest: [],
    });

    expect(payload.text).toContain('ROLE=test author');
    expect(payload.text).toContain('WRITE_SCOPE=packages/**/tests/**');
    expect(payload.text).toContain('CURRENT_TASK=write failing tests');
    expect(payload.text).toContain('WORKTREE=/managed/run-1');
    expect(payload.text).toContain(`HEAD=${'1'.repeat(40)}`);
    expect(payload.text).toContain('RESULT_PROTOCOL=NodeOutcome v1');
  });

  test('rejects missing critical sections and applies an explicit overflow policy', () => {
    expect(() => assemblePrompt({
      mode: 'full',
      sections: {
        ...sections,
        workspace: undefined,
      },
      toRecordSequence: 1,
      contextManifest: [],
    })).toThrow(/workspace.*missing|missing.*workspace/i);

    expect(() => assemblePrompt({
      mode: 'full',
      sections: {
        ...sections,
        context: 'x'.repeat(1024),
      },
      sectionLimits: {
        contextBytes: 128,
        overflow: 'reject',
      },
      toRecordSequence: 1,
      contextManifest: [],
    })).toThrow(/context.*(?:limit|overflow|truncate)|(?:limit|overflow|truncate).*context/i);
  });

  test('assembles the fixed eight sections in order with deterministic hashes', () => {
    const input = {
      mode: 'full' as const,
      sections,
      fromRecordSequence: undefined,
      toRecordSequence: 12,
      contextManifest: [
        { id: 'artifact:requirements', hash: `sha256:${'a'.repeat(64)}` },
      ],
    };
    const preview = assemblePrompt(input);
    const sent = assemblePrompt(structuredClone(input));
    const orderedMarkers = [
      'ROLE=',
      'CURRENT_TASK=',
      'REQUIREMENT=',
      'CONTEXT=',
      'PREDECESSOR=',
      'COLLABORATION=',
      'WORKTREE=',
      'RESULT_PROTOCOL=',
    ];

    const offsets = orderedMarkers.map((marker) => preview.text.indexOf(marker));
    expect(offsets.every((offset) => offset >= 0)).toBe(true);
    expect(offsets).toEqual([...offsets].sort((left, right) => left - right));
    expect(sent).toEqual(preview);
    expect(preview.promptHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(preview.contextManifestHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(preview.toRecordSequence).toBe(12);
  });

  test('resume_delta contains only new facts but repeats every critical constraint', () => {
    const payload = assemblePrompt({
      mode: 'resume_delta',
      sections: {
        ...sections,
        runInput: 'UNCHANGED_SOURCE=run-input@sha256:aaa',
        context: 'UNCHANGED_SOURCE=context@sha256:bbb',
        predecessorOutput: 'NEW_RECORDS=record-8..record-12',
      },
      fromRecordSequence: 7,
      toRecordSequence: 12,
      contextManifest: [],
    });

    expect(payload.mode).toBe('resume_delta');
    expect(payload.fromRecordSequence).toBe(7);
    expect(payload.text).toContain('ROLE=test author');
    expect(payload.text).toContain('WRITE_SCOPE=packages/**/tests/**');
    expect(payload.text).toContain('CURRENT_TASK=write failing tests');
    expect(payload.text).toContain(`HEAD=${'1'.repeat(40)}`);
    expect(payload.text).toContain('RESULT_PROTOCOL=NodeOutcome v1');
    expect(payload.text).toContain('NEW_RECORDS=record-8..record-12');
  });

  test('new session generation always selects full rather than sending a delta', () => {
    const full = assemblePrompt({
      mode: 'full',
      sections,
      toRecordSequence: 12,
      contextManifest: [],
    });
    const delta = assemblePrompt({
      mode: 'resume_delta',
      sections,
      fromRecordSequence: 7,
      toRecordSequence: 12,
      contextManifest: [],
    });

    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      basePromptHash: full.promptHash,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 2,
      basePromptHash: full.promptHash,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 7,
      head: '1'.repeat(40),
    };
    expect(selectSessionPrompt({
      session,
      current,
      full,
      resumeDelta: delta,
    })).toEqual(full);
    expect(selectSessionPrompt({
      session,
      current: { ...current, generation: 1 },
      full,
      resumeDelta: delta,
    })).toEqual(delta);
  });

  test.each([
    { field: 'basePromptHash', value: `sha256:${'d'.repeat(64)}` },
    { field: 'contextManifestHash', value: `sha256:${'e'.repeat(64)}` },
    { field: 'fromRecordSequence', value: 6 },
    { field: 'head', value: '2'.repeat(40) },
  ])('does not resume when persisted session $field differs', ({ field, value }) => {
    const full = assemblePrompt({
      mode: 'full',
      sections,
      toRecordSequence: 12,
      contextManifest: [],
    });
    const delta = assemblePrompt({
      mode: 'resume_delta',
      sections,
      fromRecordSequence: 7,
      toRecordSequence: 12,
      contextManifest: [],
    });
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      basePromptHash: full.promptHash,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      basePromptHash: full.promptHash,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 7,
      head: '1'.repeat(40),
      [field]: value,
    };

    expect(selectSessionPrompt({ session, current, full, resumeDelta: delta })).toEqual(full);
  });
});
