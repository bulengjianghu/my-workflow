import { execFile } from 'node:child_process';
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';

const execute = promisify(execFile);

interface RuntimeSmokeInput {
  readonly outputPath: string;
  readonly databasePath: string;
  readonly repository: string;
  readonly baseline: string;
  readonly worktreesRoot: string;
}

async function git(
  repository: string,
  args: readonly string[],
): Promise<{ readonly stdout: string }> {
  return execute('git', ['-C', repository, ...args], {
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
}

async function writeEvidence(path: string, evidence: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${process.pid}.partial`;
  const handle = await open(partial, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
}

export async function runPackagedRuntimeSmoke(
  input: RuntimeSmokeInput,
): Promise<void> {
  const database = new Database(input.databasePath);
  let integrityCheck: string;
  try {
    database.pragma('journal_mode = WAL');
    const checked = database.pragma('integrity_check', { simple: true });
    if (typeof checked !== 'string') {
      throw new Error('SQLite integrity check returned an invalid result');
    }
    integrityCheck = checked;
  } finally {
    database.close();
  }

  const version = await execute('git', ['--version'], {
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  await mkdir(input.worktreesRoot, { recursive: true, mode: 0o700 });
  const worktreePath = join(input.worktreesRoot, 'package-runtime-smoke');
  let created = false;
  let cleaned = false;
  try {
    await git(input.repository, [
      'worktree',
      'add',
      '--detach',
      worktreePath,
      input.baseline,
    ]);
    created = true;
  } finally {
    if (created) {
      await git(input.repository, [
        'worktree',
        'remove',
        '--force',
        worktreePath,
      ]);
    }
    await rm(worktreePath, { recursive: true, force: true });
    cleaned = (await readdir(input.worktreesRoot)).length === 0;
  }
  await writeEvidence(input.outputPath, {
    schemaVersion: '1',
    sqlite: {
      opened: true,
      integrityCheck,
      databasePath: input.databasePath,
    },
    git: {
      executed: true,
      executable: 'git',
      exitCode: 0,
      version: version.stdout.trim(),
    },
    worktree: {
      created,
      cleaned,
      baseline: input.baseline,
    },
  });
}
