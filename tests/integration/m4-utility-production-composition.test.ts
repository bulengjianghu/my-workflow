import { describe, expect, test, vi } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createProductionRunEffectExecutor } from '../../packages/application/src/index.js';

interface Composition {
  readonly utilityOwnerId: string;
  readonly channels: readonly string[];
  readonly schemas: Readonly<Record<string, {
    parse(value: unknown): unknown;
  }>>;
  readonly handle: (request: {
    readonly senderId: number;
    readonly channel: string;
    readonly payload: unknown;
  }) => Promise<unknown>;
}

type CreateDesktopUtilityComposition = (
  dependencies: Readonly<Record<string, unknown>>,
) => Composition;

async function loadComposition(): Promise<{
  readonly createDesktopUtilityComposition: CreateDesktopUtilityComposition;
}> {
  const path = pathToFileURL(resolve(
    'apps/desktop/src/utility/composition.ts',
  )).href;
  try {
    return await import(path) as {
      readonly createDesktopUtilityComposition: CreateDesktopUtilityComposition;
    };
  } catch (error) {
    throw new Error(
      'M4 production Utility composition is missing',
      { cause: error },
    );
  }
}

const channels = [
  'definition:validate',
  'definition:create-revision',
  'definition:get-revision',
  'run:prepare',
  'prompt:preview',
  'run:start',
  'run:cancel',
  'run:submit-human-decision',
  'run:get-detail',
  'run:export-markdown',
] as const;

function validPayload(channel: typeof channels[number]) {
  switch (channel) {
    case 'definition:validate':
      return { schemaVersion: '1', definition: { nodes: [] } };
    case 'definition:create-revision':
      return {
        schemaVersion: '1',
        idempotencyKey: 'revision:create:1',
        definition: { nodes: [] },
      };
    case 'definition:get-revision':
      return { schemaVersion: '1', revisionId: 'revision:1' };
    case 'run:prepare':
      return {
        schemaVersion: '1',
        idempotencyKey: 'run:prepare:1',
        revisionId: 'revision:1',
      };
    case 'prompt:preview':
      return { schemaVersion: '1', runId: 'run:1', nodeId: 'test' };
    case 'run:start':
    case 'run:cancel':
      return {
        schemaVersion: '1',
        idempotencyKey: `${channel}:1`,
        runId: 'run:1',
      };
    case 'run:submit-human-decision':
      return {
        schemaVersion: '1',
        idempotencyKey: 'decision:1',
        runId: 'run:1',
        response: {
          schemaVersion: '1',
          decisionPointId: 'decision:point:1',
          optionId: 'option:continue',
          idempotencyKey: 'decision:response:1',
        },
      };
    case 'run:get-detail':
      return { schemaVersion: '1', runId: 'run:1' };
    case 'run:export-markdown':
      return {
        schemaVersion: '1',
        runId: 'run:1',
        destination: 'report.md',
      };
  }
}

function harness() {
  const calls: Array<{ readonly operation: string; readonly input: unknown }> = [];
  const invoke = (operation: string, result: unknown) =>
    vi.fn(async (input: unknown) => {
      calls.push({ operation, input });
      return structuredClone(result);
    });
  const owners = new Map<string, string>();
  return {
    calls,
    owners,
    dependencies: {
      utilityOwnerId: 'utility:desktop:stable',
      senderPolicy: { isAllowed: (senderId: number) => senderId === 17 },
      runOwnership: {
        claim: vi.fn(async (runId: string, ownerId: string) => {
          owners.set(runId, ownerId);
        }),
        assertOwned: vi.fn(async (runId: string, ownerId: string) => {
          if (owners.get(runId) !== ownerId) throw new Error('RUN_NOT_OWNED');
        }),
      },
      definition: {
        validate: invoke('definition.validate', {
          valid: false,
          issues: [{ path: ['nodes'], message: 'at least one node is required' }],
        }),
        createRevision: invoke('definition.createRevision', {
          id: 'revision:1',
          contentHash: `sha256:${'a'.repeat(64)}`,
        }),
        getRevision: invoke('definition.getRevision', { id: 'revision:1' }),
      },
      run: {
        prepare: invoke('run.prepare', {
          runId: 'run:1',
          status: 'Preparing',
        }),
        start: invoke('run.start', { runId: 'run:1', status: 'Running' }),
        cancel: invoke('run.cancel', { runId: 'run:1', status: 'Cancelled' }),
        submitDecision: invoke('run.submitDecision', {
          runId: 'run:1',
          status: 'Running',
        }),
      },
      prompt: {
        preview: invoke('prompt.preview', {
          mode: 'full',
          promptHash: `sha256:${'b'.repeat(64)}`,
        }),
      },
      review: {
        getRunDetail: invoke('review.getRunDetail', {
          runId: 'run:1',
          summary: { status: 'Running' },
        }),
        exportMarkdown: invoke('review.exportMarkdown', {
          runId: 'run:1',
          artifact: { id: 'report:run:1', relativePath: 'report.md' },
        }),
      },
    },
  };
}

