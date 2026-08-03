import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';

import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../..');
const DEV_SCRIPT = resolve(REPO_ROOT, 'apps/desktop/scripts/dev.mjs');

type FakeArgvEvent = {
  readonly argv: readonly string[];
  readonly exitCode: number;
};

type RunHarness = {
  readonly tempDir: string;
  readonly logFile: string;
  readonly child: ChildProcessWithoutNullStreams;
  readonly stdout: string[];
  readonly stderr: string[];
  waitForLine: (predicate: (line: string) => boolean, timeoutMs?: number) => Promise<string>;
  readCallLog: () => Promise<FakeArgvEvent[]>;
  cleanup: () => Promise<void>;
};

const buildFakePnpmScript = (behavior: {
  readonly forgeExitCode?: number;
  readonly forgeSignal?: NodeJS.Signals;
  readonly restoreExitCode?: number;
}): string => {
  const { forgeExitCode = 0, forgeSignal, restoreExitCode = 0 } = behavior;
  return `#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

const logFile = process.env.FAKE_PNPM_LOG_FILE;
const markerFile = logFile + '.forge-started';
const argv = process.argv.slice(2);
const isForgeStart = argv.some((a) => a.includes('electron-forge')) && argv.includes('start');
const isRebuild = argv[0] === 'rebuild';

let exitCode = 0;
let signal;

if (isForgeStart) {
  exitCode = ${forgeExitCode};
  ${forgeSignal ? `signal = ${JSON.stringify(forgeSignal)};` : ''}
} else if (isRebuild) {
  if (existsSync(markerFile)) {
    exitCode = ${restoreExitCode};
  }
}

appendFileSync(logFile, JSON.stringify({ argv, exitCode }) + '\\n');

if (isForgeStart) {
  writeFileSync(markerFile, '1');
}

if (signal) {
  process.kill(process.pid, signal);
} else {
  process.exit(exitCode);
}
`;
};

const startDevScript = async (options: {
  readonly forgeExitCode?: number;
  readonly forgeSignal?: NodeJS.Signals;
  readonly restoreExitCode?: number;
}): Promise<RunHarness> => {
  const tempDir = await mkdtemp(join(tmpdir(), 's5-m4-dev-'));
  const binDir = join(tempDir, 'bin');
  await mkdir(binDir, { recursive: true });
  const logFile = join(tempDir, 'calls.log');
  await writeFile(logFile, '');

  const fakePnpmPath = join(binDir, 'pnpm');
  await writeFile(fakePnpmPath, buildFakePnpmScript(options));
  await chmod(fakePnpmPath, 0o755);

  const child = spawn('node', [DEV_SCRIPT], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
      FAKE_PNPM_LOG_FILE: logFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stdout: string[] = [];
  const stderr: string[] = [];
  const lineWaiters: Array<{
    predicate: (line: string) => boolean;
    resolve: (line: string) => void;
  }> = [];

  const feed = (buf: Buffer, sink: string[]) => {
    const text = buf.toString('utf8');
    sink.push(text);
    for (const line of text.split('\n')) {
      for (let i = lineWaiters.length - 1; i >= 0; i -= 1) {
        if (lineWaiters[i].predicate(line)) {
          lineWaiters[i].resolve(line);
          lineWaiters.splice(i, 1);
        }
      }
    }
  };

  child.stdout.on('data', (buf: Buffer) => feed(buf, stdout));
  child.stderr.on('data', (buf: Buffer) => feed(buf, stderr));

  const waitForLine = (
    predicate: (line: string) => boolean,
    timeoutMs = 5000,
  ): Promise<string> =>
    new Promise((resolvePromise, rejectPromise) => {
      const existing = [...stdout, ...stderr]
        .join('')
        .split('\n')
        .find(predicate);
      if (existing !== undefined) {
        resolvePromise(existing);
        return;
      }
      const timer = setTimeout(() => {
        const idx = lineWaiters.findIndex((w) => w.resolve === resolvePromise);
        if (idx >= 0) lineWaiters.splice(idx, 1);
        rejectPromise(
          new Error(
            `timed out waiting for matching line; stdout=${stdout.join('')} stderr=${stderr.join('')}`,
          ),
        );
      }, timeoutMs);
      lineWaiters.push({
        predicate,
        resolve: (line) => {
          clearTimeout(timer);
          resolvePromise(line);
        },
      });
    });

  const readCallLog = async (): Promise<FakeArgvEvent[]> => {
    const content = await readFile(logFile, 'utf8');
    return content
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as FakeArgvEvent);
  };

  const cleanup = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    await new Promise<void>((r) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        r();
        return;
      }
      child.once('exit', () => r());
    });
    await rm(tempDir, { recursive: true, force: true });
  };

  return { tempDir, logFile, child, stdout, stderr, waitForLine, readCallLog, cleanup };
};

