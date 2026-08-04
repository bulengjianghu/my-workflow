import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { workspaceBootstrapDefinitionSchema } from '@my-workflow/contracts';

import { superviseProcess } from '../process/process-supervisor.js';
import { AtomicArtifactStore } from '../store/atomic-artifact-store.js';

const execute = promisify(execFile);

function segment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_');
}

type StructuredTestReport = {
  readonly failingTestIds: readonly string[];
  readonly skips: readonly { readonly id: string; readonly reason: string }[];
};

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function normalizeStructuredTestReport(
  input: unknown,
): StructuredTestReport | undefined {
  const value = object(input);
  if (value === undefined) return undefined;
  if (Array.isArray(value.failingTestIds) && Array.isArray(value.skips)) {
    const failingTestIds = value.failingTestIds.filter(
      (id): id is string => typeof id === 'string',
    );
    const skips = value.skips.flatMap((candidate) => {
      const skip = object(candidate);
      return typeof skip?.id === 'string' && typeof skip.reason === 'string'
        ? [{ id: skip.id, reason: skip.reason }]
        : [];
    });
    return { failingTestIds, skips };
  }
  if (!Array.isArray(value.testResults)) return undefined;
  const assertions = value.testResults.flatMap((candidate) => {
    const testResult = object(candidate);
    return Array.isArray(testResult?.assertionResults)
      ? testResult.assertionResults.map(object).filter(
          (assertion): assertion is Record<string, unknown> =>
            assertion !== undefined,
        )
      : [];
  });
  const named = assertions.filter(
    (assertion) => typeof assertion.fullName === 'string',
  );
  return {
    failingTestIds: [...new Set(named.flatMap((assertion) =>
      assertion.status === 'failed' ? [assertion.fullName as string] : []))].sort(),
    skips: named.flatMap((assertion) =>
      ['pending', 'skipped', 'todo'].includes(String(assertion.status))
        ? [{
            id: assertion.fullName as string,
            reason: `vitest status ${String(assertion.status)}`,
          }]
        : []).sort((left, right) => left.id.localeCompare(right.id)),
  };
}

export function parseStructuredTestReportOutput(
  output: Buffer,
): StructuredTestReport | undefined {
  const text = output.toString('utf8').trim();
  for (let index = text.indexOf('{'); index >= 0; index = text.indexOf('{', index + 1)) {
    try {
      const normalized = normalizeStructuredTestReport(
        JSON.parse(text.slice(index)) as unknown,
      );
      if (normalized !== undefined) return normalized;
    } catch {
      // npm lifecycle output may precede the reporter JSON. Keep scanning for
      // the first suffix that is a complete structured report.
    }
  }
  return undefined;
}

export class ProcessGateExecutionAdapter {
  constructor(readonly options: {
    readonly repository: string;
    readonly validationRoot: string;
    readonly evidenceRoot?: string;
    readonly maxEvidenceBytesPerStream?: number;
  }) {}

