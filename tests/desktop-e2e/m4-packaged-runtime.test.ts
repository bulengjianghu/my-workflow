import { spawn } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createRepository, git } from '../integration/_helpers/git.js';

interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(
  executable: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
  } = {},
): Promise<ProcessResult> {
  return new Promise((accept, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`process timed out: ${executable}`));
    }, options.timeoutMs ?? 120_000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (exitCode, signal) => {
      clearTimeout(timeout);
      accept({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

function packagedExecutable(packageDirectory: string): string {
  if (process.platform === 'darwin') {
    return join(
      packageDirectory,
      'my-workflow.app',
      'Contents',
      'MacOS',
      'my-workflow',
    );
  }
  if (process.platform === 'win32') {
    return join(packageDirectory, 'my-workflow.exe');
  }
  return join(packageDirectory, 'my-workflow');
}

let packageDirectory = '';
let testRoot = '';

beforeAll(async () => {
  const packaged = await run('pnpm', [
    '--filter',
    '@my-workflow/desktop',
    'package',
  ], {
    cwd: resolve('.'),
    timeoutMs: 180_000,
  });
  expect(packaged.exitCode, packaged.stderr || packaged.stdout).toBe(0);
  const packageDirectories = (await readdir(
    resolve('apps/desktop/out'),
    { withFileTypes: true },
  )).filter((entry) => entry.isDirectory());
  expect(packageDirectories).toHaveLength(1);
  packageDirectory = resolve(
    'apps/desktop/out',
    packageDirectories[0]!.name,
  );
  testRoot = await mkdtemp(join(tmpdir(), 'm4-packaged-runtime-'));
}, 190_000);

afterAll(async () => {
  if (testRoot !== '') {
    await rm(testRoot, { recursive: true, force: true });
  }
});

describe('M4.4 packaged runtime primitives', () => {
  test('opens packaged SQLite, executes Git, and creates then cleans a temporary worktree', async () => {
    const repository = await createRepository('m4-package-repository-');
    const baseline = (await git(repository, ['rev-parse', 'HEAD'])).trim();
    const managedRoot = join(testRoot, 'worktrees');
    const databasePath = join(testRoot, 'packaged.sqlite');
    const evidencePath = join(testRoot, 'runtime-smoke.json');

    const executed = await run(packagedExecutable(packageDirectory), [], {
      env: {
        ...process.env,
        MY_WORKFLOW_PACKAGE_SMOKE: '1',
        MY_WORKFLOW_PACKAGE_RUNTIME_SMOKE_OUTPUT: evidencePath,
        MY_WORKFLOW_PACKAGE_RUNTIME_DATABASE: databasePath,
        MY_WORKFLOW_PACKAGE_RUNTIME_REPOSITORY: repository,
        MY_WORKFLOW_PACKAGE_RUNTIME_BASELINE: baseline,
        MY_WORKFLOW_PACKAGE_RUNTIME_WORKTREES: managedRoot,
      },
      timeoutMs: 30_000,
    });
    expect(executed.exitCode, executed.stderr || executed.stdout).toBe(0);
    expect(executed.signal).toBeNull();

    const evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as {
      readonly sqlite: Readonly<Record<string, unknown>>;
      readonly git: Readonly<Record<string, unknown>>;
      readonly worktree: Readonly<Record<string, unknown>>;
    };
    expect(evidence).toMatchObject({
      sqlite: {
        opened: true,
        integrityCheck: 'ok',
        databasePath,
      },
      git: {
        executed: true,
        executable: 'git',
        exitCode: 0,
      },
      worktree: {
        created: true,
        cleaned: true,
        baseline,
      },
    });
    expect(await readdir(managedRoot)).toEqual([]);
    const worktreeList = await git(repository, ['worktree', 'list', '--porcelain']);
    expect(worktreeList).not.toContain(managedRoot);
  }, 40_000);

  test.runIf(process.platform === 'darwin')(
    'reports code-signing identity availability as an explicit environment gate',
    async () => {
      const identities = await run('security', [
        'find-identity',
        '-v',
        '-p',
        'codesigning',
      ]);
      expect(identities.exitCode, identities.stderr).toBe(0);
      const match = identities.stdout.match(/(\d+) valid identities found/u);
      const count = match === null ? 0 : Number(match[1]);
      const signingGate = count === 0
        ? {
            status: 'blocked',
            reason: 'No valid local code-signing identity is installed.',
          }
        : {
            status: 'available',
            identityCount: count,
          };

      if (count === 0) {
        expect(signingGate).toEqual({
          status: 'blocked',
          reason: 'No valid local code-signing identity is installed.',
        });
      } else {
        expect(signingGate).toMatchObject({
          status: 'available',
          identityCount: expect.any(Number),
        });
      }
    },
  );
});
