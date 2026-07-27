import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  lstat,
  open,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';

function safeSegment(value: string): string {
  if (
    value === '.'
    || value === '..'
    || !/^[A-Za-z0-9][A-Za-z0-9:._-]*$/u.test(value)
  ) {
    throw new Error('invalid run owner path segment');
  }
  return value;
}

export class AtomicMarkdownExportStore {
  constructor(readonly runFilesRoot: string) {}

  async writeAtomically(input: {
    readonly runId: string;
    readonly ownerRunId?: string;
    readonly relativePath: string;
    readonly content: string;
  }) {
    const runId = safeSegment(input.runId);
    if (
      input.ownerRunId !== undefined
      && input.ownerRunId !== input.runId
    ) {
      throw new Error('Markdown owner does not match run');
    }
    if (input.relativePath !== 'report.md') {
      throw new Error('Markdown path must be the owned relative report.md path');
    }
    const directory = join(this.runFilesRoot, runId);
    await mkdir(this.runFilesRoot, { recursive: true, mode: 0o700 });
    const rootRealpath = await realpath(this.runFilesRoot);
    try {
      const existingDirectory = await lstat(directory);
      if (existingDirectory.isSymbolicLink() || !existingDirectory.isDirectory()) {
        throw new Error('managed run directory is an unsafe symlink or non-directory');
      }
      if ((existingDirectory.mode & 0o077) !== 0) {
        throw new Error('managed run directory permissions are not owner-only');
      }
    } catch (error) {
      if (
        typeof error !== 'object'
        || error === null
        || Reflect.get(error, 'code') !== 'ENOENT'
      ) {
        throw error;
      }
      await mkdir(directory, { mode: 0o700 });
    }
    const directoryRealpath = await realpath(directory);
    if (
      directoryRealpath !== join(rootRealpath, runId)
      || !directoryRealpath.startsWith(`${rootRealpath}/`)
    ) {
      throw new Error('managed run directory realpath escapes run-files');
    }
    await lstat(join(directory, 'report.md')).then(
      (existingReport) => {
        if (existingReport.isSymbolicLink() || !existingReport.isFile()) {
          throw new Error('existing Markdown report is an unsafe symlink or non-file');
        }
      },
      (error: unknown) => {
        if (
          typeof error !== 'object'
          || error === null
          || Reflect.get(error, 'code') !== 'ENOENT'
        ) {
          throw error;
        }
      },
    );
    const path = join(directory, 'report.md');
    const partial = join(directory, `.report.${randomUUID()}.partial`);
    const bytes = Buffer.from(input.content, 'utf8');
    const contentHash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    try {
      const handle = await open(partial, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(partial, path);
      const directoryHandle = await open(directory, 'r');
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } finally {
      await rm(partial, { force: true });
    }
    return {
      schemaVersion: '1' as const,
      id: `report:${input.runId}`,
      ownerRunId: input.runId,
      relativePath: 'report.md' as const,
      path,
      sizeBytes: bytes.byteLength,
      contentHash,
    };
  }
}
