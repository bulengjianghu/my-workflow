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
  executeGate,
} from '../../packages/application/src/index.js';
import { createRepository, git, head } from './_helpers/git.js';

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
