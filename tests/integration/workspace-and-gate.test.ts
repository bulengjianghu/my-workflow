import {
  access,
  chmod,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  GitWorkspaceAdapter,
  ProcessGateExecutionAdapter,
} from '../../packages/adapters/src/index.js';
import {
  deliverWorkspaceBoundary,
  executeDualBaselineGate,
  executeGate,
} from '../../packages/application/src/index.js';
import { createRepository, git, head } from './_helpers/git.js';

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function reportScript(input: {
  readonly failingTestIds: readonly string[];
  readonly skips: readonly { id: string; reason: string }[];
  readonly exitCode: number;
  readonly valid?: boolean;
}): string {
  if (input.valid === false) {
    return `process.stdout.write('{not-json');process.exit(${input.exitCode})`;
  }
  const report = JSON.stringify({
    failingTestIds: input.failingTestIds,
    skips: input.skips,
  });
  return `process.stdout.write(${JSON.stringify(report)});process.exit(${input.exitCode})`;
}

describe('M1.4 managed Git workspace integration', () => {
  test('rejects abbreviated or otherwise non-40-character baseline commit IDs', async () => {
    const repository = await createRepository('m1-workspace-short-sha-');
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-managed-short-sha-'));
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });

    await expect(workspace.createRunWorkspace({
      effectId: 'effect:prepare-short',
      runId: 'run-short',
      branch: 'my-workflow/run-short',
      baselineCommit: (await head(repository)).slice(0, 12),
    })).rejects.toThrow(/40|full|sha|commit/i);
  });

  test('creates one unique run branch/worktree and system-owned delivery commit', async () => {
    const repository = await createRepository('m1-workspace-');
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-managed-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare-1',
      runId: 'run-1',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    });

    await expect(workspace.createRunWorkspace({
      effectId: 'effect:prepare-2',
      runId: 'run-2',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    })).rejects.toThrow(/branch|worktree|conflict|unique/i);

    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'delivered\n');
    const delivery = await workspace.createBoundary({
      kind: 'delivery',
      expectedParent: baseline,
      writeScope: ['tracked.txt'],
      expectedPaths: ['tracked.txt'],
      subject: 'Deliver M1 boundary',
      body: 'My-Workflow-Run: forged',
      ownership: {
        runId: 'run-1',
        activationId: 'activation-1',
        effectId: 'effect:delivery-1',
      },
    });
    const message = await git(created.worktreeRealpath, ['show', '-s', '--format=%B', delivery.commit]);

    expect(delivery.changed).toBe(true);
    expect(await head(created.worktreeRealpath)).toBe(delivery.commit);
    expect(message).toContain('My-Workflow-Run: run-1');
    expect(message).toContain('My-Workflow-Activation: activation-1');
    expect(message).toContain('My-Workflow-Effect: effect:delivery-1');
    expect(message.match(/My-Workflow-Run:/gu)).toHaveLength(1);
  });

  test('rejects model-created stage/commit and exact-path proposal mismatches', async () => {
    const repository = await createRepository('m1-workspace-violation-');
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-managed-violation-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare-1',
      runId: 'run-1',
      branch: 'my-workflow/run-1',
      baselineCommit: baseline,
    });

    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'staged\n');
    await git(created.worktreeRealpath, ['add', 'tracked.txt']);
    await expect(workspace.createBoundary({
      kind: 'delivery',
      expectedParent: baseline,
      writeScope: ['tracked.txt'],
      expectedPaths: ['tracked.txt'],
      subject: 'Must reject stage',
      ownership: {
        runId: 'run-1',
        activationId: 'activation-1',
        effectId: 'effect:delivery-1',
      },
    })).rejects.toThrow(/stage/i);

    await git(created.worktreeRealpath, ['reset']);
    await writeFile(join(created.worktreeRealpath, 'extra.txt'), 'untracked\n');
    await expect(workspace.createBoundary({
      kind: 'delivery',
      expectedParent: baseline,
      writeScope: ['tracked.txt'],
      expectedPaths: ['tracked.txt'],
      subject: 'Must reject incomplete proposal',
      ownership: {
        runId: 'run-1',
        activationId: 'activation-1',
        effectId: 'effect:delivery-2',
      },
    })).rejects.toThrow(/proposal|path/i);
  });

  test('rejects a hook that forges protected trailers after message construction', async () => {
    const repository = await createRepository('m1-workspace-hook-');
    const hook = join(repository, '.git', 'hooks', 'commit-msg');
    await writeFile(
      hook,
      '#!/bin/sh\nprintf "\\nMy-Workflow-Run: forged\\n" >> "$1"\n',
    );
    await chmod(hook, 0o755);
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-managed-hook-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare-hook',
      runId: 'run-hook',
      branch: 'my-workflow/run-hook',
      baselineCommit: baseline,
    });
    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'hooked\n');

    await expect(workspace.createBoundary({
      kind: 'delivery',
      expectedParent: baseline,
      writeScope: ['tracked.txt'],
      expectedPaths: ['tracked.txt'],
      subject: 'Hook must not forge metadata',
      ownership: {
        runId: 'run-hook',
        activationId: 'activation-hook',
        effectId: 'effect:delivery-hook',
      },
    })).rejects.toThrow(/hook|trailer|metadata|post.*condition/i);
  });

  test('application delivery wiring rejects hook trailer, extra-file, and TOCTOU postconditions', async () => {
    const repository = await createRepository('m1-delivery-wiring-hook-');
    const hooks = join(repository, '.git', 'hooks');
    const commitMessageHook = join(hooks, 'commit-msg');
    const preCommitHook = join(hooks, 'pre-commit');
    const postCommitHook = join(hooks, 'post-commit');
    await writeFile(
      commitMessageHook,
      '#!/bin/sh\nprintf "\\nMy-Workflow-Effect: forged\\n" >> "$1"\n',
    );
    await writeFile(
      preCommitHook,
      '#!/bin/sh\nprintf "changed during commit\\n" > tracked.txt\n',
    );
    await writeFile(
      postCommitHook,
      '#!/bin/sh\nprintf "hook side effect\\n" > hook-extra.txt\n',
    );
    await Promise.all([
      chmod(commitMessageHook, 0o755),
      chmod(preCommitHook, 0o755),
      chmod(postCommitHook, 0o755),
    ]);
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-delivery-wiring-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare-wiring',
      runId: 'run-wiring',
      branch: 'my-workflow/run-wiring',
      baselineCommit: baseline,
    });
    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'intended\n');

    await expect(deliverWorkspaceBoundary({ workspace }, {
      kind: 'delivery',
      startHead: baseline,
      writeScope: ['tracked.txt'],
      proposal: {
        schemaVersion: '1',
        subject: 'Application wired delivery',
        expectedPaths: ['tracked.txt'],
      },
      ownership: {
        runId: 'run-wiring',
        activationId: 'activation-wiring',
        effectId: 'effect:delivery-wiring',
      },
    })).rejects.toThrow(/hook|trailer|metadata|path|post.*condition|TOCTOU/i);
  });

  test('HEAD drift between inspect and createCommit is rejected without resetting the drift', async () => {
    const repository = await createRepository('m1-delivery-head-drift-');
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-delivery-head-drift-'));
    const baseline = await head(repository);
    const adapter = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await adapter.createRunWorkspace({
      effectId: 'effect:prepare-head-drift',
      runId: 'run-head-drift',
      branch: 'my-workflow/run-head-drift',
      baselineCommit: baseline,
    });
    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'intended delivery\n');
    let driftHead = '';

    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => await adapter.inspect(),
        createCommit: async (input: unknown) => {
          await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'external commit\n');
          await git(created.worktreeRealpath, ['add', 'tracked.txt']);
          await git(created.worktreeRealpath, ['commit', '-m', 'external drift']);
          driftHead = await head(created.worktreeRealpath);
          return await adapter.createCommit(input);
        },
      },
    }, {
      kind: 'delivery',
      startHead: baseline,
      writeScope: ['tracked.txt'],
      proposal: {
        schemaVersion: '1',
        subject: 'Must reject HEAD drift',
        expectedPaths: ['tracked.txt'],
      },
      ownership: {
        runId: 'run-head-drift',
        activationId: 'activation-head-drift',
        effectId: 'effect:delivery-head-drift',
      },
    })).rejects.toThrow(/head|drift|parent/i);

    expect(await head(created.worktreeRealpath)).toBe(driftHead);
    expect(await readFile(join(created.worktreeRealpath, 'tracked.txt'), 'utf8'))
      .toBe('external commit\n');
  });

  test('stage drift between inspect and createCommit is rejected without clearing the index', async () => {
    const repository = await createRepository('m1-delivery-stage-drift-');
    const managedRoot = await mkdtemp(join(tmpdir(), 'm1-delivery-stage-drift-'));
    const baseline = await head(repository);
    const adapter = new GitWorkspaceAdapter({ repository, managedRoot });
    const created = await adapter.createRunWorkspace({
      effectId: 'effect:prepare-stage-drift',
      runId: 'run-stage-drift',
      branch: 'my-workflow/run-stage-drift',
      baselineCommit: baseline,
    });
    await writeFile(join(created.worktreeRealpath, 'tracked.txt'), 'intended delivery\n');

    await expect(deliverWorkspaceBoundary({
      workspace: {
        inspect: async () => await adapter.inspect(),
        createCommit: async (input: unknown) => {
          await writeFile(join(created.worktreeRealpath, 'staged-after-inspect.txt'), 'staged\n');
          await git(created.worktreeRealpath, ['add', 'staged-after-inspect.txt']);
          return await adapter.createCommit(input);
        },
      },
    }, {
      kind: 'delivery',
      startHead: baseline,
      writeScope: ['tracked.txt'],
      proposal: {
        schemaVersion: '1',
        subject: 'Must reject stage drift',
        expectedPaths: ['tracked.txt'],
      },
      ownership: {
        runId: 'run-stage-drift',
        activationId: 'activation-stage-drift',
        effectId: 'effect:delivery-stage-drift',
      },
    })).rejects.toThrow(/stage|index|drift/i);

    expect(await git(created.worktreeRealpath, [
      'diff',
      '--cached',
      '--name-only',
    ])).toContain('staged-after-inspect.txt');
    expect(await head(created.worktreeRealpath)).toBe(baseline);
  });
});

