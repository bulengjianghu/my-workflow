import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

const electronMock = vi.hoisted(() => {
  const exposed = new Map<string, unknown>();
  return {
    exposed,
    contextBridge: {
      exposeInMainWorld: vi.fn((name: string, api: unknown) => {
        exposed.set(name, api);
      }),
    },
    ipcRenderer: {
      invoke: vi.fn(async () => ({ ok: true })),
    },
  };
});

vi.mock('electron', () => ({
  contextBridge: electronMock.contextBridge,
  ipcRenderer: electronMock.ipcRenderer,
}));

await import('../../apps/desktop/src/preload/index.js');
import * as utility from '../../apps/desktop/src/utility/index.js';

type UtilityRequestHandler = (request: {
  readonly senderId: number;
  readonly channel: string;
  readonly payload: unknown;
}) => Promise<unknown>;

type CreateUtilityRequestHandler = (
  dependencies: Readonly<Record<string, unknown>>,
) => UtilityRequestHandler;

const createUtilityRequestHandler = (utility as unknown as {
  readonly createUtilityRequestHandler: CreateUtilityRequestHandler;
}).createUtilityRequestHandler;

const apiMethods = [
  'validateDefinition',
  'createDefinitionRevision',
  'getDefinitionRevision',
  'prepareRun',
  'previewPrompt',
  'startRun',
  'cancelRun',
  'submitHumanDecision',
  'getRunDetail',
  'exportRunMarkdown',
] as const;

describe('M4.1 sandboxed, use-case-named Desktop API', () => {
  test('keeps sandbox, context isolation, and disabled Node integration explicit', async () => {
    const mainSource = await readFile(resolve(
      'apps/desktop/src/main/index.ts',
    ), 'utf8');
    expect(mainSource).toMatch(/contextIsolation:\s*true/u);
    expect(mainSource).toMatch(/nodeIntegration:\s*false/u);
    expect(mainSource).toMatch(/sandbox:\s*true/u);
  });

  test('exposes only frozen use-case methods and no generic IPC, command, file, Git, or database bridge', () => {
    const api = electronMock.exposed.get('myWorkflow') as
      | Record<string, unknown>
      | undefined;
    expect(api).toBeDefined();
    expect(Object.isFrozen(api)).toBe(true);
    expect(Object.keys(api ?? {}).sort()).toEqual([...apiMethods].sort());
    expect(api).not.toHaveProperty('invoke');
    expect(api).not.toHaveProperty('send');
    expect(api).not.toHaveProperty('exec');
    expect(api).not.toHaveProperty('readFile');
    expect(api).not.toHaveProperty('git');
    expect(api).not.toHaveProperty('database');
    for (const method of apiMethods) {
      expect(api?.[method], `${method} must be a named function`).toBeTypeOf('function');
    }
  });

  test('maps each named method to its one fixed channel instead of accepting a caller-selected channel', async () => {
    const api = electronMock.exposed.get('myWorkflow') as Record<
      typeof apiMethods[number],
      (payload: unknown) => Promise<unknown>
    >;
    const expectedChannels = [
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
    ];

    for (const [index, method] of apiMethods.entries()) {
      await api[method]({ request: method });
      expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
        index + 1,
        expectedChannels[index],
        { request: method },
      );
    }
  });

  test('Renderer source has no Node, Git, SQLite, file, shell, Core, or Adapter access', async () => {
    const rendererSource = await readFile(resolve(
      'apps/desktop/src/renderer/index.tsx',
    ), 'utf8');
    expect(rendererSource).not.toMatch(
      /(?:node:|electron|better-sqlite3|child_process|execFile|spawn|@my-workflow\/(?:core|adapters)|\bgit\b|readFile|writeFile)/u,
    );
  });
});

function schema(name: string) {
  return {
    parse: vi.fn((payload: unknown) => {
      if (
        typeof payload !== 'object'
        || payload === null
        || (payload as { schema: unknown }).schema !== name
      ) {
        throw new Error(`INVALID_${name}`);
      }
      return payload;
    }),
  };
}

describe('M4.1 Utility request admission and sole-writer boundary', () => {
  test('rejects a sender other than the owned main window before parsing or executing', async () => {
    const parse = schema('run:cancel');
    const cancelRun = vi.fn();
    const handler = createUtilityRequestHandler({
      senderPolicy: { isAllowed: (senderId: number) => senderId === 7 },
      ownershipPort: { assertRunOwned: vi.fn() },
      schemas: { 'run:cancel': parse },
      useCases: { 'run:cancel': cancelRun },
    });

    await expect(handler({
      senderId: 8,
      channel: 'run:cancel',
      payload: { schema: 'run:cancel', runId: 'run:owned' },
    })).rejects.toThrow(/sender|unauthori/i);
    expect(parse.parse).not.toHaveBeenCalled();
    expect(cancelRun).not.toHaveBeenCalled();
  });

  test('rejects unknown channels and malformed payloads before ownership or use-case execution', async () => {
    const assertRunOwned = vi.fn();
    const cancelRun = vi.fn();
    const handler = createUtilityRequestHandler({
      senderPolicy: { isAllowed: () => true },
      ownershipPort: { assertRunOwned },
      schemas: { 'run:cancel': schema('run:cancel') },
      useCases: { 'run:cancel': cancelRun },
    });

    await expect(handler({
      senderId: 7,
      channel: 'shell:exec',
      payload: {},
    })).rejects.toThrow(/channel|unknown|allow/i);
    await expect(handler({
      senderId: 7,
      channel: 'run:cancel',
      payload: { runId: 'run:owned' },
    })).rejects.toThrow(/invalid|schema/i);
    expect(assertRunOwned).not.toHaveBeenCalled();
    expect(cancelRun).not.toHaveBeenCalled();
  });

  test('checks run ownership before executing run commands and never executes an unowned request', async () => {
    const cancelRun = vi.fn();
    const assertRunOwned = vi.fn(async ({ runId }: { runId: string }) => {
      if (runId !== 'run:owned') throw new Error('RUN_NOT_OWNED');
    });
    const handler = createUtilityRequestHandler({
      senderPolicy: { isAllowed: () => true },
      ownershipPort: { assertRunOwned },
      schemas: { 'run:cancel': schema('run:cancel') },
      useCases: { 'run:cancel': cancelRun },
    });

    await expect(handler({
      senderId: 7,
      channel: 'run:cancel',
      payload: { schema: 'run:cancel', runId: 'run:other' },
    })).rejects.toThrow('RUN_NOT_OWNED');
    expect(cancelRun).not.toHaveBeenCalled();

    await handler({
      senderId: 7,
      channel: 'run:cancel',
      payload: { schema: 'run:cancel', runId: 'run:owned' },
    });
    expect(assertRunOwned).toHaveBeenLastCalledWith({
      runId: 'run:owned',
      senderId: 7,
    });
    expect(cancelRun).toHaveBeenCalledOnce();
  });

  test('keeps business write-capable dependencies out of Main, Preload, and Renderer', async () => {
    const sources = await Promise.all([
      readFile(resolve('apps/desktop/src/main/index.ts'), 'utf8'),
      readFile(resolve('apps/desktop/src/preload/index.ts'), 'utf8'),
      readFile(resolve('apps/desktop/src/renderer/index.tsx'), 'utf8'),
    ]);
    for (const source of sources) {
      expect(source).not.toMatch(
        /@my-workflow\/adapters|better-sqlite3|GitWorkspaceAdapter|SqliteRunStore|child_process|node:fs/u,
      );
    }
  });
});
