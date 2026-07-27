import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

type DesktopViewModule = {
  readonly DesktopApp: (props: Readonly<Record<string, unknown>>) => unknown;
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
});