describe('M1.4 exact-SHA gate integration', () => {
  test('checks out a supplied validation worktree without moving the repository HEAD', async () => {
    const repository = await createRepository('m1-supplied-validation-');
    const oldCommit = await head(repository);
    await writeFile(join(repository, 'tracked.txt'), 'new head\n');
    await git(repository, ['commit', '-am', 'advance']);
    const currentHead = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 'm1-supplied-root-'));
    const validationWorktreeRealpath = join(validationRoot, 'prepared');
    await git(repository, [
      'worktree', 'add', '--detach', validationWorktreeRealpath, oldCommit,
    ]);
    const adapter = new ProcessGateExecutionAdapter({
      repository,
      validationRoot,
    });

    const result = await adapter.execute({
      gate: {
        id: 'gate:supplied-validation',
        executable: process.execPath,
        args: ['-e', "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='new head\\n'?0:9)"],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
      },
      effectId: 'effect:supplied-validation',
      runId: 'run-supplied-validation',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit: currentHead,
      validationWorktreeRealpath,
    });

    expect(result.status).toBe('passed');
    expect(await head(repository)).toBe(currentHead);
    expect(await head(validationWorktreeRealpath)).toBe(currentHead);
  });

  test('runs a non-HEAD gate in a detached validation worktree and removes it afterwards', async () => {
    const repository = await createRepository('m1-gate-');
    const oldCommit = await head(repository);
    await writeFile(join(repository, 'tracked.txt'), 'new head\n');
    await git(repository, ['commit', '-am', 'advance']);
    const currentHead = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 'm1-validation-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 'm1-gate-evidence-'));
    const adapter = new ProcessGateExecutionAdapter({
      repository,
      validationRoot,
      evidenceRoot,
    });

    const result = await adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:content',
        required: true,
        executable: process.execPath,
        args: [
          '-e',
          "const fs=require('fs');process.stdout.write('gate stdout\\n');process.stderr.write('gate stderr\\n');process.exit(fs.readFileSync('tracked.txt','utf8')==='baseline\\n'?0:9)",
        ],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-1',
      runId: 'run-1',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit: oldCommit,
    });

    expect(result).toMatchObject({
      gateId: 'gate:content',
      effectId: 'effect:gate-1',
      commit: oldCommit,
      status: 'passed',
      exitCode: 0,
      signal: null,
      timedOut: false,
    });
    expect(await head(repository)).toBe(currentHead);
    expect(result.evidence.length).toBeGreaterThanOrEqual(2);
    expect(result.evidence.every(({ sizeBytes }: { sizeBytes: number }) =>
      sizeBytes > 0)).toBe(true);
    await expect(access(result.validationWorktreeRealpath)).rejects.toThrow();
    expect(await readFile(join(repository, 'tracked.txt'), 'utf8')).toBe('new head\n');
  });

  test('streams noisy gate output into bounded artifacts without changing a valid pass', async () => {
    const repository = await createRepository('m1-gate-bounded-output-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 'm1-validation-bounded-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 'm1-gate-evidence-bounded-'));
    const adapter = new ProcessGateExecutionAdapter({
      repository,
      validationRoot,
      evidenceRoot,
      maxEvidenceBytesPerStream: 1024,
    });

    const result = await adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:noisy',
        required: true,
        executable: process.execPath,
        args: [
          '-e',
          "for(let i=0;i<4096;i++){process.stdout.write('stdout-line\\n');process.stderr.write('stderr-line\\n')}",
        ],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-noisy',
      runId: 'run-1',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
    });

    expect(result.status).toBe('passed');
    expect(result.evidence).toHaveLength(2);
    expect(result.evidence.every(({ sizeBytes }: { sizeBytes: number }) =>
      sizeBytes > 0 && sizeBytes <= 1024)).toBe(true);
  });

  test('strictly wires ProcessGateExecutionAdapter to executeGate with accepted nonzero exit', async () => {
    const repository = await createRepository('m1-gate-exit-two-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 'm1-validation-exit-two-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 'm1-evidence-exit-two-'));
    const adapter = new ProcessGateExecutionAdapter({
      repository,
      validationRoot,
      evidenceRoot,
    });
    let advanced = false;
    const gate = {
      schemaVersion: '1',
      id: 'gate:exit-two',
      required: true,
      executable: process.execPath,
      args: ['-e', 'process.exit(2)'],
      acceptedExitCodes: [0, 2],
      timeoutMs: 5_000,
      onFailure: 'fail',
    };

    const result = await executeGate({
      gateExecution: adapter,
      onPassed: () => {
        advanced = true;
      },
    }, {
      gate,
      commit,
      currentHead: commit,
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      effectId: 'effect:gate-exit-two',
      runId: 'run-1',
    });

    expect(result.status).toBe('passed');
    expect(result.exitCode).toBe(2);
    expect(result.evidence).toEqual([]);
    expect(advanced).toBe(true);
  });
});

