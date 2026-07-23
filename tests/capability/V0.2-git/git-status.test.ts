import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { createRepository, expectGit } from '../_helpers/git.js';

function statusRecords(raw: Buffer): string[] {
  return raw.toString('utf8').split('\0').filter((record) => record.length > 0);
}

describe('V0.2 porcelain v2 -z facts', () => {
  test('reports additions, deletions, renames, modes, untracked files, and symlinks', async () => {
    const repository = await createRepository('v0-git-status-');
    await Promise.all([
      writeFile(join(repository, 'delete.txt'), 'delete\n'),
      writeFile(join(repository, 'rename.txt'), 'rename\n'),
      writeFile(join(repository, 'mode.sh'), '#!/bin/sh\nexit 0\n'),
    ]);
    await chmod(join(repository, 'mode.sh'), 0o644);
    await symlink('tracked.txt', join(repository, 'tracked-link'));
    await expectGit(repository, ['add', '.']);
    await expectGit(repository, ['commit', '-m', 'status fixtures']);

    await Promise.all([
      writeFile(join(repository, 'added.txt'), 'added\n'),
      writeFile(join(repository, 'untracked.txt'), 'untracked\n'),
    ]);
    await expectGit(repository, ['mv', 'rename.txt', 'renamed.txt']);
    await expectGit(repository, ['rm', 'delete.txt']);
    await expectGit(repository, ['add', 'added.txt']);
    await chmod(join(repository, 'mode.sh'), 0o755);

    const status = await expectGit(repository, [
      'status',
      '--porcelain=v2',
      '-z',
      '--untracked-files=all',
    ]);
    const records = statusRecords(status.stdout);
    expect(records.some((record) => record.startsWith('1 A.') && record.endsWith(' added.txt'))).toBe(
      true,
    );
    expect(records.some((record) => record.startsWith('1 D.') && record.endsWith(' delete.txt'))).toBe(
      true,
    );
    expect(records.some((record) => record.startsWith('2 R.'))).toBe(true);
    expect(records).toContain('rename.txt');
    expect(
      records.some(
        (record) =>
          record.startsWith('1 .M') &&
          record.includes(' 100644 100644 100755 ') &&
          record.endsWith(' mode.sh'),
      ),
    ).toBe(true);
    expect(records).toContain('? untracked.txt');
    expect(
      records.some(
        (record) => record.includes(' 120000 120000 120000 ') && record.endsWith(' tracked-link'),
      ),
    ).toBe(false);
  });

  test('reports a dirty submodule with explicit submodule state', async () => {
    const child = await createRepository('v0-git-submodule-child-');
    const parent = await createRepository('v0-git-submodule-parent-');
    await expectGit(parent, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      child,
      'deps/child',
    ]);
    await expectGit(parent, ['commit', '-am', 'add submodule']);
    await mkdir(join(parent, 'deps', 'child'), { recursive: true });
    await writeFile(join(parent, 'deps', 'child', 'tracked.txt'), 'dirty child\n');

    const status = await expectGit(parent, ['status', '--porcelain=v2', '-z']);
    const records = statusRecords(status.stdout);
    expect(
      records.some(
        (record) =>
          record.startsWith('1 .M S.M.') && record.endsWith(' deps/child'),
      ),
    ).toBe(true);
  });
});
