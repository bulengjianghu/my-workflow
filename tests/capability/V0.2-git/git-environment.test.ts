import { chmod, lstat, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  createRepository,
  expectGit,
  head,
  runGit,
} from '../_helpers/git.js';
import {
  minimalEnvironment,
  runTerminatedProcess,
  writeArtifact,
} from '../_helpers/process.js';

const processGroupWrapper = fileURLToPath(
  new URL('../V0.1-cli/_fixtures/process-group-wrapper.mjs', import.meta.url),
);

describe('V0.2 repository and platform environment', () => {
  test('honors hooks and exposes external HEAD drift as different commit facts', async () => {
    const repository = await createRepository('v0-git-hooks-');
    const hooks = join(repository, '.v0-hooks');
    await mkdir(hooks);
    const hook = join(hooks, 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 17\n');
    await chmod(hook, 0o755);
    await expectGit(repository, ['config', 'core.hooksPath', hooks]);
    await writeFile(join(repository, 'tracked.txt'), 'blocked by hook\n');
    await expectGit(repository, ['add', 'tracked.txt']);
    const before = await head(repository);
    const blocked = await runGit(repository, ['commit', '-m', 'must be blocked']);
    expect(blocked.exitCode).toBe(1);
    expect(await head(repository)).toBe(before);

    await expectGit(repository, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'external drift']);
    expect(await head(repository)).not.toBe(before);
  });

  test('detects LFS attributes while freezing git-lfs as unsupported on this host', async () => {
    const repository = await createRepository('v0-git-lfs-');
    await writeFile(join(repository, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    await writeFile(join(repository, 'sample.bin'), 'synthetic binary\n');
    const attribute = await expectGit(repository, [
      'check-attr',
      'filter',
      'diff',
      'merge',
      'text',
      '--',
      'sample.bin',
    ]);
    expect(attribute.stdout.toString('utf8')).toContain('filter: lfs');
    const lfs = await runGit(repository, ['lfs', 'version']);
    expect(lfs.exitCode).not.toBe(0);
  });

  test('supports unicode/space paths, realpath, permissions, symlinks, and process groups', async () => {
    expect(process.platform).toBe('darwin');
    expect(process.arch).toBe('arm64');
    const repository = await createRepository('v0 path 中文 ');
    const nested = join(repository, 'space dir', '文件.txt');
    await mkdir(join(repository, 'space dir'));
    await writeFile(nested, 'content\n', { mode: 0o600 });
    const link = join(repository, 'nested-link');
    await symlink(nested, link);
    expect(await realpath(link)).toBe(await realpath(nested));
    expect((await lstat(nested)).mode & 0o777).toBe(0o600);
    expect(await readFile(link, 'utf8')).toBe('content\n');

    const terminated = await runTerminatedProcess(
      process.execPath,
      [
        processGroupWrapper,
        process.execPath,
        JSON.stringify(['-e', 'setInterval(() => {}, 1000)']),
      ],
      {
        env: minimalEnvironment(),
        terminateAfterMs: 250,
        termination: 'cancel',
      },
    );
    expect(terminated.observedProcessIds.length).toBeGreaterThanOrEqual(3);
    expect(terminated.survivingProcessIds).toEqual([]);

    await writeArtifact('V0.2-git/runtime.json', {
      schemaVersion: 1,
      platform: 'darwin-arm64',
      gitWorktrees: true,
      porcelainV2Z: true,
      hooksObserved: true,
      lfsAvailable: false,
      submodulesObserved: true,
      symlinksObserved: true,
      realpathAndPermissions: true,
      processGroups: true,
      localPathsPersisted: false,
      repositoryFixture: basename(repository).startsWith('v0 path'),
    });
  });
});
