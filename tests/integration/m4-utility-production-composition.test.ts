import { describe, expect, test, vi } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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

  test('runtime imports the production composition and contains no Proxy, placeholder, or unavailable path', async () => {
    const { readFile } = await import('node:fs/promises');
    const runtime = await readFile(resolve(
      'apps/desktop/src/utility/runtime.ts',
    ), 'utf8');
    expect(runtime).toMatch(/createDesktopUtilityComposition/u);
    expect(runtime).not.toMatch(/\bProxy\b|placeholder|unavailable/u);
  });
});
