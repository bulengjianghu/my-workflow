import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';
import { canonicalHash } from '@my-workflow/core';
import * as contracts from '@my-workflow/contracts';

import * as application from '../src/index.js';

/**
 * Frozen API design under test (not yet implemented -- this suite is RED
 * until `executeWorkspaceBootstrap` and the WorkspaceBootstrap* schemas
 * ship):
 *
 * dependencies.bootstrapExecution.execute(spec) is invoked with a spec whose
 * structural fields are: { cwd, executable, args, env, shell }. `cwd` must
 * equal the command's `worktreeRealpath`, `executable`/`args` must be the
 * definition's values verbatim, `env` must contain only `PATH` plus the
 * environment variables the definition explicitly declares via
 * `environmentRefs`, and `shell` must be `false`.
 *
 * command: {
 *   schemaVersion: '1',
 *   effectId,
 *   definition: WorkspaceBootstrapDefinition,
 *   definitionHash,      // must equal definition.configHash
 *   target: 'run_worktree' | 'validation_worktree',
 *   worktreeRealpath,
 *   worktreeRealpathHash, // must equal sha256(worktreeRealpath)
 *   commit,              // 40-hex commit
 *   environment,          // already-resolved values for declared refs only
 * }
 *
 * WorkspaceBootstrapDefinition: {
 *   schemaVersion: '1', id, configHash (= canonicalHash over the body),
 *   executable, args, cwd (must be '.'), timeoutMs, environmentRefs,
 * }
 *
 * executeWorkspaceBootstrap(dependencies, command) resolves to a
 * WorkspaceBootstrapResult that must parse against
 * contracts.workspaceBootstrapResultSchema, and dependencies.onPassed(result)
 * is invoked exactly once, only when status === 'passed'.
 */

function digest(character: string): string {
  return `sha256:${character.repeat(64)}`;
}

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

const commit = 'a'.repeat(40);
const worktreeRealpath = '/managed/run-1';
const worktreeRealpathHash = sha256(worktreeRealpath);

function baseDefinition() {
  const withoutHash = {
    schemaVersion: '1' as const,
    id: 'bootstrap:install',
    executable: 'yarn',
    args: ['install', '--frozen-lockfile'],
    cwd: '.',
    timeoutMs: 600_000,
    environmentRefs: ['HTTP_PROXY', 'HTTPS_PROXY'],
  };
  return {
    ...withoutHash,
    configHash: canonicalHash(withoutHash, '1'),
  };
}

function baseCommand() {
  const definition = baseDefinition();
  return {
    schemaVersion: '1' as const,
    effectId: 'effect:bootstrap-1',
    definition,
    definitionHash: definition.configHash,
    target: 'run_worktree' as const,
    worktreeRealpath,
    worktreeRealpathHash,
    commit,
    environment: {
      HTTP_PROXY: 'http://proxy.internal:8080',
      HTTPS_PROXY: 'http://proxy.internal:8443',
    },
  };
}

function passedProcessResult() {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    evidence: [
      {
        schemaVersion: '1' as const,
        id: 'artifact:bootstrap-log',
        contentHash: digest('c'),
        sizeBytes: 12,
      },
    ],
  };
}

function fixture(execute: (spec: unknown) => Promise<unknown>) {
  const specs: unknown[] = [];
  const passedCalls: unknown[] = [];
  const dependencies = {
    bootstrapExecution: {
      async execute(spec: unknown) {
        specs.push(structuredClone(spec));
        return await execute(spec);
      },
    },
    onPassed: (result: unknown) => {
      passedCalls.push(result);
    },
  };
  return { dependencies, specs, passedCalls };
}

describe('S4 RED: executeWorkspaceBootstrap public API', () => {
  test('the public API is frozen and must exist before behavioral tests can run', () => {
    expect(typeof (application as Record<string, unknown>).executeWorkspaceBootstrap)
      .toBe('function');
    expect(
      typeof (contracts as Record<string, unknown>).workspaceBootstrapDefinitionSchema,
    ).toBe('object');
    expect(
      typeof (contracts as Record<string, unknown>).workspaceBootstrapResultSchema,
    ).toBe('object');
  });
});

