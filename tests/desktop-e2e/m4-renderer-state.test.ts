import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

import { describe, expect, test, vi } from 'vitest';

interface RendererState {
  readonly validateDefinition: (input: unknown) => Promise<void>;
  readonly createRevision: (input: unknown) => Promise<void>;
  readonly prepareRun: (input: unknown) => Promise<void>;
  readonly previewPrompt: (input: unknown) => Promise<void>;
  readonly startRun: () => Promise<void>;
  readonly cancelRun: () => Promise<void>;
  readonly submitHumanDecision: (input: unknown) => Promise<void>;
  readonly refreshRunDetail: () => Promise<void>;
  readonly exportMarkdown: () => Promise<void>;
  readonly snapshot: () => Readonly<Record<string, unknown>>;
  readonly subscribe: (listener: () => void) => () => void;
}

async function loadRendererState(): Promise<{
  readonly createDesktopRendererState: (
    api: Readonly<Record<string, unknown>>,
  ) => RendererState;
}> {
  const path = pathToFileURL(resolve(
    'apps/desktop/src/renderer/desktop-state.ts',
  )).href;
  try {
    return await import(path) as {
      readonly createDesktopRendererState: (
        api: Readonly<Record<string, unknown>>,
      ) => RendererState;
    };
  } catch (error) {
    throw new Error('M4 Renderer state container is missing', { cause: error });
  }
}

function api() {
  return {
    validateDefinition: vi.fn(async () => ({
      valid: false,
      issues: [{
        path: ['nodes', 0, 'writeScope', 0],
        message: 'write scope escapes project',
      }],
    })),
    createDefinitionRevision: vi.fn(async () => ({
      id: 'revision:1',
      contentHash: `sha256:${'a'.repeat(64)}`,
      nodes: [{ id: 'test' }],
    })),
    getDefinitionRevision: vi.fn(async () => ({ id: 'revision:1' })),
    prepareRun: vi.fn(async () => ({
      runId: 'run:1',
      status: 'Preparing',
    })),
    previewPrompt: vi.fn(async () => ({
      mode: 'full',
      promptHash: `sha256:${'b'.repeat(64)}`,
    })),
    startRun: vi.fn(async () => ({ runId: 'run:1', status: 'Running' })),
    cancelRun: vi.fn(async () => ({ runId: 'run:1', status: 'Cancelled' })),
    submitHumanDecision: vi.fn(async () => ({
      runId: 'run:1',
      status: 'Running',
    })),
    getRunDetail: vi.fn()
      .mockResolvedValueOnce({
        runId: 'run:1',
        summary: { status: 'Running' },
        timeline: [{ sequence: 1 }],
      })
      .mockResolvedValueOnce({
        runId: 'run:1',
        summary: { status: 'Completed' },
        timeline: [{ sequence: 1 }, { sequence: 2 }],
      }),
    exportRunMarkdown: vi.fn(async () => ({
      runId: 'run:1',
      artifact: { id: 'report:run:1', relativePath: 'report.md' },
    })),
  };
}

