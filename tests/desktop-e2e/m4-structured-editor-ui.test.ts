import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

type DesktopViewModule = {
  readonly DesktopApp: (props: Readonly<Record<string, unknown>>) => unknown;
  readonly createPrepareIdempotencyKey: (revisionId: string) => string;
  readonly defaultDesktopDraft: Readonly<Record<string, unknown>>;
};

async function loadDesktopView(): Promise<DesktopViewModule> {
  return await import(pathToFileURL(resolve(
    'apps/desktop/src/renderer/desktop-view.tsx',
  )).href) as DesktopViewModule;
}

function visibleText(markup: string): string {
  return markup
    .replaceAll(/<[^>]+>/gu, ' ')
    .replaceAll(/&(?:amp|quot|#x27|lt|gt);/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

describe('M4.2 visible structured workflow editor', () => {
  test('creates a new Prepare intent for every explicit user click', async () => {
    const { createPrepareIdempotencyKey } = await loadDesktopView();

    const first = createPrepareIdempotencyKey('revision:1');
    const second = createPrepareIdempotencyKey('revision:1');

    expect(first).not.toBe(second);
    expect(first).toContain('revision:1');
    expect(second).toContain('revision:1');
  });

  test('provides visible add, remove, order, and per-node configuration controls', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {
          validateDefinition: vi.fn(),
          createDefinitionRevision: vi.fn(),
        },
        editor: { nodes: [], fieldErrors: {} },
      },
    ));
    const text = visibleText(markup);

    expect(text).toMatch(/add node/i);
    expect(text).toMatch(/remove node/i);
    expect(text).toMatch(/move up/i);
    expect(text).toMatch(/move down/i);
    expect(text).toMatch(/node (?:id|identifier)/i);
    expect(text).toMatch(/node type/i);
    expect(text).toMatch(/executor|command id/i);
    expect(text).toMatch(/write scope/i);
    expect(markup).toMatch(/<(?:input|select)[^>]+(?:Node ID|Node type)/iu);
  });

  test('derives a schema-valid linear definition from the visible node editor before validation and freeze', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/renderer/desktop-view.tsx',
    ), 'utf8');

    expect(source).toMatch(/addNode|addWorkflowNode/u);
    expect(source).toMatch(/removeNode|removeWorkflowNode/u);
    expect(source).toMatch(/moveNode|moveWorkflowNode/u);
    expect(source).toMatch(/linearOrder/u);
    expect(source).toMatch(/nextNodeById/u);
    expect(source).toMatch(
      /(?:validateDefinition|createDefinitionRevision)[\s\S]{0,700}(?:linearOrder|structuredDefinition|workflowDefinition)/u,
    );
    expect(source).not.toMatch(
      /definition:\s*parseJson\(\s*['"]Definition['"],\s*definitionText\s*\)/u,
    );
  });

  test('ships the experienced Test to Impl workflow as a restart-persistent local draft', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/renderer/desktop-view.tsx',
    ), 'utf8');

    expect(source).toContain('my-workflow:desktop-draft:v1');
    expect(source).toContain('executor:h5player-demo-test');
    expect(source).toContain('executor:h5player-demo-impl');
    expect(source).toContain('/Users/techbosch/Documents/work2/h5player-demo');
    expect(source).toContain('input:h5player-demo-rerun-failed');
    expect(source).toMatch(/localStorage\.getItem/u);
    expect(source).toMatch(/localStorage\.setItem/u);
  });

  test('ships the Test node with an exact managed RED Gate and workspace bootstrap', async () => {
    const { defaultDesktopDraft } = await loadDesktopView();
    const definition = JSON.parse(String(defaultDesktopDraft.definitionText)) as {
      nodes: Array<{ id: string; gateIds: string[] }>;
    };
    const gates = JSON.parse(String(defaultDesktopDraft.gateDefinitionsText)) as Record<
      string,
      Record<string, unknown>
    >;
    const bootstrapDefinitions = JSON.parse(
      String(defaultDesktopDraft.bootstrapDefinitionsText),
    ) as Record<string, Record<string, unknown>>;
    const testNode = definition.nodes.find(({ id }) => id === 'test');
    const gate = gates['gate:h5player-demo-test-red'];

    expect(testNode?.gateIds).toEqual(['gate:h5player-demo-test-red']);
    expect(gate).toMatchObject({
      required: true,
      executable: 'npm',
      onFailure: 'fail',
      expectation: {
        type: 'dual_baseline',
        clean: { outcome: 'green', failingTestIds: [] },
        wip: { outcome: 'red' },
      },
    });
    expect(
      ((gate?.expectation as Record<string, unknown>).wip as Record<string, unknown>)
        .failingTestIds,
    ).toHaveLength(10);
    expect(defaultDesktopDraft.bootstrapDefinitionId).toBe(
      'bootstrap:h5player-demo-auto-test',
    );
    expect(bootstrapDefinitions['bootstrap:h5player-demo-auto-test']).toMatchObject({
      executable: 'npm',
      args: ['ci', '--prefix', 'packages/auto_test'],
      cwd: '.',
    });
  });

  test('wires dual-baseline Gate and workspace bootstrap execution into Desktop production effects', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/utility/runtime-dependencies.ts',
    ), 'utf8');

    expect(source).toMatch(/executeDualBaselineGate/u);
    expect(source).toMatch(/executeWorkspaceBootstrap/u);
    expect(source).toMatch(/dualBaselineGateExecution/u);
    expect(source).toMatch(/bootstrapExecution/u);
  });

  test('shows execution identity, worktree, and structured attempt failures', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {},
        editor: { nodes: [], fieldErrors: {} },
        run: { runId: 'run:failed' },
        runDetail: {
          runId: 'run:failed',
          summary: {
            status: 'Failed',
            currentNodeId: 'test',
            activeActivationId: 'activation:test:1',
            branch: 'my-workflow/run-failed',
            worktreeRealpath: '/tmp/worktrees/run-failed',
          },
          attempts: [{
            id: 'attempt:test:1',
            status: 'failed',
            nodeId: 'test',
            errorCode: 'PROCESS_TIMEOUT',
            errorMessage: 'process timed out',
            timedOut: true,
          }],
        },
      },
    ));
    const text = visibleText(markup);

    expect(text).toContain('test');
    expect(text).toContain('activation:test:1');
    expect(text).toContain('my-workflow/run-failed');
    expect(text).toContain('/tmp/worktrees/run-failed');
    expect(text).toContain('PROCESS_TIMEOUT');
    expect(text).toContain('process timed out');
  });

  test('rechecks frozen executor authentication immediately before Start', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/utility/runtime-dependencies.ts',
    ), 'utf8');

    expect(source).toMatch(/assertRunExecutionReady/u);
    expect(source).toMatch(/authenticated[^\n]{0,120}true/u);
    expect(source).toMatch(/startRun[\s\S]{0,500}assertRunExecutionReady/u);
  });
});
