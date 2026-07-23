import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  createRepository,
  expectGit,
  head,
  runGit,
} from '../_helpers/git.js';

describe('V0.2 Git worktree primitives', () => {
  test('creates, conflicts, locks, unlocks, and cleans managed worktrees', async () => {
    const repository = await createRepository('v0-git-worktree-');
    const parent = join(tmpdir(), `${basename(repository)}-worktrees`);
    const runWorktree = join(parent, 'run workspace');
    const conflictingWorktree = join(parent, 'conflict');
    await mkdir(parent, { recursive: true });

    await expectGit(repository, ['worktree', 'add', '-b', 'v0/run', runWorktree, 'HEAD']);
    const conflict = await runGit(repository, [
      'worktree',
      'add',
      conflictingWorktree,
      'v0/run',
    ]);
    expect(conflict.exitCode).not.toBe(0);
    expect(conflict.stderr.toString('utf8')).toContain('already used by worktree');

    await expectGit(repository, [
      'worktree',
      'lock',
      '--reason',
      'V0 managed lock',
      runWorktree,
    ]);
    const lockedRemoval = await runGit(repository, ['worktree', 'remove', runWorktree]);
    expect(lockedRemoval.exitCode).not.toBe(0);
    expect(lockedRemoval.stderr.toString('utf8')).toContain('locked');

    await expectGit(repository, ['worktree', 'unlock', runWorktree]);
    await expectGit(repository, ['worktree', 'remove', runWorktree]);
    await expectGit(repository, ['worktree', 'prune']);
    await expect(access(runWorktree)).rejects.toThrow();
    const list = await expectGit(repository, ['worktree', 'list', '--porcelain']);
    expect(list.stdout.toString('utf8')).not.toContain(runWorktree);
    await rm(parent, { recursive: true, force: true });
  });

  test('creates a detached validation worktree at an exact non-HEAD commit', async () => {
    const repository = await createRepository('v0-git-validation-');
    const baseline = await head(repository);
    await writeFile(join(repository, 'tracked.txt'), 'current head\n');
    await expectGit(repository, ['commit', '-am', 'advance source']);
    const current = await head(repository);
    const validation = join(tmpdir(), `${basename(repository)}-validation`);

    await expectGit(repository, ['worktree', 'add', '--detach', validation, baseline]);
    expect(await readFile(join(validation, 'tracked.txt'), 'utf8')).toBe('baseline\n');
    expect(await head(validation)).toBe(baseline);
    expect(await head(repository)).toBe(current);
    const branch = await runGit(validation, ['symbolic-ref', '-q', 'HEAD']);
    expect(branch.exitCode).not.toBe(0);

    await expectGit(repository, ['worktree', 'remove', validation]);
  });
});