describe('M4 Renderer state and named preload API wiring', () => {
  test('production Renderer creates the state from window.myWorkflow and renders live snapshots', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/renderer/index.tsx',
    ), 'utf8');
    expect(source).toMatch(/createDesktopRendererState/u);
    expect(source).toMatch(/window\.myWorkflow/u);
    expect(source).toMatch(/subscribe|useSyncExternalStore/u);
    expect(source).not.toMatch(/editor=\{\{\s*nodes:\s*\[\]/u);
  });

  test('retains validation issues, immutable revision, prepared run, prompt preview, and operation results', async () => {
    const { createDesktopRendererState } = await loadRendererState();
    const preload = api();
    const state = createDesktopRendererState(preload);
    const listener = vi.fn();
    const unsubscribe = state.subscribe(listener);

    await state.validateDefinition({ nodes: [] });
    await state.createRevision({ nodes: [{ id: 'test' }] });
    await state.prepareRun({ revisionId: 'revision:1' });
    await state.previewPrompt({ nodeId: 'test' });
    await state.startRun();

    expect(preload.validateDefinition).toHaveBeenCalledOnce();
    expect(preload.createDefinitionRevision).toHaveBeenCalledOnce();
    expect(preload.prepareRun).toHaveBeenCalledOnce();
    expect(preload.previewPrompt).toHaveBeenCalledWith({
      runId: 'run:1',
      nodeId: 'test',
    });
    expect(preload.startRun).toHaveBeenCalledWith({ runId: 'run:1' });
    expect(state.snapshot()).toMatchObject({
      fieldErrors: {
        'nodes.0.writeScope.0': ['write scope escapes project'],
      },
      revision: {
        id: 'revision:1',
        contentHash: `sha256:${'a'.repeat(64)}`,
      },
      preparedRun: { runId: 'run:1', status: 'Preparing' },
      promptPreview: {
        mode: 'full',
        promptHash: `sha256:${'b'.repeat(64)}`,
      },
      run: { runId: 'run:1', status: 'Running' },
      runError: null,
    });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  test('clears prior run detail and prompt preview when a new run is prepared', async () => {
    const { createDesktopRendererState } = await loadRendererState();
    const state = createDesktopRendererState(api());

    await state.prepareRun({ revisionId: 'revision:1' });
    await state.previewPrompt({ nodeId: 'test' });
    await state.refreshRunDetail();
    await state.prepareRun({ revisionId: 'revision:1' });

    expect(state.snapshot()).toMatchObject({
      runDetail: null,
      promptPreview: null,
      preparedRun: { runId: 'run:1' },
    });
  });

  test('retains decision, cancel, detail refresh, and export results instead of discarding button promises', async () => {
    const { createDesktopRendererState } = await loadRendererState();
    const preload = api();
    const state = createDesktopRendererState(preload);
    await state.prepareRun({ revisionId: 'revision:1' });

    await state.submitHumanDecision({
      decisionPointId: 'decision:1',
      optionId: 'option:continue',
    });
    await state.refreshRunDetail();
    await state.refreshRunDetail();
    await state.exportMarkdown();
    await state.cancelRun();

    expect(preload.submitHumanDecision).toHaveBeenCalledWith({
      runId: 'run:1',
      decisionPointId: 'decision:1',
      optionId: 'option:continue',
    });
    expect(preload.getRunDetail).toHaveBeenCalledTimes(2);
    expect(preload.getRunDetail).toHaveBeenLastCalledWith({ runId: 'run:1' });
    expect(preload.exportRunMarkdown).toHaveBeenCalledWith({
      runId: 'run:1',
      destination: 'report.md',
    });
    expect(preload.cancelRun).toHaveBeenCalledWith({ runId: 'run:1' });
    expect(state.snapshot()).toMatchObject({
      decisionResult: { runId: 'run:1', status: 'Running' },
      runDetail: {
        summary: { status: 'Completed' },
        timeline: [{ sequence: 1 }, { sequence: 2 }],
      },
      exportResult: {
        artifact: { id: 'report:run:1', relativePath: 'report.md' },
      },
      run: { runId: 'run:1', status: 'Cancelled' },
    });
  });

  test('captures field errors separately from run-operation errors and remains refreshable after failure', async () => {
    const { createDesktopRendererState } = await loadRendererState();
    const preload = api();
    preload.startRun.mockRejectedValueOnce(new Error('RUN_LEASE_CONFLICT'));
    const state = createDesktopRendererState(preload);
    await state.validateDefinition({ nodes: [] });
    await state.prepareRun({ revisionId: 'revision:1' });

    await expect(state.startRun()).rejects.toThrow('RUN_LEASE_CONFLICT');
    expect(state.snapshot()).toMatchObject({
      fieldErrors: {
        'nodes.0.writeScope.0': ['write scope escapes project'],
      },
      runError: 'RUN_LEASE_CONFLICT',
    });
    await state.refreshRunDetail();
    expect(state.snapshot()).toMatchObject({
      runDetail: { summary: { status: 'Running' } },
      runError: null,
    });
  });
});
