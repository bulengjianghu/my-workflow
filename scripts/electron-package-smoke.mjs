import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const outDirectory = path.resolve('apps/desktop/out');
const packageDirectories = (await readdir(outDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => path.join(outDirectory, entry.name));

if (packageDirectories.length !== 1) {
  throw new Error(`Expected exactly one packaged application, found ${packageDirectories.length}.`);
}

const packageDirectory = packageDirectories[0];
const executable =
  process.platform === 'darwin'
    ? path.join(packageDirectory, 'my-workflow.app', 'Contents', 'MacOS', 'my-workflow')
    : process.platform === 'win32'
      ? path.join(packageDirectory, 'my-workflow.exe')
      : path.join(packageDirectory, 'my-workflow');

await new Promise((resolve, reject) => {
  const child = spawn(executable, [], {
    env: { ...process.env, MY_WORKFLOW_PACKAGE_SMOKE: '1' },
    shell: false,
    stdio: 'inherit',
  });
  const timeout = setTimeout(() => {
    child.kill('SIGKILL');
    reject(new Error('Packaged Electron smoke timed out.'));
  }, 15_000);

  child.once('error', (error) => {
    clearTimeout(timeout);
    reject(error);
  });
  child.once('exit', (code, signal) => {
    clearTimeout(timeout);
    if (code === 0 && signal === null) {
      resolve();
      return;
    }
    reject(new Error(`Packaged Electron smoke exited with code ${code}, signal ${signal}.`));
  });
});

process.stdout.write('Packaged Electron application launched and exited successfully.\n');
