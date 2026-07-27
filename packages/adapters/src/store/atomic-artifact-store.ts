import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  link,
  open,
  readFile,
  rm,
  stat,
  lstat,
} from 'node:fs/promises';
import { join } from 'node:path';

export interface ArtifactReference {
  readonly schemaVersion: '1';
  readonly id: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly ownerRunId: string;
  readonly path: string;
}

function safeSegment(value: string): string {
  if (
    value === '.'
    || value === '..'
    || !/^[A-Za-z0-9][A-Za-z0-9:._-]*$/u.test(value)
  ) {
    throw new Error('invalid unsafe artifact path segment');
  }
  return value;
}

export class AtomicArtifactStore {
  constructor(readonly root: string) {}

  async write(input: {
    readonly runId: string;
    readonly artifactId: string;
    readonly content: Buffer;
  }): Promise<ArtifactReference> {
    const directory = join(this.root, safeSegment(input.runId));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `${safeSegment(input.artifactId)}.artifact`);
    const contentHash = `sha256:${createHash('sha256').update(input.content).digest('hex')}`;
    try {
      const existing = await readFile(path);
      const existingHash = `sha256:${createHash('sha256').update(existing).digest('hex')}`;
      if (existingHash !== contentHash) throw new Error('artifact ID/hash conflict');
      return this.#reference(input, path, contentHash);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const partial = join(directory, `.${safeSegment(input.artifactId)}.${randomUUID()}.partial`);
    const handle = await open(partial, 'wx', 0o600);
    try {
      await handle.writeFile(input.content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(partial, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await readFile(path);
      const existingHash = `sha256:${createHash('sha256').update(existing).digest('hex')}`;
      if (existingHash !== contentHash) throw new Error('artifact ID/hash conflict');
    } finally {
      await rm(partial, { force: true });
    }
    return this.#reference(input, path, contentHash);
  }

  #reference(
    input: { readonly runId: string; readonly artifactId: string; readonly content: Buffer },
    path: string,
    contentHash: string,
  ): ArtifactReference {
    return {
      schemaVersion: '1',
      id: input.artifactId,
      contentHash,
      sizeBytes: input.content.byteLength,
      ownerRunId: input.runId,
      path,
    };
  }

  async read(input: {
    readonly runId: string;
    readonly reference: ArtifactReference;
  }): Promise<Buffer> {
    if (input.reference.ownerRunId !== input.runId) {
      throw new Error('artifact ownership does not match run');
    }
    const expectedDirectory = join(this.root, safeSegment(input.runId));
    const expectedPath = join(
      expectedDirectory,
      `${safeSegment(input.reference.id)}.artifact`,
    );
    if (input.reference.path !== expectedPath) {
      throw new Error('artifact reference path is outside the managed owner location');
    }
    const linkMetadata = await lstat(input.reference.path);
    if (linkMetadata.isSymbolicLink()) throw new Error('artifact reference is a symlink');
    const metadata = await stat(input.reference.path);
    if (!metadata.isFile()) throw new Error('artifact reference is not a regular file');
    const content = await readFile(input.reference.path);
    const hash = `sha256:${createHash('sha256').update(content).digest('hex')}`;
    if (hash !== input.reference.contentHash || content.byteLength !== input.reference.sizeBytes) {
      throw new Error('artifact hash or size mismatch');
    }
    return content;
  }

  async getMetadata(input: {
    readonly runId: string;
    readonly artifactId: string;
  }): Promise<ArtifactReference | undefined> {
    const path = join(
      this.root,
      safeSegment(input.runId),
      `${safeSegment(input.artifactId)}.artifact`,
    );
    try {
      const linkMetadata = await lstat(path);
      if (linkMetadata.isSymbolicLink()) {
        throw new Error('artifact reference is a symlink');
      }
      const metadata = await stat(path);
      if (!metadata.isFile()) {
        throw new Error('artifact reference is not a regular file');
      }
      const content = await readFile(path);
      return {
        schemaVersion: '1',
        id: input.artifactId,
        contentHash: `sha256:${createHash('sha256').update(content).digest('hex')}`,
        sizeBytes: content.byteLength,
        ownerRunId: input.runId,
        path,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
}