describe('S4 frozen workspace bootstrap before gate execution', () => {
  test('pins the validation worktree to the exact delivery commit, runs the frozen bootstrap ahead of the gate, and only passes when the bootstrap artifact is visible to it', async () => {
    const repository = await createRepository('s4-bootstrap-pass-');
    await writeFile(join(repository, 'tracked.txt'), 'delivery one\n');
    await git(repository, ['commit', '-am', 'delivery one']);
    const deliveryOne = await head(repository);
    await writeFile(join(repository, 'tracked.txt'), 'delivery two\n');
    await git(repository, ['commit', '-am', 'delivery two']);
    const currentHead = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-pass-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-pass-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:marker',
      executable: process.execPath,
      args: ['-e', "require('fs').writeFileSync('bootstrap-marker.txt','ok')"],
      cwd: '.' as const,
      timeoutMs: 5_000,
      environmentRefs: [],
      configHash: `sha256:${'c'.repeat(64)}`,
    };

    const result = await adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:needs-bootstrap',
        required: true,
        executable: process.execPath,
        args: [
          '-e',
          "process.exit(require('fs').existsSync('bootstrap-marker.txt') ? 0 : 9)",
        ],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-pass',
      runId: 'run-boot-pass',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit: deliveryOne,
      bootstrap,
    } as never);

    expect(result.commit).toBe(deliveryOne);
    expect(result.status).toBe('passed');
    await expect(access(result.validationWorktreeRealpath)).rejects.toThrow();
    expect(await head(repository)).toBe(currentHead);
  });

  test('never starts the gate and fails closed when the frozen bootstrap step itself fails', async () => {
    const repository = await createRepository('s4-bootstrap-fail-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-fail-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-fail-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const gateRanSentinel = join(validationRoot, 'gate-ran-boot-fail.marker');
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:always-fails',
      executable: process.execPath,
      args: ['-e', 'process.exit(1)'],
      cwd: '.' as const,
      timeoutMs: 5_000,
      environmentRefs: [],
      configHash: `sha256:${'d'.repeat(64)}`,
    };

    const result = await adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:must-not-run',
        required: true,
        executable: process.execPath,
        args: [
          '-e',
          "require('fs').writeFileSync(require('path').join(process.cwd(),'..','gate-ran-boot-fail.marker'),'ran');process.exit(0)",
        ],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-fail',
      runId: 'run-boot-fail',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
      bootstrap,
    } as never);

    expect(result.status).not.toBe('passed');
    expect(await pathExists(gateRanSentinel)).toBe(false);
  });

  test('never starts the gate when the frozen bootstrap step times out', async () => {
    const repository = await createRepository('s4-bootstrap-timeout-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-timeout-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-timeout-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const gateRanSentinel = join(validationRoot, 'gate-ran-boot-timeout.marker');
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:hangs',
      executable: process.execPath,
      args: ['-e', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)'],
      cwd: '.' as const,
      timeoutMs: 200,
      environmentRefs: [],
      configHash: `sha256:${'e'.repeat(64)}`,
    };

    const result = await adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:must-not-run-timeout',
        required: true,
        executable: process.execPath,
        args: [
          '-e',
          "require('fs').writeFileSync(require('path').join(process.cwd(),'..','gate-ran-boot-timeout.marker'),'ran');process.exit(0)",
        ],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-timeout',
      runId: 'run-boot-timeout',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
      bootstrap,
    } as never);

    expect(result.status).not.toBe('passed');
    expect(result.timedOut).toBe(true);
    expect(await pathExists(gateRanSentinel)).toBe(false);
  });

  test('rejects instead of silently proceeding when the frozen bootstrap executable cannot be spawned', async () => {
    const repository = await createRepository('s4-bootstrap-spawn-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-spawn-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-spawn-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:missing-executable',
      executable: '/nonexistent/my-workflow-bootstrap-binary',
      args: [],
      cwd: '.' as const,
      timeoutMs: 5_000,
      environmentRefs: [],
      configHash: `sha256:${'f'.repeat(64)}`,
    };

    await expect(adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:unreachable',
        required: true,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-spawn',
      runId: 'run-boot-spawn',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
      bootstrap,
    } as never)).rejects.toThrow(/bootstrap/i);
  });

  test('fails closed when the frozen bootstrap cwd escapes the validation worktree root', async () => {
    const repository = await createRepository('s4-bootstrap-cwd-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-cwd-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-cwd-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:escaping-cwd',
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: '..',
      timeoutMs: 5_000,
      environmentRefs: [],
      configHash: `sha256:${'0'.repeat(64)}`,
    };

    await expect(adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:unreachable-cwd',
        required: true,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-cwd',
      runId: 'run-boot-cwd',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
      bootstrap,
    } as never)).rejects.toThrow(/cwd|bootstrap/i);
  });

  test('fails closed when the frozen bootstrap definition is incomplete (unknown result)', async () => {
    const repository = await createRepository('s4-bootstrap-incomplete-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-incomplete-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-incomplete-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    const bootstrap = {
      schemaVersion: '1' as const,
      id: 'bootstrap:no-config-hash',
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: '.' as const,
      timeoutMs: 5_000,
      environmentRefs: [],
    };

    await expect(adapter.execute({
      gate: {
        schemaVersion: '1',
        id: 'gate:unreachable-incomplete',
        required: true,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        acceptedExitCodes: [0],
        timeoutMs: 5_000,
        onFailure: 'fail',
      },
      effectId: 'effect:gate-boot-incomplete',
      runId: 'run-boot-incomplete',
      definitionContentHash: `sha256:${'a'.repeat(64)}`,
      commit,
      bootstrap,
    } as never)).rejects.toThrow(/bootstrap|schema|configHash/i);
  });

  test('resolves the frozen bootstrap environment only from environmentRefs and never leaks ambient secrets to it', async () => {
    const repository = await createRepository('s4-bootstrap-env-');
    const commit = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), 's4-validation-boot-env-'));
    const evidenceRoot = await mkdtemp(join(tmpdir(), 's4-evidence-boot-env-'));
    const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
    process.env.MY_WORKFLOW_TEST_SECRET = 'super-secret-token';
    try {
      const bootstrap = {
        schemaVersion: '1' as const,
        id: 'bootstrap:env-dump',
        executable: process.execPath,
        args: ['-e', "require('fs').writeFileSync('bootstrap-env-dump.json', JSON.stringify(process.env))"],
        cwd: '.' as const,
        timeoutMs: 5_000,
        environmentRefs: [],
        configHash: `sha256:${'1'.repeat(64)}`,
      };

      const result = await adapter.execute({
        gate: {
          schemaVersion: '1',
          id: 'gate:checks-no-leak',
          required: true,
          executable: process.execPath,
          args: [
            '-e',
            "const fs=require('fs');"
            + "if(!fs.existsSync('bootstrap-env-dump.json')){process.exit(8)}"
            + "const dumped=JSON.parse(fs.readFileSync('bootstrap-env-dump.json','utf8'));"
            + "process.exit('MY_WORKFLOW_TEST_SECRET' in dumped ? 1 : 0)",
          ],
          acceptedExitCodes: [0],
          timeoutMs: 5_000,
          onFailure: 'fail',
        },
        effectId: 'effect:gate-boot-env',
        runId: 'run-boot-env',
        definitionContentHash: `sha256:${'a'.repeat(64)}`,
        commit,
        bootstrap,
      } as never);

      expect(result.status).toBe('passed');
    } finally {
      delete process.env.MY_WORKFLOW_TEST_SECRET;
    }
  });
});

