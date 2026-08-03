import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test } from 'vitest';

interface ElectronDriverModule {
  readonly runRealElectronScenario: (input: {
    readonly scenario: Readonly<Record<string, unknown>>;
    readonly fixtureCompositionPath: string;
  }) => Promise<Readonly<Record<string, unknown>>>;
}

async function loadDriver(): Promise<ElectronDriverModule> {
  const path = pathToFileURL(resolve(
    'apps/desktop/src/main/e2e-driver.ts',
  )).href;
  try {
    return await import(path) as ElectronDriverModule;
  } catch (error) {
    throw new Error(
      'M4 real Electron BrowserWindow/preload/Main/Utility E2E driver is missing',
      { cause: error },
    );
  }
}

describe('M4.4 real Electron E2E driver contract', () => {
  test('Main integrates an opt-in test driver without weakening production BrowserWindow security', async () => {
    const main = await readFile(resolve('apps/desktop/src/main/index.ts'), 'utf8');
    expect(main).toMatch(/e2e-driver|runRealElectronScenario/u);
    expect(main).toMatch(/contextIsolation:\s*true/u);
    expect(main).toMatch(/nodeIntegration:\s*false/u);
    expect(main).toMatch(/sandbox:\s*true/u);
  });

  test('launches the real four-process chain and drives definition error, frozen revision, and prepare→start→detail→export through UI/IPC', async () => {
    const { runRealElectronScenario } = await loadDriver();
    const driverSource = await readFile(resolve(
      'apps/desktop/src/main/e2e-driver.ts',
    ), 'utf8');
    expect(driverSource).toMatch(/electron|BrowserWindow/u);
    expect(driverSource).not.toMatch(/renderToStaticMarkup|react-dom\/server/u);
    const fixtureCompositionPath = resolve(
      'tests/desktop-e2e/_fixtures/m4-local-utility-composition.mjs',
    );
    const evidence = await runRealElectronScenario({
      fixtureCompositionPath,
      scenario: {
        steps: [
          { action: 'validateDefinition', definition: { nodes: [] } },
          {
            action: 'createRevision',
            definition: {
              nodes: [{ id: 'test', type: 'agent' }],
              linearOrder: ['test'],
            },
          },
          { action: 'prepareRun' },
          { action: 'startRun' },
          { action: 'refreshRunDetail' },
          { action: 'exportMarkdown' },
        ],
      },
    });

    expect(evidence).toMatchObject({
      realElectron: true,
      processes: {
        main: true,
        utility: true,
        preload: true,
        renderer: true,
      },
      browserWindow: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
      rendererNodeProbe: {
        requireType: 'undefined',
        processType: 'undefined',
        fsAccessible: false,
      },
      ipc: {
        usedNamedChannelsOnly: true,
        senderValidated: true,
      },
      results: {
        validation: {
          valid: false,
          fieldErrorsVisible: true,
        },
        revision: {
          frozen: true,
          revisionIdVisible: true,
        },
        preparedRun: { visible: true },
        startedRun: { visible: true },
        runDetail: { visible: true },
        exportResult: { visible: true, relativePath: 'report.md' },
      },
    });
  }, 190_000);

  test('drives prompt preview through the named prompt:preview IPC channel and exposes the shared eight-section preview without bypassing Utility, credential values, or sessionRef', async () => {
    const { runRealElectronScenario } = await loadDriver();
    const fixtureCompositionPath = resolve(
      'tests/desktop-e2e/_fixtures/m4-local-utility-composition.mjs',
    );
    const evidence = await runRealElectronScenario({
      fixtureCompositionPath,
      scenario: {
        steps: [
          {
            action: 'createRevision',
            definition: {
              nodes: [{ id: 'test', type: 'agent' }],
              linearOrder: ['test'],
            },
          },
          { action: 'prepareRun' },
          { action: 'startRun' },
          { action: 'previewPrompt' },
        ],
      },
    });

    expect(evidence).toMatchObject({
      realElectron: true,
      ipc: {
        usedNamedChannelsOnly: true,
        senderValidated: true,
      },
      results: {
        promptPreview: {
          visible: true,
          usedIpcChannel: 'prompt:preview',
          sectionsVisible: true,
          modeVisible: true,
          currentHeadVisible: true,
          promptHashVisible: true,
          configHashVisible: true,
          credentialLeaked: false,
          sessionRefLeaked: false,
        },
      },
    });
  }, 190_000);
});
