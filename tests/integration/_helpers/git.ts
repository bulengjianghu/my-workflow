import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await execute('git', [...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return result.stdout;
}

export async function createRepository(prefix: string): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), prefix));
  await git(repository, ['init', '--initial-branch=main']);
  await git(repository, ['config', 'user.name', 'M1 Integration']);
  await git(repository, ['config', 'user.email', 'm1@example.invalid']);
  await writeFile(join(repository, 'tracked.txt'), 'baseline\n');
  await git(repository, ['add', 'tracked.txt']);
  await git(repository, ['commit', '-m', 'baseline']);
  return repository;
}

export async function head(repository: string): Promise<string> {
  return (await git(repository, ['rev-parse', 'HEAD'])).trim();
}
