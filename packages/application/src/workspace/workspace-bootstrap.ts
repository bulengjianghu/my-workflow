import { createHash } from 'node:crypto';

import {
  workspaceBootstrapDefinitionSchema,
  workspaceBootstrapResultSchema,
} from '@my-workflow/contracts';
import { canonicalHash } from '@my-workflow/core';

type BootstrapCommand = {
  readonly schemaVersion: '1';
  readonly effectId: string;
  readonly definition: unknown;
  readonly definitionHash: string;
  readonly target: 'run_worktree' | 'validation_worktree';
  readonly worktreeRealpath: string;
  readonly worktreeRealpathHash: string;
  readonly commit: string;
  readonly environment: Readonly<Record<string, string>>;
};

type ProcessOutcome = {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly evidence: readonly unknown[];
};

function hashText(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function processOutcome(value: unknown): ProcessOutcome {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('workspace bootstrap returned an unknown process fact');
  }
  const fact = value as Record<string, unknown>;
  if (
    !(typeof fact.exitCode === 'number' || fact.exitCode === null)
    || !(typeof fact.signal === 'string' || fact.signal === null)
    || typeof fact.timedOut !== 'boolean'
    || !Array.isArray(fact.evidence)
  ) {
    throw new Error('workspace bootstrap returned an unknown process fact');
  }
  return fact as unknown as ProcessOutcome;
}

export async function executeWorkspaceBootstrap(
  dependencies: {
    readonly bootstrapExecution: {
      execute(spec: Readonly<Record<string, unknown>>): Promise<unknown>;
    };
    readonly onPassed: (result: unknown) => void;
  },
  command: BootstrapCommand,
): Promise<unknown> {
  const definition = workspaceBootstrapDefinitionSchema.parse(command.definition);
  const definitionBody = Object.fromEntries(
    Object.entries(definition).filter(([key]) => key !== 'configHash'),
  );
  if (
    command.schemaVersion !== '1'
    || command.effectId.length === 0
    || !/^[0-9a-f]{40}$/u.test(command.commit)
    || command.definitionHash !== definition.configHash
    || definition.configHash !== canonicalHash(definitionBody, '1')
    || !['run_worktree', 'validation_worktree'].includes(command.target)
    || command.worktreeRealpathHash !== hashText(command.worktreeRealpath)
  ) {
    throw new Error('workspace bootstrap identity does not match its frozen command');
  }
  const declaredEnvironment = Object.fromEntries(
    definition.environmentRefs.flatMap((name) => {
      const value = command.environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
  const raw = await dependencies.bootstrapExecution.execute({
    cwd: command.worktreeRealpath,
    executable: definition.executable,
    args: [...definition.args],
    env: {
      PATH: process.env.PATH ?? '',
      ...declaredEnvironment,
    },
    shell: false,
    timeoutMs: definition.timeoutMs,
  });
  const outcome = processOutcome(raw);
  const conflicting = outcome.exitCode !== null && outcome.signal !== null;
  const status = conflicting || (outcome.timedOut && outcome.signal !== null)
    ? 'error'
    : outcome.timedOut
      ? 'error'
      : outcome.signal !== null
        ? 'cancelled'
        : outcome.exitCode === 0
          ? 'passed'
          : 'failed';
  const result = workspaceBootstrapResultSchema.parse({
    schemaVersion: '1',
    effectId: command.effectId,
    definitionId: definition.id,
    definitionHash: definition.configHash,
    target: command.target,
    worktreeRealpathHash: command.worktreeRealpathHash,
    commit: command.commit,
    status,
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    timedOut: outcome.timedOut,
    evidence: outcome.evidence,
  });
  if (result.status === 'passed') dependencies.onPassed(result);
  return result;
}
