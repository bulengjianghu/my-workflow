import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, test } from 'vitest';

const requiredProductionSymbols = [
  'createRunCommandService',
  'createProductionRunEffectExecutor',
  'SqliteRunStore',
  'GitWorkspaceAdapter',
  'CodexCliAdapter',
  'ClaudeCliAdapter',
  'queryRunDetail',
  'exportRunMarkdown',
] as const;

describe('M4 default Desktop production runtime wiring', () => {
  test('assembles durable M3/Application/Adapter dependencies and has no controlled in-memory run path', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/utility/runtime-dependencies.ts',
    ), 'utf8');

    for (const symbol of requiredProductionSymbols) {
      expect(source, `default runtime is missing ${symbol}`).toContain(symbol);
    }
    expect(source).not.toMatch(
      /const\s+runs\s*=\s*new Map|const\s+revisions\s*=\s*new Map|controlled-memory|status:\s*'Completed'[\s\S]*RunCompleted/u,
    );
    expect(source).toMatch(/runtimeRoot/u);
    expect(source).toMatch(/run-files/u);
    expect(source).toMatch(/runtime\.sqlite|runs\.sqlite/u);
  });

  test('uses the deterministic fixture composition only behind explicit MY_WORKFLOW_DESKTOP_E2E_FIXTURE opt-in', async () => {
    const source = await readFile(resolve(
      'apps/desktop/src/utility/runtime-dependencies.ts',
    ), 'utf8');
    const fixtureReference = source.indexOf('MY_WORKFLOW_DESKTOP_E2E_FIXTURE');
    expect(fixtureReference).toBeGreaterThanOrEqual(0);
    const productionComposition = source.slice(0, fixtureReference);
    const fixtureComposition = source.slice(fixtureReference);

    expect(productionComposition).not.toMatch(
      /createLocalUtilityFixture|controlled-local-e2e-fixture/u,
    );
    expect(fixtureComposition).toMatch(
      /MY_WORKFLOW_DESKTOP_E2E_FIXTURE[\s\S]*import/u,
    );
    expect(fixtureComposition).toMatch(/createLocalUtilityFixture/u);
    expect(source).not.toMatch(
      /MY_WORKFLOW_DESKTOP_E2E(?!_FIXTURE)/u,
    );
  });

  test('Main passes an app.userData-derived stable runtime root to every Utility configure message', async () => {
    const main = await readFile(resolve(
      'apps/desktop/src/main/index.ts',
    ), 'utf8');
    expect(main).toMatch(/app\.getPath\(\s*['"]userData['"]\s*\)/u);
    expect(main).toMatch(/runtimeRoot/u);
    expect(main).toMatch(
      /postMessage\(\s*\{[\s\S]*type:\s*['"]configure['"][\s\S]*runtimeRoot/u,
    );
  });

  test('Utility requires the configured runtime root and supplies it to createRuntimeDependencies', async () => {
    const runtime = await readFile(resolve(
      'apps/desktop/src/utility/runtime.ts',
    ), 'utf8');
    expect(runtime).toMatch(
      /type:\s*['"]configure['"][\s\S]*runtimeRoot/u,
    );
    expect(runtime).toMatch(/runtimeRoot[\s\S]*createRuntimeDependencies/u);
    expect(runtime).toMatch(
      /createRuntimeDependencies\(\s*\{[\s\S]*runtimeRoot/u,
    );
    expect(runtime).toMatch(/runtime root.*required|requires.*runtime root/i);
  });
});
