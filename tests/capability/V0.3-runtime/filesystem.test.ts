import { createHash } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { minimalEnvironment, runProcess } from '../_helpers/process.js';

describe('V0.3 artifact filesystem primitives', () => {
  test('publishes an fsynced temporary file by atomic rename and preserves SHA-256', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'v0-artifact-'));
    const temporary = join(directory, '.artifact.partial');
    const target = join(directory, 'artifact.bin');
    const content = Buffer.from('原子 artifact\n'.repeat(65_536));
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await expect(readFile(target)).rejects.toThrow();
    await rename(temporary, target);
    const persisted = await readFile(target);
    expect(persisted).toEqual(content);
    expect(createHash('sha256').update(persisted).digest('hex')).toBe(
      createHash('sha256').update(content).digest('hex'),
    );
  });

  test('surfaces ENOSPC on a bounded writable macOS filesystem', async () => {
    expect(process.platform).toBe('darwin');
    const directory = await mkdtemp(join(tmpdir(), 'v0-enospc-'));
    const image = join(directory, 'bounded.dmg');
    const mount = join(directory, 'mount');
    await mkdir(mount);
    const created = await runProcess(
      'hdiutil',
      ['create', '-size', '4m', '-fs', 'HFS+', '-volname', 'V0CAP', image],
      { env: minimalEnvironment() },
    );
    expect(created.exitCode, created.stderr.toString('utf8')).toBe(0);
    const attached = await runProcess(
      'hdiutil',
      ['attach', '-nobrowse', '-mountpoint', mount, image],
      { env: minimalEnvironment() },
    );
    expect(attached.exitCode, attached.stderr.toString('utf8')).toBe(0);

    try {
      await expect(
        writeFile(join(mount, 'oversized.bin'), Buffer.alloc(8 * 1024 * 1024, 0x61)),
      ).rejects.toMatchObject({ code: 'ENOSPC' });
    } finally {
      const detached = await runProcess('hdiutil', ['detach', mount], {
        env: minimalEnvironment(),
      });
      expect(detached.exitCode, detached.stderr.toString('utf8')).toBe(0);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
