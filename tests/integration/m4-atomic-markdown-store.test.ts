import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import * as adapters from '../../packages/adapters/src/index.js';

type AtomicMarkdownExportStoreInstance = {
  readonly writeAtomically: (input: {
    readonly runId: string;
    readonly ownerRunId?: string;
    readonly relativePath: string;
    readonly content: string;
  }) => Promise<Readonly<Record<string, unknown>>>;
};

type AtomicMarkdownExportStoreConstructor = new (
  runFilesRoot: string,
) => AtomicMarkdownExportStoreInstance;

const AtomicMarkdownExportStore = (adapters as unknown as {
  readonly AtomicMarkdownExportStore: AtomicMarkdownExportStoreConstructor;
}).AtomicMarkdownExportStore;

const temporaryRoots: string[] = [];

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'm4-markdown-store-'));
  temporaryRoots.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(async (path) => {
    await chmod(path, 0o700).catch(() => undefined);
    await rm(path, { recursive: true, force: true });
  }));
});

describe('M4.3 AtomicMarkdownExportStore', () => {
  test('publishes only run-files/<run-id>/report.md with owner/hash metadata and no partial file', async () => {
    const runFilesRoot = await root();
    const store = new AtomicMarkdownExportStore(runFilesRoot);
    const content = '# Run run:m4\n\nCompleted.\n';

    const reference = await store.writeAtomically({
      runId: 'run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
      content,
    });

    const reportPath = join(runFilesRoot, 'run:m4', 'report.md');
    expect(await readFile(reportPath, 'utf8')).toBe(content);
    expect(await readdir(join(runFilesRoot, 'run:m4'))).toEqual(['report.md']);
    expect(reference).toMatchObject({
      schemaVersion: '1',
      id: 'report:run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
      path: reportPath,
      sizeBytes: Buffer.byteLength(content),
      contentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
    });
  });

  test.each([
    { runId: '../outside', ownerRunId: '../outside', relativePath: 'report.md' },
    { runId: 'run:m4', ownerRunId: 'run:other', relativePath: 'report.md' },
    { runId: 'run:m4', ownerRunId: 'run:m4', relativePath: '../report.md' },
    { runId: 'run:m4', ownerRunId: 'run:m4', relativePath: '/tmp/report.md' },
    { runId: 'run:m4', ownerRunId: 'run:m4', relativePath: 'nested/report.md' },
  ])('rejects unsafe path or owner input without publishing: $runId $ownerRunId $relativePath', async (input) => {
    const runFilesRoot = await root();
    const store = new AtomicMarkdownExportStore(runFilesRoot);

    await expect(store.writeAtomically({
      ...input,
      content: '# forbidden',
    })).rejects.toThrow(/owner|path|relative|run/i);
    expect(await readdir(runFilesRoot)).toEqual([]);
  });

  test('replaces an existing report atomically and leaves no partial file', async () => {
    const runFilesRoot = await root();
    const store = new AtomicMarkdownExportStore(runFilesRoot);
    const command = {
      runId: 'run:m4',
      ownerRunId: 'run:m4',
      relativePath: 'report.md',
    };
    await store.writeAtomically({ ...command, content: '# old report\n' });
    await store.writeAtomically({ ...command, content: '# new report\n' });

    const directory = join(runFilesRoot, 'run:m4');
    expect(await readFile(join(directory, 'report.md'), 'utf8')).toBe(
      '# new report\n',
    );
    expect(await readdir(directory)).toEqual(['report.md']);
  });

  test.runIf(typeof process.getuid === 'function' && process.getuid() !== 0)(
    'does not overwrite the prior report when publishing the replacement fails',
    async () => {
      const runFilesRoot = await root();
      const store = new AtomicMarkdownExportStore(runFilesRoot);
      const command = {
        runId: 'run:m4',
        ownerRunId: 'run:m4',
        relativePath: 'report.md',
      };
      await store.writeAtomically({ ...command, content: '# durable old report\n' });
      const directory = join(runFilesRoot, 'run:m4');
      await chmod(directory, 0o500);
      try {
        await expect(store.writeAtomically({
          ...command,
          content: '# replacement that must not publish\n',
        })).rejects.toThrow();
        expect(await readFile(join(directory, 'report.md'), 'utf8')).toBe(
          '# durable old report\n',
        );
        expect((await readdir(directory)).every(
          (entry) => !entry.endsWith('.partial'),
        )).toBe(true);
      } finally {
        await chmod(directory, 0o700);
      }
    },
  );
});
