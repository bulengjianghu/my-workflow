import { describe, expect, test } from 'vitest';

import {
  assemblePrompt,
  createRunPromptProjector,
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

  test('criticalConstraints only supplements the executor, node, workspace, and result protocol sections and never discards their full semantic body', () => {
    const payload = assemblePrompt({
      mode: 'full',
      criticalConstraints: {
        role: 'implementation author',
        writeScope: ['packages/**/src/**'],
        currentTask: 'implement the reviewed design',
        worktreeRealpath: '/managed/run-1',
        currentHead: '3'.repeat(40),
        resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      },
      sections: {
        executor: 'ROLE=implementation author\nWRITE_SCOPE=packages/**/src/**\nEXECUTOR_PROFILE=full biography of this executor role',
        node: 'CURRENT_TASK=implement the reviewed design\nNODE_DETAIL=extended node task narrative',
        runInput: 'REQUIREMENT=M1',
        context: 'CONTEXT=approved documents',
        predecessorOutput: 'PREDECESSOR=none',
        collaborationInput: 'COLLABORATION=none',
        workspace: `WORKTREE=/managed/run-1\nHEAD=${'3'.repeat(40)}\nALLOWLIST=packages/**/src/**`,
        resultProtocol: 'RESULT_PROTOCOL=NodeOutcome v1\nSTAGE_COMMIT_PROHIBITION=the executor must never stage or commit',
      },
      toRecordSequence: 1,
      contextManifest: [],
    });

    expect(payload.text).toContain('EXECUTOR_PROFILE=full biography of this executor role');
    expect(payload.text).toContain('NODE_DETAIL=extended node task narrative');
    expect(payload.text).toContain('ALLOWLIST=packages/**/src/**');
    expect(payload.text).toContain('STAGE_COMMIT_PROHIBITION=the executor must never stage or commit');
  });

  test('uses a stable base prompt identity distinct from the dynamic full prompt hash to gate resume', () => {
    const firstFull = assemblePrompt({
      mode: 'full',
      sections: {
        ...sections,
        predecessorOutput: 'PREDECESSOR=first round facts',
      },
      toRecordSequence: 7,
      contextManifest: [],
    });
    const secondFull = assemblePrompt({
      mode: 'full',
      sections: {
        ...sections,
        predecessorOutput: 'PREDECESSOR=second round facts differ',
      },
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

    expect(firstFull.promptHash).not.toBe(secondFull.promptHash);
    expect(firstFull).toHaveProperty('baseIdentityHash');
    expect(secondFull).toHaveProperty('baseIdentityHash');
    expect(secondFull.baseIdentityHash).toBe(firstFull.baseIdentityHash);

    // The dynamic full prompt hash legitimately changed between rounds (new
    // predecessor facts), but the stable base identity did not, so resume
    // must still be permitted rather than forced to full.
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      basePromptHash: firstFull.promptHash,
      baseIdentityHash: firstFull.baseIdentityHash,
      contextManifestHash: secondFull.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      basePromptHash: secondFull.promptHash,
      baseIdentityHash: secondFull.baseIdentityHash,
      contextManifestHash: secondFull.contextManifestHash,
      fromRecordSequence: 7,
      head: '1'.repeat(40),
    };

    expect(selectSessionPrompt({
      session,
      current,
      full: secondFull,
      resumeDelta: delta,
    })).toEqual(delta);
  });

  test('does not resume across a changed executor role, node task, write scope, or base context even when the dynamic prompt hash coincides', () => {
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
      baseIdentityHash: `sha256:${'1'.repeat(64)}`,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      baseIdentityHash: `sha256:${'2'.repeat(64)}`,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 7,
      head: '1'.repeat(40),
    };

    expect(selectSessionPrompt({ session, current, full, resumeDelta: delta })).toEqual(full);
  });

  test('remains resumable when the current HEAD legitimately advanced past a checkpoint or delivery boundary', () => {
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
    const baseIdentityHash = `sha256:${'1'.repeat(64)}`;
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 7,
      head: '2'.repeat(40),
      provenAdvanceFromHead: '1'.repeat(40),
    };

    expect(selectSessionPrompt({ session, current, full, resumeDelta: delta })).toEqual(delta);
  });

  test('forces full when the requested resume HEAD is a non-contiguous jump with no proven advance boundary', () => {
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
    const baseIdentityHash = `sha256:${'1'.repeat(64)}`;
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 7,
      head: '9'.repeat(40),
    };

    expect(selectSessionPrompt({ session, current, full, resumeDelta: delta })).toEqual(full);
  });

  test('forces full across a cursor gap between the persisted record sequence and the requested resume start', () => {
    const full = assemblePrompt({
      mode: 'full',
      sections,
      toRecordSequence: 12,
      contextManifest: [],
    });
    const delta = assemblePrompt({
      mode: 'resume_delta',
      sections,
      fromRecordSequence: 9,
      toRecordSequence: 12,
      contextManifest: [],
    });
    const baseIdentityHash = `sha256:${'1'.repeat(64)}`;
    const session = {
      runId: 'run-1',
      executorId: 'executor:test',
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      lastSeenRecordSequence: 7,
      lastSeenHead: '1'.repeat(40),
    };
    const current = {
      generation: 1,
      baseIdentityHash,
      contextManifestHash: full.contextManifestHash,
      fromRecordSequence: 9,
      head: '1'.repeat(40),
    };

    expect(selectSessionPrompt({ session, current, full, resumeDelta: delta })).toEqual(full);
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

// The production run prompt projector is the single source of full/delta and
// preview/send prompt payloads (docs/plan §9, docs/design 智能体命令行驱动技术设计
// §6-7). `createRunPromptProjector({ workspace })` returns a `project(input)`
// function that:
//  - reads frozen `snapshot`/`runFacts` plus the WorkspacePort's *inspected*
//    current HEAD — it never trusts a caller- or snapshot-supplied HEAD;
//  - filters `snapshot.inputs` down to only the ids the target node's
//    `inputIds` reference;
//  - derives predecessor/collaboration section content from persisted
//    `runFacts` rather than caller-authored strings;
//  - returns the same PromptPayload shape as `assemblePrompt` (mode, text,
//    promptHash, contextManifestHash) plus `baseIdentityHash` and the
//    resolved `currentHead`.
function fakeWorkspace(head: string) {
  return { inspect: async () => ({ head, staged: false, changes: [] }) };
}

const projectorRunFacts = {
  outcomeByActivation: {
    'activation-test-1': {
      schemaVersion: '1',
      type: 'completed',
      output: {
        summary: '3 failing tests describing the required behavior',
        data: {},
      },
    },
  },
  deliveryByActivation: {
    'activation-test-1': { commit: 'a'.repeat(40) },
  },
  checkpointByFrame: {
    'frame-1': { commit: 'b'.repeat(40) },
  },
  collaborationRequestByFrame: {
    'frame-1': {
      schemaVersion: '1',
      classification: 'test_fixture_defect',
      reproduction: { steps: ['run the failing test'] },
      expected: 'fixture is valid',
      actual: 'fixture fails',
      evidence: [],
      workspace: { startHead: 'b'.repeat(40), currentHead: 'b'.repeat(40) },
      requestedAction: 'repair the fixture',
    },
  },
  collaborationDeliveryByFrame: {
    'frame-1': {
      activationId: 'activation-test-collaboration-1',
      commit: 'c'.repeat(40),
      requiredGatesPassed: true,
    },
  },
  requesterProgressByNode: {
    implementation: 'implementation node completed 2 of 3 tasks before requesting collaboration',
  },
};

const projectorSnapshot = {
  inputs: {
    'input:requirement': { value: 'M1 requirement text' },
    'input:unrelated-secret': { value: 'must never reach the test node' },
  },
};

describe('S2 RunPromptProjector: current HEAD provenance, input scoping, preview/send identity', () => {
  test('sources currentHead only from the WorkspacePort inspected full SHA, ignoring a caller- or snapshot-forged value', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('9'.repeat(40)) });
    const payload = await projector.project({
      runId: 'run-1',
      executorId: 'executor:test',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'test author', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'write failing tests', inputIds: ['input:requirement'] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: { ...projectorSnapshot, currentHead: '1'.repeat(40) },
      runFacts: projectorRunFacts,
      currentHead: '2'.repeat(40),
      contextManifest: [],
    });

    expect(payload.currentHead).toBe('9'.repeat(40));
    expect(payload.text).toContain(`HEAD=${'9'.repeat(40)}`);
    expect(payload.text).not.toContain('1'.repeat(40));
    expect(payload.text).not.toContain('2'.repeat(40));
  });

  test('fails rather than silently accepting a short or non-hex WorkspacePort HEAD', async () => {
    const shortHeadProjector = createRunPromptProjector({ workspace: fakeWorkspace('abc123') });
    await expect(shortHeadProjector.project({
      runId: 'run-1',
      executorId: 'executor:test',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'test author', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'write failing tests', inputIds: ['input:requirement'] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      contextManifest: [],
    })).rejects.toThrow(/head|sha/i);

    const nonHexProjector = createRunPromptProjector({
      workspace: fakeWorkspace(`${'g'.repeat(40)}`),
    });
    await expect(nonHexProjector.project({
      runId: 'run-1',
      executorId: 'executor:test',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'test author', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'write failing tests', inputIds: ['input:requirement'] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      contextManifest: [],
    })).rejects.toThrow(/head|sha/i);
  });

  test('scopes the run input section to only the ids the target node inputIds reference', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('1'.repeat(40)) });
    const payload = await projector.project({
      runId: 'run-1',
      executorId: 'executor:test',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'test author', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'write failing tests', inputIds: ['input:requirement'] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      contextManifest: [],
    });

    expect(payload.text).toContain('M1 requirement text');
    expect(payload.text).not.toContain('must never reach the test node');
  });

  test('an Impl full prompt selects the Test node outcome, the Test delivery commit, and the RED evidence from persisted runFacts', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('a'.repeat(40)) });
    const payload = await projector.project({
      runId: 'run-1',
      executorId: 'executor:implementation',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'implementation author', writeScope: ['packages/**/src/**'] },
      node: { id: 'implementation', currentTask: 'implement the reviewed design', inputIds: [] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      predecessorActivationId: 'activation-test-1',
      contextManifest: [],
    });

    expect(payload.text).toContain('completed');
    expect(payload.text).toContain('a'.repeat(40));
    expect(payload.text).toContain('3 failing tests describing the required behavior');
  });

  test('a collaborator full prompt selects the structured issue, the checkpoint commit, and the requester progress from persisted runFacts', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('b'.repeat(40)) });
    const payload = await projector.project({
      runId: 'run-1',
      executorId: 'executor:test-collaborator',
      mode: 'full',
      toRecordSequence: 1,
      role: { role: 'test author (collaborator)', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'repair the fixture described in the issue', inputIds: [] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      collaborationFrameId: 'frame-1',
      requesterNodeId: 'implementation',
      contextManifest: [],
    });

    expect(payload.text).toContain('test_fixture_defect');
    expect(payload.text).toContain('b'.repeat(40));
    expect(payload.text).toContain(
      'implementation node completed 2 of 3 tasks before requesting collaboration',
    );
  });

  test('a requester return resume_delta selects the collaborator outcome, the collaborator delivery commit, and the new HEAD from persisted runFacts', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('c'.repeat(40)) });
    const payload = await projector.project({
      runId: 'run-1',
      executorId: 'executor:implementation',
      mode: 'resume_delta',
      fromRecordSequence: 7,
      toRecordSequence: 12,
      role: { role: 'implementation author', writeScope: ['packages/**/src/**'] },
      node: { id: 'implementation', currentTask: 'continue implementing the reviewed design', inputIds: [] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      collaborationFrameId: 'frame-1',
      contextManifest: [],
    });

    expect(payload.currentHead).toBe('c'.repeat(40));
    expect(payload.text).toContain('completed');
    expect(payload.text).toContain('c'.repeat(40));
    expect(payload.text).toContain(`HEAD=${'c'.repeat(40)}`);
  });

  test('preview() and forExecution() are distinct entry points that share the identical underlying projector result', async () => {
    const projector = createRunPromptProjector({ workspace: fakeWorkspace('1'.repeat(40)) });
    const input = {
      runId: 'run-1',
      executorId: 'executor:test',
      mode: 'full' as const,
      toRecordSequence: 1,
      role: { role: 'test author', writeScope: ['packages/**/tests/**'] },
      node: { id: 'test', currentTask: 'write failing tests', inputIds: ['input:requirement'] },
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
      worktreeRealpath: '/managed/run-1',
      snapshot: projectorSnapshot,
      runFacts: projectorRunFacts,
      contextManifest: [],
    };

    // Two structurally distinct entry points (a caller previewing what will
    // be sent versus the caller that actually dispatches to the CLI) must
    // not be two independent re-derivations that could silently diverge.
    expect(projector.preview).not.toBe(projector.project);
    expect(projector.forExecution).not.toBe(projector.project);
    expect(projector.preview).not.toBe(projector.forExecution);

    const previewed = await projector.preview(input);
    const sent = await projector.forExecution(structuredClone(input));

    expect(sent).toEqual(previewed);
    expect(sent.text).toBe(previewed.text);
    expect(sent.promptHash).toBe(previewed.promptHash);
    expect(sent.baseIdentityHash).toBe(previewed.baseIdentityHash);
    expect(sent.contextManifestHash).toBe(previewed.contextManifestHash);
    expect(sent.currentHead).toBe(previewed.currentHead);
    expect(previewed.promptHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(previewed).toHaveProperty('baseIdentityHash');
    expect(previewed).toHaveProperty('contextManifestHash');
  });
});
