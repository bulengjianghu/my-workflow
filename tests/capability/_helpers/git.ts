import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'vitest';

import { minimalEnvironment, runProcess, type ProcessResult } from './process.js';

export async function runGit(
  cwd: string,
  args: readonly string[],
  extraEnvironment: NodeJS.ProcessEnv = {},
): Promise<ProcessResult> {
  return await runProcess('git', args, {
    cwd,
    env: minimalEnvironment({
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      ...extraEnvironment,
    }),
  });
}
export async function expectGit(
  cwd: string,
  args: readonly string[],
): Promise<ProcessResult> {
  const result = await runGit(cwd, args);
  expect(result.exitCode, result.stderr.toString('utf8')).toBe(0);
  return result;
}

export async function createRepository(prefix: string): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), prefix));
  await expectGit(repository, ['init', '--initial-branch=main']);
  await expectGit(repository, ['config', 'user.name', 'V0 Capability']);
  await expectGit(repository, ['config', 'user.email', 'v0@example.invalid']);
  await writeFile(join(repository, 'tracked.txt'), 'baseline\n');
  await expectGit(repository, ['add', 'tracked.txt']);
  await expectGit(repository, ['commit', '-m', 'baseline']);
  return repository;
}

export async function head(repository: string): Promise<string> {
  const result = await expectGit(repository, ['rev-parse', 'HEAD']);
  return result.stdout.toString('utf8').trim();
}