const waitForExit = (
  child: ChildProcessWithoutNullStreams,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> =>
  new Promise((resolvePromise) => {
    child.once('exit', (code, signal) => resolvePromise({ code, signal }));
  });

describe('S5 M4 desktop dev lifecycle', () => {
  test('S5: root package.json exposes dev:desktop as node apps/desktop/scripts/dev.mjs', async () => {
    const pkgRaw = await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.['dev:desktop']).toBe('node apps/desktop/scripts/dev.mjs');
  });

  test('S5: orders native rebuild -> forge start -> node ABI restore, and forge exit code propagates', async () => {
    const harness = await startDevScript({ forgeExitCode: 0 });
    try {
      const { code } = await waitForExit(harness.child);
      expect(code).toBe(0);

      const calls = await harness.readCallLog();
      const rebuildIdx = calls.findIndex(
        (c) => c.argv[0] === 'rebuild' && c.argv.includes('better-sqlite3') && c.argv.includes('node-pty'),
      );
      const forgeIdx = calls.findIndex(
        (c) => c.argv.some((a) => a.includes('electron-forge')) && c.argv.includes('start'),
      );
      const restoreIdx = calls.findIndex(
        (c, i) => i > forgeIdx && c.argv[0] === 'rebuild' && c.argv.includes('better-sqlite3') && c.argv.includes('node-pty'),
      );

      expect(rebuildIdx).toBeGreaterThanOrEqual(0);
      expect(forgeIdx).toBeGreaterThan(rebuildIdx);
      expect(restoreIdx).toBeGreaterThan(forgeIdx);
    } finally {
      await harness.cleanup();
    }
  });

  test('S5: propagates non-zero forge start failure and still restores Node ABI', async () => {
    const harness = await startDevScript({ forgeExitCode: 7 });
    try {
      const { code } = await waitForExit(harness.child);
      expect(code).toBe(7);

      const calls = await harness.readCallLog();
      const forgeIdx = calls.findIndex(
        (c) => c.argv.some((a) => a.includes('electron-forge')) && c.argv.includes('start'),
      );
      const restoreIdx = calls.findIndex(
        (c, i) => i > forgeIdx && c.argv[0] === 'rebuild',
      );
      expect(forgeIdx).toBeGreaterThanOrEqual(0);
      expect(restoreIdx).toBeGreaterThan(forgeIdx);
    } finally {
      await harness.cleanup();
    }
  });

  test('S5: propagates SIGINT signal semantics from forge start and still restores Node ABI', async () => {
    const harness = await startDevScript({ forgeSignal: 'SIGINT' });
    try {
      const { code, signal } = await waitForExit(harness.child);
      expect(signal ?? code !== 0).toBeTruthy();

      const calls = await harness.readCallLog();
      const forgeIdx = calls.findIndex(
        (c) => c.argv.some((a) => a.includes('electron-forge')) && c.argv.includes('start'),
      );
      const restoreIdx = calls.findIndex(
        (c, i) => i > forgeIdx && c.argv[0] === 'rebuild',
      );
      expect(forgeIdx).toBeGreaterThanOrEqual(0);
      expect(restoreIdx).toBeGreaterThan(forgeIdx);
    } finally {
      await harness.cleanup();
    }
  });

  test('S5: reports restore failure explicitly on stderr with non-zero exit', async () => {
    const harness = await startDevScript({ forgeExitCode: 0, restoreExitCode: 3 });
    try {
      const { code } = await waitForExit(harness.child);
      expect(code).not.toBe(0);
      const combinedStderr = harness.stderr.join('');
      expect(combinedStderr.length).toBeGreaterThan(0);
      expect(combinedStderr.toLowerCase()).toMatch(/restore/u);
    } finally {
      await harness.cleanup();
    }
  });
});
