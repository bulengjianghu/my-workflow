import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

import { superviseProcess } from '../process/process-supervisor.js';

type JsonRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function strings(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`command ${field} must be a frozen string array`);
  }
  return [...value];
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(message);
  return value;
}

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

export class ProcessCommandExecutionAdapter {
  constructor(readonly options: {
    readonly maxOutputBytesPerStream?: number;
  } = {}) {}

  async execute(input: {
    readonly command: JsonRecord;
    readonly worktreeRealpath: string;
    readonly signal?: AbortSignal;
  }) {
    if (input.command.shell !== false) {
      throw new Error('command execution requires shell:false');
    }
    const executable = requiredString(
      input.command.executable,
      'command executable is required',
    );
    const args = strings(input.command.args, 'args');
    const environmentRefs = strings(
      input.command.environmentRefs,
      'environmentRefs',
    );
    const timeoutMs = input.command.timeoutMs;
    if (
      typeof timeoutMs !== 'number'
      || !Number.isSafeInteger(timeoutMs)
      || timeoutMs <= 0
    ) {
      throw new Error('command timeoutMs must be a positive integer');
    }

    const worktree = await realpath(input.worktreeRealpath);
    const commandCwd = requiredString(
      input.command.cwd,
      'command cwd is required',
    );
    if (isAbsolute(commandCwd)) {
      throw new Error('command cwd must be project-relative');
    }
    const cwd = await realpath(resolve(worktree, commandCwd));
    if (!inside(worktree, cwd)) {
      throw new Error('command cwd escapes the frozen worktree');
    }

    const environment = Object.fromEntries(environmentRefs.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }));
    const output = { stdout: '', stderr: '' };
    const limit = this.options.maxOutputBytesPerStream ?? 1024 * 1024;
    const result = await superviseProcess({
      executable,
      args,
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        ...environment,
      },
      stdin: '',
      transport: 'pipe',
      timeoutMs,
    }, {
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      onEvent: ({ type, text }) => {
        const remaining = limit - Buffer.byteLength(output[type]);
        if (remaining <= 0) return;
        output[type] += Buffer.from(text).subarray(0, remaining).toString();
      },
    });

    return Object.freeze({
      process: Object.freeze({
        ...record(result),
        stdout: output.stdout,
        stderr: output.stderr,
      }),
    });
  }
}

export function createProcessCommandExecutionAdapter(
  options: ConstructorParameters<typeof ProcessCommandExecutionAdapter>[0] = {},
) {
  return new ProcessCommandExecutionAdapter(options);
}