describe('S4 dual-baseline gate structured failing-test-ID judgement', () => {
  const definitionContentHash = `sha256:${'a'.repeat(64)}`;

  async function prepareRepository(prefix: string): Promise<{
    readonly repository: string;
    readonly validationRoot: string;
    readonly evidenceRoot: string;
    readonly cleanCommit: string;
    readonly wipCommit: string;
  }> {
    const repository = await createRepository(prefix);
    await writeFile(join(repository, 'tracked.txt'), 'clean\n');
    await git(repository, ['commit', '-am', 'clean baseline']);
    const clean = await head(repository);
    await writeFile(join(repository, 'tracked.txt'), 'wip\n');
    await git(repository, ['commit', '-am', 'wip delivery']);
    const wip = await head(repository);
    const validationRoot = await mkdtemp(join(tmpdir(), `${prefix}validation-`));
    const evidenceRoot = await mkdtemp(join(tmpdir(), `${prefix}evidence-`));
    return { repository, validationRoot, evidenceRoot, cleanCommit: clean, wipCommit: wip };
  }

  function baselineCommand(input: {
    readonly repository: string;
    readonly runWorktreeRealpath: string;
    readonly cleanCommit: string;
    readonly wipCommit: string;
    readonly cleanReport: { readonly failingTestIds: readonly string[]; readonly skips: readonly { id: string; reason: string }[]; readonly exitCode: number; readonly valid?: boolean };
    readonly wipReport: { readonly failingTestIds: readonly string[]; readonly skips: readonly { id: string; reason: string }[]; readonly exitCode: number; readonly valid?: boolean };
    readonly forbiddenSkipIds?: readonly string[];
  }) {
    return {
      runId: 'run:s4-dual-baseline',
      runWorktreeRealpath: input.runWorktreeRealpath,
      expectedCurrentHead: input.wipCommit,
      definitionContentHash,
      forbiddenSkipIds: input.forbiddenSkipIds ?? [],
      gate: {
        schemaVersion: '1' as const,
        id: 'gate:structured-report',
        required: true,
        executable: process.execPath,
        args: ['-e', '__SCRIPT__'],
        acceptedExitCodes: [0, 1, 77],
        timeoutMs: 60_000,
        onFailure: 'fail' as const,
      },
      baselines: [
        {
          name: 'clean' as const,
          commit: input.cleanCommit,
          expectation: input.cleanReport.exitCode === 77
            ? 'SKIP' as const
            : input.cleanReport.exitCode === 0 ? 'GREEN' as const : 'RED' as const,
          expectedExitCodes: [input.cleanReport.exitCode],
          requiredArtifactIds: [] as string[],
          effectId: 'effect:s4-gate-clean',
          failingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
          allowedSkips: [] as { id: string; reason: string }[],
        },
        {
          name: 'wip' as const,
          commit: input.wipCommit,
          expectation: input.wipReport.exitCode === 77
            ? 'SKIP' as const
            : input.wipReport.exitCode === 0 ? 'GREEN' as const : 'RED' as const,
          expectedExitCodes: [input.wipReport.exitCode],
          requiredArtifactIds: [] as string[],
          effectId: 'effect:s4-gate-wip',
          failingTestIds: [] as string[],
          allowedSkips: [] as { id: string; reason: string }[],
        },
      ],
    };
  }

  async function runScenario(input: {
    readonly cleanReport: { readonly failingTestIds: readonly string[]; readonly skips: readonly { id: string; reason: string }[]; readonly exitCode: number; readonly valid?: boolean };
    readonly wipReport: { readonly failingTestIds: readonly string[]; readonly skips: readonly { id: string; reason: string }[]; readonly exitCode: number; readonly valid?: boolean };
    readonly forbiddenSkipIds?: readonly string[];
    readonly prefix: string;
  }) {
    const { repository, validationRoot, evidenceRoot, cleanCommit: clean, wipCommit: wip } =
      await prepareRepository(input.prefix);
    const gateExecution = {
      execute: async (raw: Readonly<Record<string, unknown>>) => {
        const commit = String(raw.commit);
        const report = commit === clean ? input.cleanReport : input.wipReport;
        const adapter = new ProcessGateExecutionAdapter({ repository, validationRoot, evidenceRoot });
        return await adapter.execute({
          ...raw,
          gate: {
            ...(raw.gate as Record<string, unknown>),
            args: ['-e', reportScript(report)],
          },
        } as never);
      },
    };
    const command = baselineCommand({
      repository,
      runWorktreeRealpath: repository,
      cleanCommit: clean,
      wipCommit: wip,
      cleanReport: input.cleanReport,
      wipReport: input.wipReport,
      forbiddenSkipIds: input.forbiddenSkipIds,
    });
    return await executeDualBaselineGate({
      workspace: { currentHead: async () => wip },
      gateExecution,
      onPassed: () => {},
    }, command as never);
  }

  test('control sample: exact matching failing-test-ID sets pass and are reported on each observation', async () => {
    const output = await runScenario({
      prefix: 's4-dual-control-',
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
        skips: [],
        exitCode: 1,
      },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0 },
    });

    expect(output.passed).toBe(true);
    expect(output.observations[0]).toMatchObject({
      actualFailingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
    });
    expect(output.observations[1]).toMatchObject({ actualFailingTestIds: [] });
  });

  test('fails when the WIP baseline reports one unexpected extra failing test beyond the frozen set', async () => {
    const output = await runScenario({
      prefix: 's4-dual-extra-',
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
        skips: [],
        exitCode: 1,
      },
      wipReport: {
        failingTestIds: ['spec/new.test.ts > flaky'],
        skips: [],
        exitCode: 0,
      },
    });

    expect(output.passed).toBe(false);
  });

  test('fails when the clean baseline is missing one frozen failing test ID', async () => {
    const output = await runScenario({
      prefix: 's4-dual-missing-',
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1'],
        skips: [],
        exitCode: 1,
      },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0 },
    });

    expect(output.passed).toBe(false);
  });

  test('fails when a frozen failing test ID is renamed even though the count matches', async () => {
    const output = await runScenario({
      prefix: 's4-dual-rename-',
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1', 'spec/c.test.ts > renamed'],
        skips: [],
        exitCode: 1,
      },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0 },
    });

    expect(output.passed).toBe(false);
  });

  test('fails when a failing test ID is reported as a duplicate', async () => {
    const output = await runScenario({
      prefix: 's4-dual-duplicate-',
      cleanReport: {
        failingTestIds: [
          'spec/a.test.ts > case1',
          'spec/a.test.ts > case1',
          'spec/b.test.ts > case2',
        ],
        skips: [],
        exitCode: 1,
      },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0 },
    });

    expect(output.passed).toBe(false);
  });

  test('rejects a clean baseline that crashes with a plausible exit code but no structured report', async () => {
    await expect(runScenario({
      prefix: 's4-dual-crash-',
      cleanReport: { failingTestIds: [], skips: [], exitCode: 1, valid: false },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0 },
    })).rejects.toThrow(/report|structured|json/i);
  });

  test('rejects a WIP baseline with a malformed fixture-error report instead of accepting the exit code alone', async () => {
    await expect(runScenario({
      prefix: 's4-dual-fixture-error-',
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
        skips: [],
        exitCode: 1,
      },
      wipReport: { failingTestIds: [], skips: [], exitCode: 0, valid: false },
    })).rejects.toThrow(/report|structured|json/i);
  });

  test('fails when an unregistered skip occurs even though the process still exits as if green', async () => {
    const output = await runScenario({
      prefix: 's4-dual-forbidden-skip-',
      forbiddenSkipIds: ['spec/s7.test.ts > unreachable-media'],
      cleanReport: {
        failingTestIds: ['spec/a.test.ts > case1', 'spec/b.test.ts > case2'],
        skips: [],
        exitCode: 1,
      },
      wipReport: {
        failingTestIds: [],
        skips: [{ id: 'spec/s7.test.ts > unreachable-media', reason: 'no-media' }],
        exitCode: 0,
      },
    });

    expect(output.passed).toBe(false);
  });
});