describe('M4 Utility production composition', () => {
  test('owns ten explicit strict schemas; malformed, unknown, and forged-owner payloads fail before use cases', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const testHarness = harness();
    const composition = createDesktopUtilityComposition(testHarness.dependencies);

    expect(composition.utilityOwnerId).toBe('utility:desktop:stable');
    expect([...composition.channels].sort()).toEqual([...channels].sort());
    expect(Object.keys(composition.schemas).sort()).toEqual([...channels].sort());
    for (const channel of channels) {
      expect(() => composition.schemas[channel]!.parse({}))
        .toThrow(/schema|required|invalid/i);
      expect(() => composition.schemas[channel]!.parse({
        ...validPayload(channel),
        unexpected: true,
      })).toThrow(/unknown|unexpected|schema/i);
    }
    await expect(composition.handle({
      senderId: 17,
      channel: 'run:start',
      payload: {
        ...validPayload('run:start'),
        utilityOwnerId: 'utility:forged',
      },
    })).rejects.toThrow(/unknown|owner|schema/i);
    expect(testHarness.calls).toEqual([]);
  });

  test('accepts frozen Gate and workspace bootstrap definitions on run:prepare', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const composition = createDesktopUtilityComposition(harness().dependencies);

    expect(() => composition.schemas['run:prepare']!.parse({
      ...validPayload('run:prepare'),
      gateDefinitions: {},
      bootstrapDefinitions: {
        'bootstrap:auto-test': {
          schemaVersion: '1',
          id: 'bootstrap:auto-test',
        },
      },
      bootstrapDefinitionId: 'bootstrap:auto-test',
    })).not.toThrow();
  });

  test('routes every fixed channel to its injected real use-case boundary', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const testHarness = harness();
    const composition = createDesktopUtilityComposition(testHarness.dependencies);

    for (const channel of channels) {
      if (channel.startsWith('run:') && channel !== 'run:prepare') {
        testHarness.owners.set('run:1', 'utility:desktop:stable');
      }
      await composition.handle({
        senderId: 17,
        channel,
        payload: validPayload(channel),
      });
    }

    expect(testHarness.calls.map(({ operation }) => operation)).toEqual([
      'definition.validate',
      'definition.createRevision',
      'definition.getRevision',
      'run.prepare',
      'prompt.preview',
      'run.start',
      'run.cancel',
      'run.submitDecision',
      'review.getRunDetail',
      'review.exportMarkdown',
    ]);
  });

  test('wires prepare → ownership → start → detail → export with one stable Utility owner', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const testHarness = harness();
    const composition = createDesktopUtilityComposition(testHarness.dependencies);

    const prepared = await composition.handle({
      senderId: 17,
      channel: 'run:prepare',
      payload: validPayload('run:prepare'),
    });
    expect(prepared).toMatchObject({ runId: 'run:1', status: 'Preparing' });
    expect(testHarness.dependencies.runOwnership.claim).toHaveBeenCalledWith(
      'run:1',
      'utility:desktop:stable',
    );

    const started = await composition.handle({
      senderId: 17,
      channel: 'run:start',
      payload: validPayload('run:start'),
    });
    expect(started).toMatchObject({ runId: 'run:1', status: 'Running' });
    expect(testHarness.calls.find(({ operation }) => operation === 'run.start'))
      .toMatchObject({
        input: {
          runId: 'run:1',
          utilityOwnerId: 'utility:desktop:stable',
        },
      });

    await composition.handle({
      senderId: 17,
      channel: 'run:get-detail',
      payload: validPayload('run:get-detail'),
    });
    await composition.handle({
      senderId: 17,
      channel: 'run:export-markdown',
      payload: validPayload('run:export-markdown'),
    });
    expect(testHarness.dependencies.runOwnership.assertOwned)
      .toHaveBeenCalledWith('run:1', 'utility:desktop:stable');
    expect(testHarness.calls.slice(-2).map(({ operation }) => operation)).toEqual([
      'review.getRunDetail',
      'review.exportMarkdown',
    ]);
  });

  test('freezes the revision object crossing the definition:get-revision boundary so the Utility can never hand out a mutable snapshot', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const testHarness = harness();
    testHarness.dependencies.definition.getRevision = vi.fn(async () => ({
      id: 'revision:1',
      contentHash: `sha256:${'a'.repeat(64)}`,
      nodes: [{ id: 'test', writeScope: ['tests/**'] }],
    }));
    const composition = createDesktopUtilityComposition(testHarness.dependencies);

    const revision = await composition.handle({
      senderId: 17,
      channel: 'definition:get-revision',
      payload: validPayload('definition:get-revision'),
    }) as Record<string, unknown>;

    expect(Object.isFrozen(revision)).toBe(true);
    expect(Object.isFrozen(revision.nodes)).toBe(true);
    expect(Object.isFrozen((revision.nodes as unknown[])[0])).toBe(true);
    expect(() => {
      (revision as { contentHash: string }).contentHash = 'sha256:tampered';
    }).toThrow(TypeError);
  });

  test('strips credential-shaped fields and sessionRef from prompt:preview responses before they cross the Utility boundary, even if a use case forgets to redact them', async () => {
    const { createDesktopUtilityComposition } = await loadComposition();
    const testHarness = harness();
    testHarness.dependencies.prompt.preview = vi.fn(async () => ({
      mode: 'full',
      currentHead: '7'.repeat(40),
      promptHash: `sha256:${'b'.repeat(64)}`,
      configHash: `sha256:${'c'.repeat(64)}`,
      sections: [{ name: 'executor', source: 'frozen_catalog', text: 'ROLE=mainline' }],
      sessionRef: 'session:leaked',
      apiKey: 'sk-leaked-value',
    }));
    const composition = createDesktopUtilityComposition(testHarness.dependencies);

    const preview = await composition.handle({
      senderId: 17,
      channel: 'prompt:preview',
      payload: validPayload('prompt:preview'),
    }) as Record<string, unknown>;

    expect(preview).not.toHaveProperty('sessionRef');
    expect(preview).not.toHaveProperty('apiKey');
    expect(JSON.stringify(preview)).not.toMatch(/sk-leaked-value/u);
    expect(preview).toMatchObject({
      mode: 'full',
      currentHead: '7'.repeat(40),
      promptHash: `sha256:${'b'.repeat(64)}`,
      configHash: `sha256:${'c'.repeat(64)}`,
    });
  });

  test('resolves adapterKind/modelConfigId/toolProfile from a frozen execution-profile catalog entry and rejects an unknown executorId without falling back to string guessing', async () => {
    const path = pathToFileURL(resolve(
      'apps/desktop/src/utility/execution-profile-catalog.ts',
    )).href;
    let module: {
      readonly createExecutionProfileCatalog: (
        profiles: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
      ) => { readonly resolve: (executorId: string) => Readonly<Record<string, unknown>> };
    };
    try {
      module = await import(path) as typeof module;
    } catch (error) {
      throw new Error(
        'M4 production execution-profile catalog is missing',
        { cause: error },
      );
    }
    const misleadingExecutorId = 'executor:codex-flavored-but-frozen-as-claude';
    const catalog = module.createExecutionProfileCatalog({
      [misleadingExecutorId]: {
        modelConfigId: 'model:claude-primary',
        adapterKind: 'claude_code',
        toolProfile: 'workspace_writer',
      },
    });

    expect(catalog.resolve(misleadingExecutorId)).toEqual({
      modelConfigId: 'model:claude-primary',
      adapterKind: 'claude_code',
      toolProfile: 'workspace_writer',
    });
    expect(() => catalog.resolve('executor:unknown')).toThrow(/unknown|catalog/i);
  });

  test('production runtime dependencies never infer adapterKind by matching executorId text and reference the execution-profile catalog module', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(resolve(
      'apps/desktop/src/utility/runtime-dependencies.ts',
    ), 'utf8');
    expect(source).not.toMatch(/executorId[\s\S]{0,60}\.toLowerCase\(\)/u);
    expect(source).not.toMatch(/includes\(\s*['"]claude['"]\s*\)/u);
    expect(source).not.toMatch(/includes\(\s*['"]codex['"]\s*\)/u);
    expect(source).toMatch(/execution-profile-catalog/u);
  });

  test('locks the D1 Codex workspace_writer launch mapping: top-level -a never -s workspace-write on start, explicit sandbox_mode/approval_policy replay on resume', async () => {
    const { createCodexCliAdapter } = await import('../../packages/adapters/src/index.js');
    const adapter = createCodexCliAdapter();
    const launchInput = {
      config: { executable: 'codex', model: 'gpt-5.4', timeoutMs: 1_800_000 },
      prompt: { text: 'prompt' },
      worktreeRealpath: '/managed/run-1',
      environment: {},
    };

    const startSpec = adapter.buildStartSpec(launchInput);
    const startArgs = startSpec.args;
    expect(startArgs.slice(0, 5)).toEqual(['-a', 'never', '-s', 'workspace-write', '-C']);
    expect(startArgs).not.toContain('-s workspace-write');

    const resumeSpec = adapter.buildResumeSpec(
      { id: 'session:codex', opaqueRef: 'thread-1' },
      launchInput,
    );
    const resumeArgs = resumeSpec.args;
    expect(resumeArgs.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(resumeArgs).not.toContain('-a');
    expect(resumeArgs).not.toContain('-s');
    const dashCIndexes = resumeArgs.flatMap((value, index) => (value === '-c' ? [index] : []));
    const configOverrides = dashCIndexes.map((index) => resumeArgs[index + 1]);
    expect(configOverrides).toEqual(
      expect.arrayContaining(['sandbox_mode="workspace-write"', 'approval_policy="never"']),
    );
  });

  test('locks the D1 Claude workspace_writer launch mapping: Read,Write,Edit + acceptEdits + safe-mode on start, with resume repeating the same profile', async () => {
    const { createClaudeCliAdapter } = await import('../../packages/adapters/src/index.js');
    const adapter = createClaudeCliAdapter({ createSessionId: () => 'session-fixed' });
    const launchInput = {
      config: { executable: 'claude', model: 'sonnet', timeoutMs: 1_800_000 },
      prompt: { text: 'prompt' },
      worktreeRealpath: '/managed/run-1',
      environment: {},
    };

    const startSpec = adapter.buildStartSpec(launchInput);
    const startArgs = startSpec.args;
    expect(startArgs).toEqual(
      expect.arrayContaining([
        '--tools', 'Read,Write,Edit',
        '--permission-mode', 'acceptEdits',
        '--safe-mode',
      ]),
    );
    expect(startArgs).not.toContain('dontAsk');

    const resumeSpec = adapter.buildResumeSpec(
      { id: 'session:claude', opaqueRef: 'session-fixed' },
      launchInput,
    );
    const resumeArgs = resumeSpec.args;
    expect(resumeArgs).toEqual(
      expect.arrayContaining([
        '--tools', 'Read,Write,Edit',
        '--permission-mode', 'acceptEdits',
        '--safe-mode',
        '--resume', 'session-fixed',
      ]),
    );
    expect(resumeArgs).not.toContain('dontAsk');
  });

  test('runtime imports the production composition and contains no Proxy, placeholder, or unavailable path', async () => {
    const { readFile } = await import('node:fs/promises');
    const runtime = await readFile(resolve(
      'apps/desktop/src/utility/runtime.ts',
    ), 'utf8');
    expect(runtime).toMatch(/createDesktopUtilityComposition/u);
    expect(runtime).not.toMatch(/\bProxy\b|placeholder|unavailable/u);
  });

  describe('S3: a real controlEffectExecution wired into the production RunEffectExecutor', () => {
    const commit = (character: string): string => character.repeat(40);
    const digest = (character: string): string => `sha256:${character.repeat(64)}`;

    async function loadDesktopControlEffectExecution(): Promise<{
      readonly createDesktopControlEffectExecution: (dependencies: {
        readonly workspace: {
          inspect(): Promise<{
            readonly head: string;
            readonly staged: boolean;
            readonly changes: readonly { readonly kind: string; readonly path: string }[];
          }>;
        };
        readonly roleReview?: {
          review(input: Readonly<Record<string, unknown>>): Promise<{
            readonly disposition: 'admit' | 'return_to_requester' | 'wait_for_user';
            readonly evidence?: readonly unknown[];
          }>;
        };
      }) => {
        readonly execute: (input: {
          readonly run: unknown;
          readonly effect: Readonly<Record<string, unknown>>;
          readonly decision: Readonly<Record<string, unknown>>;
        }) => Promise<Readonly<Record<string, unknown>>>;
      };
    }> {
      const path = pathToFileURL(resolve(
        'apps/desktop/src/utility/runtime-dependencies.ts',
      )).href;
      const runtimeModule = await import(path) as Readonly<Record<string, unknown>>;
      if (typeof runtimeModule.createDesktopControlEffectExecution !== 'function') {
        throw new Error(
          'Desktop createDesktopControlEffectExecution factory is missing',
        );
      }
      return runtimeModule as {
        createDesktopControlEffectExecution: (dependencies: never) => {
          execute: (input: never) => Promise<Readonly<Record<string, unknown>>>;
        };
      };
    }

    function collaborationIssue(startHead: string) {
      return {
        schemaVersion: '1' as const,
        classification: 'test_fixture_defect' as const,
        reproduction: { failingIds: ['s3-fixture-regression'] },
        expected: 'The frozen contract remains satisfied.',
        actual: 'The fixture is stale relative to the frozen contract.',
        evidence: [],
        workspace: { startHead, currentHead: startHead },
        requestedAction: 'Repair the test fixture without changing production scope.',
      };
    }

    const requesterActivationId = 'activation:impl:s3';
    const requesterStartHead = commit('1');
    const checkpointCommit = commit('2');

    function baseRunFacts(frameId: string) {
      const issue = collaborationIssue(requesterStartHead);
      return {
        runId: `run:s3-${frameId}`,
        version: 5,
        snapshot: {
          schemaVersion: '1',
          id: `snapshot:s3-${frameId}`,
          definitionContentHash: digest('a'),
          definition: {
            id: 'revision:s3',
            contentHash: digest('a'),
            linearOrder: ['test', 'implementation'],
            nextNodeById: { test: 'implementation', implementation: null },
            nodes: [
              {
                id: 'test',
                executorId: 'executor:test',
                writeScope: ['packages/**/tests/**'],
              },
              {
                id: 'implementation',
                executorId: 'executor:impl',
                writeScope: ['packages/**/src/**'],
              },
            ],
            collaborationByRequester: {
              implementation: {
                requesterNodeId: 'implementation',
                collaboratorNodeId: 'test',
                maxRounds: 2,
                onLimit: 'wait_for_user',
                roleReviewPolicyId: 'review:policy-1',
              },
            },
          },
        },
        state: {
          status: 'Running',
          currentNodeId: 'implementation',
          activeActivationId: requesterActivationId,
          activeCollaborationFrame: {
            id: frameId,
            requesterActivationId,
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            round: 1,
            roleReviewPolicyId: 'review:policy-1',
          },
          collaborationRounds: { implementation: 1 },
          pendingEffect: null,
        },
        activations: [
          {
            id: 'activation:test:mainline',
            nodeId: 'test',
            role: 'mainline',
            cause: 'flow_start',
            status: 'inactive',
            startHead: commit('0'),
          },
          {
            id: requesterActivationId,
            nodeId: 'implementation',
            role: 'mainline',
            cause: 'flow_next',
            status: 'active',
            startHead: requesterStartHead,
          },
        ],
        attempts: [
          {
            id: 'attempt:test:mainline',
            activationId: 'activation:test:mainline',
            number: 1,
            status: 'completed',
          },
          {
            id: `attempt:${requesterActivationId}`,
            activationId: requesterActivationId,
            number: 1,
            status: 'completed',
          },
        ],
        records: {
          outcomeByActivation: {
            'activation:test:mainline': {
              schemaVersion: '1',
              type: 'completed',
              output: { summary: 'baseline tests are green', data: {} },
            },
            [requesterActivationId]: {
              schemaVersion: '1',
              type: 'collaboration_requested',
              issue,
            },
          },
          retryApprovedActivationIds: [],
          restoredActivationIds: [],
          deliveryByActivation: {
            'activation:test:mainline': { commit: commit('1') },
          },
          requiredGatePassedActivationIds: ['activation:test:mainline'],
          collaborationRequestByFrame: {
            [frameId]: { schemaVersion: '1', type: 'collaboration_requested', issue },
          },
          hardCheckPassedFrameIds: [] as string[],
          checkpointByFrame: {} as Record<string, unknown>,
          roleReviewByFrame: {},
          admissionByFrame: {},
          collaborationDeliveryByFrame: {},
        },
        audit: Array.from({ length: 5 }, (_, index) => ({
          sequence: index + 1,
          type: 'FixtureFact',
        })),
        effects: [],
      };
    }

    test('request_collaboration_check: a real write_artifact effect performs only a read-only workspace inspect and returns a passed hard check for the correct frame, never creating a checkpoint', async () => {
      const { createDesktopControlEffectExecution } = await loadDesktopControlEffectExecution();
      const frameId = 'frame:s3-hard-check';
      const run = baseRunFacts(frameId);
      const workspaceCalls: string[] = [];
      const workspace = {
        async inspect() {
          workspaceCalls.push('inspect');
          return {
            head: requesterStartHead,
            staged: false,
            changes: [{ kind: 'modified', path: 'packages/impl/src/a.ts' }],
          };
        },
        async createBoundary() {
          workspaceCalls.push('createBoundary');
          throw new Error('a collaboration hard check must never create a checkpoint');
        },
      };
      const controlEffectExecution = createDesktopControlEffectExecution({ workspace });
      const productionExecutor = createProductionRunEffectExecutor({
        workspace,
        gateExecution: {
          execute: async () => {
            throw new Error('a write_artifact effect must never run a gate');
          },
        },
        executeAgentAttempt: async () => {
          throw new Error('a write_artifact effect must never start an agent attempt');
        },
        controlEffectExecution,
        clock: () => new Date('2026-07-29T00:00:00.000Z'),
      });
      const effect = {
        schemaVersion: '1',
        id: 'effect:s3-hard-check',
        kind: 'write_artifact',
        decisionType: 'request_collaboration_check',
        runId: run.runId,
        activationId: requesterActivationId,
        frameId,
        createdAtSequence: 6,
        createdAt: '2026-07-29T00:00:00.000Z',
        intentHash: digest('c'),
      };
      const decision = { type: 'request_collaboration_check', frameId };

      const result = await productionExecutor.execute({ run, effect, decision });

      expect(result).toMatchObject({
        effectId: effect.id,
        kind: 'write_artifact',
        frameId,
        hardCheck: 'passed',
      });
      expect(workspaceCalls).toEqual(['inspect']);
    });

    test('request_role_review: reuses the scheduler checkpoint and a persisted passed hard check, forwards the commit to roleReview, and returns a structured disposition without inspecting or creating a checkpoint again', async () => {
      const { createDesktopControlEffectExecution } = await loadDesktopControlEffectExecution();
      const frameId = 'frame:s3-role-review';
      const run = baseRunFacts(frameId);
      run.records.hardCheckPassedFrameIds = [frameId];
      run.records.checkpointByFrame = {
        [frameId]: { commit: checkpointCommit, effectId: 'effect:s3-checkpoint' },
      };
      const workspace = {
        async inspect() {
          throw new Error('a role review must not inspect the workspace again');
        },
        async createBoundary() {
          throw new Error('a role review must not create a checkpoint again');
        },
      };
      const roleReviewCalls: unknown[] = [];
      const roleReview = {
        async review(input: Readonly<Record<string, unknown>>) {
          roleReviewCalls.push(input);
          return {
            disposition: 'admit' as const,
            evidence: [{
              schemaVersion: '1',
              id: 'artifact:s3-role-review-evidence',
              contentHash: digest('e'),
              sizeBytes: 1,
            }],
          };
        },
      };
      const controlEffectExecution = createDesktopControlEffectExecution({
        workspace,
        roleReview,
      });
      const productionExecutor = createProductionRunEffectExecutor({
        workspace,
        gateExecution: {
          execute: async () => {
            throw new Error('a write_artifact effect must never run a gate');
          },
        },
        executeAgentAttempt: async () => {
          throw new Error('a write_artifact effect must never start an agent attempt');
        },
        controlEffectExecution,
        clock: () => new Date('2026-07-29T00:00:00.000Z'),
      });
      const effect = {
        schemaVersion: '1',
        id: 'effect:s3-role-review',
        kind: 'write_artifact',
        decisionType: 'request_role_review',
        runId: run.runId,
        activationId: requesterActivationId,
        frameId,
        createdAtSequence: 7,
        createdAt: '2026-07-29T00:00:00.000Z',
        intentHash: digest('d'),
      };
      const decision = { type: 'request_role_review', frameId };

      const result = await productionExecutor.execute({ run, effect, decision });

      expect(result).toMatchObject({
        effectId: effect.id,
        kind: 'write_artifact',
        frameId,
        disposition: 'admit',
      });
      expect(roleReviewCalls).toEqual([
        expect.objectContaining({
          frameId,
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          checkpointCommit,
        }),
      ]);
    });
  });
});