describe('S4 RED: executeWorkspaceBootstrap behavior (currently failing, API missing)', () => {
  test('dispatches an execution spec built exactly from the frozen definition and worktree', async () => {
    const { dependencies, specs } = fixture(async () => passedProcessResult());
    const command = baseCommand();

    const result = await (
      application as unknown as {
        executeWorkspaceBootstrap: (
          deps: unknown,
          cmd: unknown,
        ) => Promise<unknown>;
      }
    ).executeWorkspaceBootstrap(dependencies, command);

    expect(specs).toHaveLength(1);
    const spec = specs[0] as Record<string, unknown>;
    expect(spec.cwd).toBe(worktreeRealpath);
    expect(spec.executable).toBe('yarn');
    expect(spec.args).toEqual(['install', '--frozen-lockfile']);
    expect(spec.shell).toBe(false);
    const env = spec.env as Record<string, string>;
    expect(Object.keys(env).sort()).toEqual(
      ['HTTPS_PROXY', 'HTTP_PROXY', 'PATH'].sort(),
    );
    expect(env.HTTP_PROXY).toBe(command.environment.HTTP_PROXY);
    expect(env.HTTPS_PROXY).toBe(command.environment.HTTPS_PROXY);

    const parsed = (
      contracts as unknown as {
        workspaceBootstrapResultSchema: { parse: (value: unknown) => unknown };
      }
    ).workspaceBootstrapResultSchema.parse(result);
    expect(parsed).toBeTruthy();

    const identityResult = result as Record<string, unknown>;
    expect(identityResult.effectId).toBe(command.effectId);
    expect(identityResult.target).toBe(command.target);
    expect(identityResult.worktreeRealpathHash).toBe(command.worktreeRealpathHash);
    expect(identityResult.commit).toBe(command.commit);
    expect(identityResult.status).toBe('passed');
  });

  test('rejects a definition whose cwd is not the worktree root', async () => {
    const { dependencies, specs } = fixture(async () => passedProcessResult());
    const command = baseCommand();
    const bodyWithoutHash = Object.fromEntries(
      Object.entries(command.definition).filter(([key]) => key !== 'configHash'),
    );
    const mutatedBody = {
      ...bodyWithoutHash,
      cwd: 'packages/adapters',
    };
    const invalidDefinition = {
      ...mutatedBody,
      configHash: canonicalHash(mutatedBody, '1'),
    };
    const invalidCommand = { ...command, definition: invalidDefinition };

    await expect(
      (
        application as unknown as {
          executeWorkspaceBootstrap: (
            deps: unknown,
            cmd: unknown,
          ) => Promise<unknown>;
        }
      ).executeWorkspaceBootstrap(dependencies, invalidCommand),
    ).rejects.toThrow();
    expect(specs).toHaveLength(0);
  });

  test('rejects a short (non 40-hex) commit', async () => {
    const { dependencies, specs } = fixture(async () => passedProcessResult());
    const command = { ...baseCommand(), commit: 'abc123' };

    await expect(
      (
        application as unknown as {
          executeWorkspaceBootstrap: (
            deps: unknown,
            cmd: unknown,
          ) => Promise<unknown>;
        }
      ).executeWorkspaceBootstrap(dependencies, command),
    ).rejects.toThrow();
    expect(specs).toHaveLength(0);
  });

  test.each([
    ['configHash', (command: ReturnType<typeof baseCommand>) => ({
      ...command,
      definition: { ...command.definition, configHash: digest('9') },
    })],
    ['definitionHash', (command: ReturnType<typeof baseCommand>) => ({
      ...command,
      definitionHash: digest('9'),
    })],
    ['effectId', (command: ReturnType<typeof baseCommand>) => ({
      ...command,
      effectId: '',
    })],
    ['target', (command: ReturnType<typeof baseCommand>) => ({
      ...command,
      target: 'not_a_valid_target',
    })],
    ['worktreeRealpathHash', (command: ReturnType<typeof baseCommand>) => ({
      ...command,
      worktreeRealpathHash: digest('9'),
    })],
  ])('rejects a command with a mismatched %s', async (_label, mutate) => {
    const { dependencies, specs } = fixture(async () => passedProcessResult());
    const command = mutate(baseCommand());

    await expect(
      (
        application as unknown as {
          executeWorkspaceBootstrap: (
            deps: unknown,
            cmd: unknown,
          ) => Promise<unknown>;
        }
      ).executeWorkspaceBootstrap(dependencies, command),
    ).rejects.toThrow();
    expect(specs).toHaveLength(0);
  });

  test.each([
    ['failed', { exitCode: 1, signal: null, timedOut: false, evidence: [] }],
    ['cancelled', { exitCode: null, signal: 'SIGTERM', timedOut: false, evidence: [] }],
    ['error timeout+signal conflict', {
      exitCode: null,
      signal: 'SIGKILL',
      timedOut: true,
      evidence: [],
    }],
    ['exitCode+signal conflict', { exitCode: 0, signal: 'SIGTERM', timedOut: false, evidence: [] }],
  ])('does not call onPassed for a %s process outcome', async (_label, outcome) => {
    const { dependencies, passedCalls } = fixture(async () => outcome);
    const command = baseCommand();

    const result = await (
      application as unknown as {
        executeWorkspaceBootstrap: (
          deps: unknown,
          cmd: unknown,
        ) => Promise<unknown>;
      }
    ).executeWorkspaceBootstrap(dependencies, command);

    expect(passedCalls).toHaveLength(0);
    const identityResult = result as Record<string, unknown>;
    expect(identityResult.status).not.toBe('passed');
  });

  test('calls onPassed exactly once for a clean successful bootstrap', async () => {
    const { dependencies, passedCalls } = fixture(async () => passedProcessResult());
    const command = baseCommand();

    const result = await (
      application as unknown as {
        executeWorkspaceBootstrap: (
          deps: unknown,
          cmd: unknown,
        ) => Promise<unknown>;
      }
    ).executeWorkspaceBootstrap(dependencies, command);

    expect(passedCalls).toHaveLength(1);
    expect(passedCalls[0]).toEqual(result);
  });

  test('never passes environment variables the definition did not declare', async () => {
    const { dependencies, specs } = fixture(async () => passedProcessResult());
    const command = {
      ...baseCommand(),
      environment: {
        HTTP_PROXY: 'http://proxy.internal:8080',
        HTTPS_PROXY: 'http://proxy.internal:8443',
        UNDECLARED_SECRET: 'super-secret-value',
      },
    };

    const result = await (
      application as unknown as {
        executeWorkspaceBootstrap: (
          deps: unknown,
          cmd: unknown,
        ) => Promise<unknown>;
      }
    ).executeWorkspaceBootstrap(dependencies, command);

    const spec = specs[0] as Record<string, unknown>;
    const env = spec.env as Record<string, string>;
    expect(env.UNDECLARED_SECRET).toBeUndefined();
    expect(JSON.stringify(spec)).not.toContain('super-secret-value');
    expect(JSON.stringify(result)).not.toContain('super-secret-value');
    expect(JSON.stringify(result)).not.toContain('proxy.internal');
  });

  test('does not fabricate a passed result when bootstrapExecution throws', async () => {
    const { dependencies, passedCalls } = fixture(async () => {
      throw new Error('spawn ENOENT');
    });
    const command = baseCommand();

    await expect(
      (
        application as unknown as {
          executeWorkspaceBootstrap: (
            deps: unknown,
            cmd: unknown,
          ) => Promise<unknown>;
        }
      ).executeWorkspaceBootstrap(dependencies, command),
    ).rejects.toThrow();
    expect(passedCalls).toHaveLength(0);
  });

  test('does not fabricate a passed result when bootstrapExecution returns an unknown fact shape', async () => {
    const { dependencies, passedCalls } = fixture(async () => ({
      unexpectedField: true,
    }));
    const command = baseCommand();

    await expect(
      (
        application as unknown as {
          executeWorkspaceBootstrap: (
            deps: unknown,
            cmd: unknown,
          ) => Promise<unknown>;
        }
      ).executeWorkspaceBootstrap(dependencies, command),
    ).rejects.toThrow();
    expect(passedCalls).toHaveLength(0);
  });
});
