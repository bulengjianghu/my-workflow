import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const electronVersion = require('electron/package.json').version;
const nativeModules = ['better-sqlite3', 'node-pty'];

function runPnpm(args, options = {}) {
  return new Promise((accept, reject) => {
    const child = spawn('pnpm', args, {
      cwd: repository,
      env: process.env,
      shell: false,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => accept({ code, signal }));
    options.onChild?.(child);
  });
}

function requireSuccess(label, result) {
  if (result.signal !== null || result.code !== 0) {
    const detail = result.signal ?? `exit ${String(result.code)}`;
    throw Object.assign(new Error(`${label} failed: ${detail}`), {
      exitCode: result.code ?? 1,
    });
  }
}

async function rebuildForNode() {
  const result = await runPnpm(['rebuild', ...nativeModules]);
  requireSuccess('Node ABI restore', result);
}

async function rebuildForElectron() {
  const result = await runPnpm([
    '--filter',
    '@my-workflow/desktop',
    'exec',
    'electron-rebuild',
    '-f',
    '-w',
    nativeModules.join(','),
    '-v',
    electronVersion,
  ]);
  requireSuccess('Electron native rebuild', result);
}

async function startForge() {
  let forgeChild;
  let forwardedSignal = null;
  const forward = (signal) => {
    forwardedSignal = signal;
    forgeChild?.kill(signal);
  };
  const onSigint = () => forward('SIGINT');
  const onSigterm = () => forward('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  try {
    const result = await runPnpm([
      '--filter',
      '@my-workflow/desktop',
      'exec',
      'electron-forge',
      'start',
    ], {
      onChild: (child) => {
        forgeChild = child;
      },
    });
    return {
      ...result,
      signal: result.signal ?? forwardedSignal,
    };
  } finally {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }
}

let forgeResult;
let failure;
let restoreFailure;

try {
  await rebuildForNode();
  await rebuildForElectron();
  forgeResult = await startForge();
} catch (error) {
  failure = error;
} finally {
  try {
    await rebuildForNode();
  } catch (error) {
    restoreFailure = error;
    process.stderr.write(
      `Node ABI restore failed: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

if (restoreFailure !== undefined) {
  process.exitCode = restoreFailure.exitCode ?? 1;
} else if (failure !== undefined) {
  process.stderr.write(
    `${failure instanceof Error ? failure.message : String(failure)}\n`,
  );
  process.exitCode = failure.exitCode ?? 1;
} else if (forgeResult?.signal !== null && forgeResult?.signal !== undefined) {
  process.kill(process.pid, forgeResult.signal);
} else {
  process.exitCode = forgeResult?.code ?? 1;
}
