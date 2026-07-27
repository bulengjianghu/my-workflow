import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { AtomicMarkdownExportStore } from '../../packages/adapters/src/index.js';

const roots: string[] = [];

async function temporaryRoot(prefix: string): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), prefix));
  roots.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(
    async (path) => rm(path, { recursive: true, force: true }),
  ));
});

describe('M4.3 AtomicMarkdownExportStore hardening', () => {
  test('rejects a managed run directory symlink without writing outside run-files', async () => {
    const runFilesRoot = await temporaryRoot('m4-run-files-');
    const outside = await temporaryRoot('m4-outside-');
    await symlink(outside, join(runFilesRoot, 'run:m4'), 'dir');
    const store = new AtomicMarkdownExportStore(runFilesRoot);

    await expect(store.writeAtomically({
      runId: 'run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
      content: '# must not escape\n',
    })).rejects.toThrow(/symlink|realpath|managed|escape/i);
    expect(await readdir(outside)).toEqual([]);
  });

  test('does not follow a pre-existing report.md symlink during replacement', async () => {
    const runFilesRoot = await temporaryRoot('m4-run-files-');
    const outside = await temporaryRoot('m4-outside-');
    const runDirectory = join(runFilesRoot, 'run:m4');
    await mkdir(runDirectory, { mode: 0o700 });
    const outsideReport = join(outside, 'report.md');
    await writeFile(outsideReport, '# outside stays unchanged\n');
    await symlink(outsideReport, join(runDirectory, 'report.md'));
    const store = new AtomicMarkdownExportStore(runFilesRoot);

    await expect(store.writeAtomically({
      runId: 'run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
      content: '# must not replace a symlink\n',
    })).rejects.toThrow(/symlink|regular|managed|unsafe/i);
    expect(await readFile(outsideReport, 'utf8')).toBe(
      '# outside stays unchanged\n',
    );
  });

  test('publishes a regular owner-only report and persists the containing directory after rename', async () => {
    const runFilesRoot = await temporaryRoot('m4-run-files-');
    const store = new AtomicMarkdownExportStore(runFilesRoot);
    const sourcePath = resolve(
      'packages/adapters/src/store/atomic-markdown-export-store.ts',
    );

    await store.writeAtomically({
      runId: 'run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
      content: '# durable report\n',
    });

    const directory = join(runFilesRoot, 'run:m4');
    const report = join(directory, 'report.md');
    const directoryMetadata = await stat(directory);
    const reportMetadata = await lstat(report);
    expect(directoryMetadata.isDirectory()).toBe(true);
    expect(directoryMetadata.mode & 0o077).toBe(0);
    expect(reportMetadata.isFile()).toBe(true);
    expect(reportMetadata.isSymbolicLink()).toBe(false);
    expect(reportMetadata.mode & 0o077).toBe(0);
    expect(await readdir(directory)).toEqual(['report.md']);

    // Directory fsync is the durable publication boundary after rename. It is
    // not externally observable without privileged syscall tracing, so this
    // assertion accepts either an inline sync or a dedicated helper.
    const source = await readFile(sourcePath, 'utf8');
    const afterRename = source.slice(source.indexOf('await rename('));
    const inlineDirectorySync =
      /open\(\s*directory\s*,\s*['"]r['"][\s\S]*?\.sync\(\)/u.test(
        afterRename,
      );
    const delegatedDirectorySync =
      /syncDirectory\(\s*directory\s*\)/u.test(afterRename)
      && /syncDirectory[\s\S]*?open\([\s\S]*?\.sync\(\)/u.test(source);
    expect(inlineDirectorySync || delegatedDirectorySync).toBe(true);
  });
});
