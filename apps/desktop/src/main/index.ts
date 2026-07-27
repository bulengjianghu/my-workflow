import {
  app,
  BrowserWindow,
  ipcMain,
  utilityProcess,
  type UtilityProcess,
} from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createDesktopLifecycle,
} from './desktop-lifecycle.js';
import {
  driveRealElectronScenario,
  writeRealElectronEvidence,
} from './e2e-driver.js';
import {
  createUtilityTransport,
  DESKTOP_CHANNELS,
} from './utility-transport.js';

let smokeUtility: UtilityProcess | undefined;

const spawnUtility = (): UtilityProcess =>
  utilityProcess.fork(path.join(__dirname, 'utility.js'), [], {
    serviceName: 'my-workflow-utility',
  });

const createWindow = (): BrowserWindow => {
  const window = new BrowserWindow({
    height: 720,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
    },
    width: 1080,
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL !== undefined) {
    void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void window.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }
  return window;
};

const lifecycle = createDesktopLifecycle({
  createWindow,
  spawnUtility,
  createTransport: ({ window, utility }) => {
    const electronUtility = utility as UtilityProcess;
    const runtimeRoot = process.env.MY_WORKFLOW_DESKTOP_DATA_ROOT
      ?? path.join(app.getPath('userData'), 'runtime');
    electronUtility.postMessage({
      type: 'configure',
      senderId: window.webContents.id,
      runtimeRoot,
    });
    return createUtilityTransport({
      port: electronUtility as unknown as Parameters<
        typeof createUtilityTransport
      >[0]['port'],
      timeoutMs: 30_000,
      idGenerator: () => `desktop:${randomUUID()}`,
    });
  },
  ipc: {
    register: (channel, { window, transport }) => {
      ipcMain.handle(channel, async (event, payload: unknown) => {
        if (event.sender.id !== window.webContents.id) {
          throw new Error('unauthorized Desktop IPC sender');
        }
        return transport.request(channel, payload);
      });
    },
    remove: (channel) => ipcMain.removeHandler(channel),
  },
  channels: DESKTOP_CHANNELS,
});

if (process.env.MY_WORKFLOW_PACKAGE_SMOKE === '1') {
  void app.whenReady().then(() => {
    smokeUtility = spawnUtility();
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      smokeUtility?.kill();
      app.exit(code);
    };
    const timeout = setTimeout(() => finish(1), 25_000);
    smokeUtility.on('message', (message: unknown) => {
      if (
        typeof message !== 'object'
        || message === null
        || Array.isArray(message)
        || Reflect.get(message, 'type') !== 'package-smoke-result'
      ) {
        return;
      }
      clearTimeout(timeout);
      const ok = Reflect.get(message, 'ok') === true;
      if (!ok) {
        const diagnostic = Reflect.get(message, 'error');
        console.error(
          `Package runtime smoke failed: ${
            typeof diagnostic === 'string' ? diagnostic : 'unknown error'
          }`,
        );
      }
      finish(ok ? 0 : 1);
    });
    smokeUtility.on('exit', (code) => {
      clearTimeout(timeout);
      finish(code === 0 ? 0 : 1);
    });
  });
} else {
  void app.whenReady().then(async () => {
    const window = lifecycle.openWindow() as BrowserWindow;
    if (process.env.MY_WORKFLOW_DESKTOP_E2E === '1') {
      const scenario = JSON.parse(
        process.env.MY_WORKFLOW_DESKTOP_E2E_SCENARIO ?? '{}',
      ) as Readonly<Record<string, unknown>>;
      const evidence = await driveRealElectronScenario(window, scenario);
      const evidencePath = process.env.MY_WORKFLOW_DESKTOP_E2E_EVIDENCE;
      if (evidencePath === undefined) {
        throw new Error('Desktop E2E evidence path is required');
      }
      await writeRealElectronEvidence(evidencePath, evidence);
      const abruptTerminationRequested = Array.isArray(scenario.steps)
        && scenario.steps.some(
          (step) =>
            typeof step === 'object'
            && step !== null
            && !Array.isArray(step)
            && Reflect.get(step, 'action') === 'terminateApplicationAbruptly',
        );
      if (abruptTerminationRequested) {
        return;
      }
      app.exit(0);
    }
  }).catch((error: unknown) => {
    console.error(
      'Desktop E2E failed:',
      error instanceof Error ? error.stack ?? error.message : String(error),
    );
    app.exit(1);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) lifecycle.activate();
  });

  app.on('before-quit', () => {
    lifecycle.dispose();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