  async execute(input: {
    readonly gate: {
      readonly id: string;
      readonly executable: string;
      readonly args: readonly string[];
      readonly acceptedExitCodes: readonly number[];
      readonly timeoutMs: number;
    };
    readonly effectId: string;
    readonly runId?: string;
    readonly definitionContentHash: string;
    readonly commit: string;
    readonly bootstrap?: unknown;
    readonly validationWorktreeRealpath?: string;
  }) {
    if (!/^[0-9a-f]{40}$/u.test(input.commit)) {
      throw new Error('gate commit must be a full 40-character SHA');
    }
    await mkdir(this.options.validationRoot, { recursive: true });
    const managedHere = input.validationWorktreeRealpath === undefined;
    const validationWorktreeRealpath = input.validationWorktreeRealpath ?? join(
      this.options.validationRoot, segment(input.effectId),
    );
    await execute('git', managedHere ? [
      'worktree', 'add', '--detach', validationWorktreeRealpath, input.commit,
    ] : [
      'checkout', '--detach', '--force', input.commit,
    ], {
      cwd: managedHere
        ? this.options.repository
        : validationWorktreeRealpath,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    const startedAt = new Date().toISOString();
    try {
      if (input.bootstrap !== undefined) {
        let bootstrap;
        try {
          bootstrap = workspaceBootstrapDefinitionSchema.parse(input.bootstrap);
        } catch (error) {
          throw new Error(
            `bootstrap schema or cwd is invalid: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        const bootstrapEnvironment = Object.fromEntries(
          bootstrap.environmentRefs.flatMap((name) => {
            const value = process.env[name];
            return value === undefined ? [] : [[name, value]];
          }),
        );
        let bootstrapResult;
        try {
          bootstrapResult = await superviseProcess({
            executable: bootstrap.executable,
            args: bootstrap.args,
            cwd: validationWorktreeRealpath,
            env: {
              PATH: process.env.PATH ?? '',
              ...bootstrapEnvironment,
            },
            stdin: '',
            transport: 'pipe',
            timeoutMs: bootstrap.timeoutMs,
          }, { onEvent: () => undefined });
        } catch (error) {
          throw new Error(
            `bootstrap execution failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        const bootstrapPassed = !bootstrapResult.timedOut
          && !bootstrapResult.cancelled
          && bootstrapResult.signal === null
          && bootstrapResult.exitCode === 0;
        if (
          bootstrapResult.exitCode === null
          && bootstrapResult.signal === null
          && !bootstrapResult.timedOut
          && !bootstrapResult.cancelled
        ) {
          throw new Error('bootstrap executable could not be spawned');
        }
        if (!bootstrapPassed) {
          return {
            schemaVersion: '1' as const,
            gateId: input.gate.id,
            effectId: input.effectId,
            definitionContentHash: input.definitionContentHash,
            commit: input.commit,
            status: 'failed' as const,
            exitCode: bootstrapResult.exitCode,
            signal: bootstrapResult.signal,
            timedOut: bootstrapResult.timedOut,
            startedAt,
            finishedAt: new Date().toISOString(),
            evidence: [],
            validationWorktreeRealpath,
          };
        }
      }
      const output = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      const evidenceLimit = this.options.maxEvidenceBytesPerStream ?? 1024 * 1024;
      const processResult = await superviseProcess({
        executable: input.gate.executable,
        args: input.gate.args,
        cwd: validationWorktreeRealpath,
        env: { PATH: process.env.PATH ?? '' },
        stdin: '',
        transport: 'pipe',
        timeoutMs: input.gate.timeoutMs,
      }, {
        onEvent: ({ type, text }) => {
          const remaining = evidenceLimit - output[type].byteLength;
          if (remaining <= 0) return;
          output[type] = Buffer.concat([
            output[type],
            Buffer.from(text).subarray(0, remaining),
          ]);
        },
      });
      if (processResult.type === 'spawn_failed') {
        throw new Error(
          `gate executable could not be spawned: ${
            processResult.errorCode ?? 'UNKNOWN'
          }`,
        );
      }
      const passed = !processResult.timedOut
        && !processResult.cancelled
        && processResult.signal === null
        && processResult.exitCode !== null
        && input.gate.acceptedExitCodes.includes(processResult.exitCode);
      const evidenceStore = new AtomicArtifactStore(
        this.options.evidenceRoot ?? join(this.options.validationRoot, '.evidence'),
      );
      const runId = input.runId ?? 'run-gate';
      const evidence = [];
      for (const type of ['stdout', 'stderr'] as const) {
        if (output[type].byteLength === 0) continue;
        const reference = await evidenceStore.write({
          runId,
          artifactId: `artifact:${segment(input.effectId)}:${type}`,
          content: output[type],
        });
        evidence.push({
          schemaVersion: reference.schemaVersion,
          id: reference.id,
          contentHash: reference.contentHash,
          sizeBytes: reference.sizeBytes,
        });
      }
      const result = {
        schemaVersion: '1' as const,
        gateId: input.gate.id,
        effectId: input.effectId,
        definitionContentHash: input.definitionContentHash,
        commit: input.commit,
        status: passed ? 'passed' as const : 'failed' as const,
        exitCode: processResult.exitCode,
        signal: processResult.signal,
        timedOut: processResult.timedOut,
        startedAt,
        finishedAt: new Date().toISOString(),
        evidence,
      };
      let testReport: unknown;
      if (output.stdout.byteLength > 0) {
        const normalized = parseStructuredTestReportOutput(output.stdout);
        if (normalized !== undefined) {
          testReport = {
            outcomeKind: 'test_result',
            failingTestIds: normalized.failingTestIds,
            actualSkips: normalized.skips,
            reportArtifact: evidence.find(({ id }) =>
              id.endsWith(':stdout')),
          };
        }
      }
      const withReport = testReport === undefined
        ? result
        : { ...result, testReport };
      return Object.defineProperty(withReport, 'validationWorktreeRealpath', {
        value: validationWorktreeRealpath,
        enumerable: false,
      }) as typeof withReport & { readonly validationWorktreeRealpath: string };
    } finally {
      if (managedHere) {
        try {
          await execute('git', [
            'worktree',
            'remove',
            '--force',
            validationWorktreeRealpath,
          ], {
            cwd: this.options.repository,
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              GIT_TERMINAL_PROMPT: '0',
            },
          });
        } finally {
          await rm(validationWorktreeRealpath, { recursive: true, force: true });
        }
      }
    }
  }
}
