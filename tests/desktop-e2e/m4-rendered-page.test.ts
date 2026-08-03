import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test, vi } from 'vitest';

type DesktopViewModule = {
  readonly DesktopApp: (props: Readonly<Record<string, unknown>>) => unknown;
};

async function loadDesktopView(): Promise<DesktopViewModule> {
  const modulePath = pathToFileURL(resolve(
    'apps/desktop/src/renderer/desktop-view.tsx',
  )).href;
  try {
    return await import(modulePath) as DesktopViewModule;
  } catch (error) {
    throw new Error(
      'M4 visible Desktop page capability is missing',
      { cause: error },
    );
  }
}

function visibleText(markup: string): string {
  return markup
    .replaceAll(/<[^>]+>/gu, ' ')
    .replaceAll(/&(?:amp|quot|#x27|lt|gt);/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

describe('M4.2-M4.3 visible Desktop page', () => {
  test('renders structured nodes, field errors, immutable revision facts, and all run controls', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {
          prepareRun: vi.fn(),
          previewPrompt: vi.fn(),
          startRun: vi.fn(),
          cancelRun: vi.fn(),
          submitHumanDecision: vi.fn(),
          getRunDetail: vi.fn(),
          exportRunMarkdown: vi.fn(),
        },
        editor: {
          nodes: [
            { id: 'test', type: 'agent', executorId: 'executor:test' },
            {
              id: 'implementation',
              type: 'agent',
              executorId: 'executor:implementation',
            },
          ],
          fieldErrors: {
            'nodes.1.writeScope.0': ['write scope escapes project'],
          },
          revision: {
            id: 'revision:m4:1',
            contentHash: `sha256:${'a'.repeat(64)}`,
            createdAt: '2026-07-24T03:04:05.006Z',
          },
        },
        run: {
          runId: 'run:m4',
          status: 'WaitingForUser',
          decisionPoint: {
            id: 'decision:m4',
            options: [{ id: 'option:continue', label: 'Continue' }],
          },
        },
      },
    ));
    const text = visibleText(markup);

    expect(text).toMatch(/test/u);
    expect(text).toMatch(/implementation/u);
    expect(text).toMatch(/executor:test/u);
    expect(text).toMatch(/write scope escapes project/u);
    expect(text).toMatch(/revision:m4:1/u);
    expect(text).toMatch(new RegExp(`sha256:${'a'.repeat(64)}`, 'u'));
    expect(text).toMatch(/prepare/i);
    expect(text).toMatch(/prompt preview/i);
    expect(text).toMatch(/start/i);
    expect(text).toMatch(/cancel/i);
    expect(text).toMatch(/Continue/u);
    expect(markup).toMatch(/<(?:button|form)\b/u);
  });

  test('renders the shared eight-section prompt preview with section source, mode, current HEAD, promptHash/configHash, and never a credential value or sessionRef', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {
          prepareRun: vi.fn(),
          previewPrompt: vi.fn(),
          startRun: vi.fn(),
          cancelRun: vi.fn(),
          submitHumanDecision: vi.fn(),
          getRunDetail: vi.fn(),
          exportRunMarkdown: vi.fn(),
        },
        editor: { nodes: [], fieldErrors: {} },
        promptPreview: {
          mode: 'resume_delta',
          currentHead: '7'.repeat(40),
          promptHash: `sha256:${'c'.repeat(64)}`,
          configHash: `sha256:${'d'.repeat(64)}`,
          sections: [
            { name: 'executor', source: 'frozen_catalog', text: 'ROLE=mainline [redacted]' },
            { name: 'node', source: 'frozen_revision', text: 'CURRENT_TASK=implementation' },
            { name: 'runInput', source: 'run_snapshot', text: '[redacted input payload]' },
            { name: 'context', source: 'run_snapshot', text: '[redacted context payload]' },
            { name: 'predecessorOutput', source: 'derived_fact', text: '[redacted]' },
            { name: 'collaborationInput', source: 'derived_fact', text: '[redacted]' },
            { name: 'workspace', source: 'live_workspace', text: 'HEAD=[dynamic]' },
            { name: 'resultProtocol', source: 'frozen_catalog', text: 'RESULT_PROTOCOL=NodeOutcome v1' },
          ],
          sessionRef: 'session:should-never-render',
          apiKey: 'sk-should-never-render',
        },
      },
    ));
    const text = visibleText(markup);

    expect(text).toMatch(/resume_delta/u);
    expect(text).toMatch(new RegExp('7'.repeat(40), 'u'));
    expect(text).toMatch(new RegExp(`sha256:${'c'.repeat(64)}`, 'u'));
    expect(text).toMatch(new RegExp(`sha256:${'d'.repeat(64)}`, 'u'));
    for (const source of [
      'frozen_catalog',
      'frozen_revision',
      'run_snapshot',
      'derived_fact',
      'live_workspace',
    ]) {
      expect(text).toMatch(new RegExp(source, 'u'));
    }
    expect(text).not.toMatch(/session:should-never-render/u);
    expect(text).not.toMatch(/sk-should-never-render/u);
  });

  test('marks a frozen revision as immutable with no edit-in-place control, exposing only new-revision and prepare-run actions', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {
          prepareRun: vi.fn(),
          previewPrompt: vi.fn(),
          startRun: vi.fn(),
          cancelRun: vi.fn(),
          submitHumanDecision: vi.fn(),
          getRunDetail: vi.fn(),
          exportRunMarkdown: vi.fn(),
        },
        editor: {
          nodes: [{ id: 'test', type: 'agent', executorId: 'executor:test' }],
          fieldErrors: {},
          revision: {
            id: 'revision:m4:2',
            contentHash: `sha256:${'a'.repeat(64)}`,
            createdAt: '2026-07-24T03:04:05.006Z',
          },
        },
      },
    ));
    const text = visibleText(markup);

    expect(text).toMatch(/immutable/i);
    expect(markup).not.toMatch(/edit revision/iu);
    expect(markup).not.toMatch(/aria-label="Edit revision"/iu);
  });

  test('renders RunDetail source labels, stable trace links, Gate/Git evidence, and Markdown export entry', async () => {
    const { DesktopApp } = await loadDesktopView();
    const markup = renderToStaticMarkup(createElement(
      DesktopApp as never,
      {
        api: {
          getRunDetail: vi.fn(),
          exportRunMarkdown: vi.fn(),
        },
        editor: { nodes: [], fieldErrors: {} },
        runDetail: {
          runId: 'run:m4',
          summary: { status: 'Completed', finalHead: '4'.repeat(40) },
          timeline: [
            {
              sequence: 1,
              source: 'machine',
              type: 'GateCompleted',
              traceRefs: ['gate-result:green', 'artifact:stdout'],
            },
            {
              sequence: 2,
              source: 'model',
              type: 'ModelOutcomeAccepted',
              traceRefs: ['attempt:impl:1'],
            },
            {
              sequence: 3,
              source: 'human',
              type: 'HumanDecisionResolved',
              traceRefs: ['decision:m4'],
            },
            {
              sequence: 4,
              source: 'derived',
              type: 'CollaborationReturned',
              traceRefs: ['frame:m4'],
            },
          ],
          gates: [{
            gateId: 'gate:green',
            status: 'passed',
            artifactRefs: ['artifact:stdout'],
          }],
          gitDelivery: {
            branch: 'my-workflow/run-m4',
            finalHead: '4'.repeat(40),
          },
        },
      },
    ));
    const text = visibleText(markup);

    for (const source of ['machine', 'model', 'human', 'derived']) {
      expect(text).toMatch(new RegExp(source, 'iu'));
    }
    expect(text).toMatch(/gate:green/u);
    expect(text).toMatch(/artifact:stdout/u);
    expect(text).toMatch(/my-workflow\/run-m4/u);
    expect(text).toMatch(new RegExp('4'.repeat(40), 'u'));
    expect(text).toMatch(/export markdown/i);
    expect(markup).toMatch(/(?:href|data-trace-ref)="(?:gate-result:green|artifact:stdout)"/u);
  });
});
