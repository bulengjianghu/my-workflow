import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(desktopRoot, '../..');
const cacheKey = createHash('sha256')
  .update(workspaceRoot)
  .digest('hex')
  .slice(0, 20);
const coordinationRoot = join(
  tmpdir(),
  `my-workflow-electron-package-${cacheKey}`,
);
const lockPath = `${coordinationRoot}.lock`;
const stampPath = `${coordinationRoot}.json`;
const temporaryStampPath = `${stampPath}.${process.pid}.tmp`;
const staleLockMs = 5 * 60 * 1000;

const excludedDirectories = new Set([
  '.git',
  '.vite',
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

async function filesBelow(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name))) {
    const candidate = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!excludedDirectories.has(entry.name)) {
        files.push(...await filesBelow(candidate));
      }
    } else if (entry.isFile()) {
      files.push(candidate);
    }
  }
  return files;
}

async function sourceFingerprint() {
  const roots = [
    join(workspaceRoot, 'apps/desktop'),
    join(workspaceRoot, 'packages'),
  ];
  const files = [
    join(workspaceRoot, 'package.json'),
    join(workspaceRoot, 'pnpm-lock.yaml'),
    join(workspaceRoot, 'pnpm-workspace.yaml'),
    join(workspaceRoot, 'tsconfig.json'),
    ...await Promise.all(roots.map(filesBelow)).then((groups) => groups.flat()),
  ].sort();
  const hash = createHash('sha256');
  hash.update(`${process.platform}:${process.arch}:${process.versions.node}\0`);
  for (const file of files) {
    hash.update(file.slice(workspaceRoot.length));
    hash.update('\0');
    hash.update(await readFile(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function packagedApplicationExists() {
  const outputRoot = join(desktopRoot, 'out');
  try {
    const directories = (await readdir(outputRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory());
    if (directories.length !== 1) return false;
    const packageRoot = join(outputRoot, directories[0].name);
    const executable = process.platform === 'darwin'
      ? join(packageRoot, 'my-workflow.app', 'Contents', 'MacOS', 'my-workflow')
      : process.platform === 'win32'
        ? join(packageRoot, 'my-workflow.exe')
        : join(packageRoot, 'my-workflow');
    await access(executable);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock() {
  for (;;) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const lock = await stat(lockPath);
        if (Date.now() - lock.mtimeMs > staleLockMs) {
          await rm(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch (lockError) {
        if (lockError?.code === 'ENOENT') continue;
        throw lockError;
      }
      await new Promise((accept) => setTimeout(accept, 100));
    }
  }
}

async function cached(fingerprint) {
  try {
    const stamp = JSON.parse(await readFile(stampPath, 'utf8'));
    return stamp.fingerprint === fingerprint
      && await packagedApplicationExists();
  } catch {
    return false;
  }
}

function runForge() {
  const cli = join(
    workspaceRoot,
    'node_modules',
    '@electron-forge',
    'cli',
    'dist',
    'electron-forge.js',
  );
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, [cli, 'package'], {
      cwd: desktopRoot,
      env: process.env,
      shell: false,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0 && signal === null) {
        accept();
      } else {
        reject(new Error(
          `Electron Forge package failed (${String(code)}/${String(signal)})`,
        ));
      }
    });
  });
}

const fingerprint = await sourceFingerprint();
await acquireLock();
try {
  if (await cached(fingerprint)) {
    process.stdout.write('Reusing matching Electron package output.\n');
  } else {
    await runForge();
    await writeFile(
      temporaryStampPath,
      JSON.stringify({ fingerprint }),
      { encoding: 'utf8', mode: 0o600 },
    );
    await rename(temporaryStampPath, stampPath);
  }
} finally {
  await rm(temporaryStampPath, { force: true });
  await rm(lockPath, { recursive: true, force: true });
}
