import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

interface LifecycleModule {
  readonly createDesktopLifecycle: (
    dependencies: Readonly<Record<string, unknown>>,
  ) => {
    readonly openWindow: () => unknown;
    readonly activate: () => unknown;
    readonly dispose: () => unknown;
    readonly health: () => Readonly<Record<string, unknown>>;
  };
}

class FakeWindow extends EventEmitter {
  readonly webContents: { readonly id: number };

  constructor(id: number) {
    super();
    this.webContents = { id };
  }
}

async function loadLifecycle(): Promise<LifecycleModule> {
  const modulePath = pathToFileURL(resolve(
    'apps/desktop/src/main/desktop-lifecycle.ts',
  )).href;
  try {
    return await import(modulePath) as LifecycleModule;
  } catch (error) {
    throw new Error(
      'M4 testable Main window/Utility lifecycle capability is missing',
      { cause: error },
    );
  }
}

function harness() {
  let nextWindowId = 0;
  const windows: FakeWindow[] = [];
  const utilities: Array<{
    readonly kill: ReturnType<typeof vi.fn>;
  }> = [];
  const activeHandlers = new Set<string>();
  const register = vi.fn((channel: string) => {
    if (activeHandlers.has(channel)) {
      throw new Error(`DUPLICATE_HANDLER:${channel}`);
    }
    activeHandlers.add(channel);
  });
  const remove = vi.fn((channel: string) => {
    activeHandlers.delete(channel);
  });
  const closeTransport = vi.fn();
  const dependencies = {
    createWindow: vi.fn(() => {
      const window = new FakeWindow(++nextWindowId);
      windows.push(window);
      return window;
    }),
    spawnUtility: vi.fn(() => {
      const utility = { kill: vi.fn() };
      utilities.push(utility);
      return utility;
    }),
    createTransport: vi.fn(() => ({
      close: closeTransport,
      health: () => ({ status: 'healthy' }),
    })),
    ipc: { register, remove },
    channels: ['run:get-detail', 'run:export-markdown'],
  };
  return {
    dependencies,
    windows,
    utilities,
    activeHandlers,
    register,
    remove,
    closeTransport,
  };
}

describe('M4.1 Main window and Utility lifecycle', () => {
  test('window close unregisters IPC, closes transport, and terminates its Utility process', async () => {
    const { createDesktopLifecycle } = await loadLifecycle();
    const testHarness = harness();
    const lifecycle = createDesktopLifecycle(testHarness.dependencies);
    lifecycle.openWindow();

    expect(testHarness.activeHandlers).toEqual(new Set([
      'run:get-detail',
      'run:export-markdown',
    ]));
    expect(testHarness.utilities).toHaveLength(1);
    testHarness.windows[0]!.emit('closed');

    expect(testHarness.remove).toHaveBeenCalledTimes(2);
    expect(testHarness.activeHandlers.size).toBe(0);
    expect(testHarness.closeTransport).toHaveBeenCalledOnce();
    expect(testHarness.utilities[0]!.kill).toHaveBeenCalledOnce();
    expect(lifecycle.health()).toMatchObject({
      status: 'stopped',
      windowOpen: false,
      utilityRunning: false,
    });
  });

  test('macOS-style activate after close creates one fresh Utility and does not duplicate IPC registration', async () => {
    const { createDesktopLifecycle } = await loadLifecycle();
    const testHarness = harness();
    const lifecycle = createDesktopLifecycle(testHarness.dependencies);
    lifecycle.openWindow();
    testHarness.windows[0]!.emit('closed');

    lifecycle.activate();

    expect(testHarness.windows).toHaveLength(2);
    expect(testHarness.utilities).toHaveLength(2);
    expect(testHarness.utilities[0]!.kill).toHaveBeenCalledOnce();
    expect(testHarness.utilities[1]!.kill).not.toHaveBeenCalled();
    expect(testHarness.activeHandlers).toEqual(new Set([
      'run:get-detail',
      'run:export-markdown',
    ]));
    expect(testHarness.register).toHaveBeenCalledTimes(4);
    expect(lifecycle.health()).toMatchObject({
      status: 'healthy',
      windowOpen: true,
      utilityRunning: true,
    });
  });

  test('repeated activate while a window is open is idempotent', async () => {
    const { createDesktopLifecycle } = await loadLifecycle();
    const testHarness = harness();
    const lifecycle = createDesktopLifecycle(testHarness.dependencies);
    lifecycle.openWindow();

    lifecycle.activate();
    lifecycle.activate();

    expect(testHarness.windows).toHaveLength(1);
    expect(testHarness.utilities).toHaveLength(1);
    expect(testHarness.register).toHaveBeenCalledTimes(2);
  });

  test('dispose is idempotent after either an open or already-closed window', async () => {
    const { createDesktopLifecycle } = await loadLifecycle();
    const testHarness = harness();
    const lifecycle = createDesktopLifecycle(testHarness.dependencies);
    lifecycle.openWindow();

    lifecycle.dispose();
    lifecycle.dispose();

    expect(testHarness.activeHandlers.size).toBe(0);
    expect(testHarness.closeTransport).toHaveBeenCalledOnce();
    expect(testHarness.utilities[0]!.kill).toHaveBeenCalledOnce();
  });
});
