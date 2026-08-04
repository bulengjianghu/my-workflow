import {
  chmod,
  mkdtemp,
  readFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  createClaudeCliAdapter,
  superviseProcess,
} from '../../packages/adapters/src/index.js';
import {
  assemblePrompt,
  executeAgentAttempt,
} from '../../packages/application/src/index.js';

const claudeFixture = fileURLToPath(
  new URL('./_fixtures/claude-executable.mjs', import.meta.url),
);

describe('M2.3 Claude production execution wiring', () => {
  test('delivers a large UTF-8 prompt completely and explicitly closes Claude stdin', async () => {
    await chmod(claudeFixture, 0o755);
    const directory = await mkdtemp(join(tmpdir(), 'm2-claude-large-stdin-'));
    const capturePath = join(directory, 'capture.jsonl');
    const prompt = `BEGIN\n${'测试-large-prompt-'.repeat(16_384)}\nEND`;

    const result = await superviseProcess({
      executable: claudeFixture,
      args: [],
      cwd: directory,
      env: {
        PATH: process.env.PATH ?? '',
        M2_CLAUDE_CAPTURE_PATH: capturePath,
        M2_CLAUDE_REQUIRE_EOF: '1',
      },
      stdin: prompt,
      transport: 'claude_pty',
      timeoutMs: 5_000,
    });
    const capture = JSON.parse(
      (await readFile(capturePath, 'utf8')).trim(),
    ) as { stdin: string; stdinIsTTY: boolean; stdoutIsTTY: boolean };

    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(capture.stdin).toBe(prompt);
    expect(capture.stdinIsTTY).toBe(false);
    expect(capture.stdoutIsTTY).toBe(true);
  });

  test('runs claude_pty without stdin echo and selects full then resume prompts', async () => {
    await chmod(claudeFixture, 0o755);
    const directory = await mkdtemp(join(tmpdir(), 'm2-claude-wiring-'));
    const capturePath = join(directory, 'capture.jsonl');
    const secret = 'M2_PROMPT_MUST_NOT_BE_ECHOED';
    const criticalConstraints = {
      role: 'test author',
      writeScope: ['tests/**'],
      currentTask: 'verify Claude PTY production wiring',
      worktreeRealpath: directory,
      currentHead: '1'.repeat(40),
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
    };
    const commonSections = {
      runInput: `REQUIREMENT=M2 ${secret}`,
      context: 'CONTEXT=approved',
      predecessorOutput: 'PREDECESSOR=none',
      collaborationInput: 'COLLABORATION=roundtrip',
    };
    const fullInput = {
      mode: 'full',
      criticalConstraints,
      sections: commonSections,
      contextManifest: [],
      toRecordSequence: 7,
    } as const;
    const resumeInput = {
      mode: 'resume_delta',
      criticalConstraints,
      sections: {
        ...commonSections,
        predecessorOutput: 'NEW_RECORDS=8',
      },
      contextManifest: [],
      fromRecordSequence: 7,
      toRecordSequence: 8,
    } as const;
    let storedSession: unknown;
    const sessionStore = {
      getSession: async () => storedSession,
      saveSession: async (input: unknown) => {
        storedSession = Reflect.get(input as object, 'session');
      },
    };
    const command = {
      runId: 'run-claude-integration',
      executorId: 'executor:claude',
      generation: 1,
      config: {
        executable: claudeFixture,
        model: 'fixture-model',
        timeoutMs: 5_000,
      },
      environment: {
        PATH: process.env.PATH ?? '',
        M2_CLAUDE_CAPTURE_PATH: capturePath,
      },
      prompt: {
        full: fullInput,
        resumeDelta: resumeInput,
      },
    };

    const started = await executeAgentAttempt({
      sessionStore,
      adapter: createClaudeCliAdapter(),
      supervisor: superviseProcess,
    }, command);
    const resumed = await executeAgentAttempt({
      sessionStore,
      adapter: createClaudeCliAdapter(),
      supervisor: superviseProcess,
    }, command);
    const captures = (await readFile(capturePath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as {
        args: string[];
        stdin: string;
        stdinIsTTY: boolean;
        stdoutIsTTY: boolean;
      });

    expect(started.outcome).toMatchObject({
      type: 'completed',
      output: { summary: 'claude fixture completed' },
    });
    expect(resumed.outcome).toMatchObject({
      type: 'completed',
      output: { summary: 'claude fixture completed' },
    });
    expect(captures).toHaveLength(2);
    expect(captures[0]?.args).toContain('--session-id');
    expect(captures[0]?.args).not.toContain('--resume');
    expect(captures[0]?.stdin).toBe(assemblePrompt(fullInput).text);
    expect(captures[1]?.args).toContain('--resume');
    expect(captures[1]?.stdin).toBe(assemblePrompt(resumeInput).text);
    expect(captures.every(({ stdinIsTTY }) => !stdinIsTTY)).toBe(true);
    expect(captures.every(({ stdoutIsTTY }) => stdoutIsTTY)).toBe(true);
    expect([
      ...started.events,
      ...resumed.events,
    ].some((event) => event.text?.includes(secret) === true)).toBe(false);
  });

  test('resumes across a legitimate new full-prompt hash when the stable base identity, cursor, and HEAD are unchanged', async () => {
    await chmod(claudeFixture, 0o755);
    const directory = await mkdtemp(join(tmpdir(), 'm2-claude-stable-identity-'));
    const capturePath = join(directory, 'capture.jsonl');
    const criticalConstraints = {
      role: 'test author',
      writeScope: ['tests/**'],
      currentTask: 'verify Claude PTY production wiring',
      worktreeRealpath: directory,
      currentHead: '1'.repeat(40),
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
    };
    const round1Full = {
      mode: 'full',
      criticalConstraints,
      sections: {
        runInput: 'REQUIREMENT=M2',
        context: 'CONTEXT=approved',
        predecessorOutput: 'PREDECESSOR=round 1 facts',
        collaborationInput: 'COLLABORATION=none',
      },
      contextManifest: [],
      toRecordSequence: 7,
    } as const;
    // Round 2's full prompt legitimately differs (new predecessor facts joined
    // the record stream), so its promptHash differs from round 1's, even
    // though the executor role, task, write scope, and HEAD are unchanged.
    const round2Full = {
      mode: 'full',
      criticalConstraints,
      sections: {
        ...round1Full.sections,
        predecessorOutput: 'PREDECESSOR=round 1 facts\nNEW_RECORDS=8',
      },
      contextManifest: [],
      toRecordSequence: 8,
    } as const;
    const round2Delta = {
      mode: 'resume_delta',
      criticalConstraints,
      sections: {
        ...round1Full.sections,
        predecessorOutput: 'NEW_RECORDS=8',
      },
      contextManifest: [],
      fromRecordSequence: 7,
      toRecordSequence: 8,
    } as const;

    let storedSession: unknown;
    const sessionStore = {
      getSession: async () => storedSession,
      saveSession: async (input: unknown) => {
        storedSession = Reflect.get(input as object, 'session');
      },
    };
    const baseCommand = {
      runId: 'run-claude-stable-identity',
      executorId: 'executor:claude',
      generation: 1,
      config: {
        executable: claudeFixture,
        model: 'fixture-model',
        timeoutMs: 5_000,
      },
      environment: {
        PATH: process.env.PATH ?? '',
        M2_CLAUDE_CAPTURE_PATH: capturePath,
      },
    };

    await executeAgentAttempt({
      sessionStore,
      adapter: createClaudeCliAdapter(),
      supervisor: superviseProcess,
    }, { ...baseCommand, prompt: { full: round1Full } });
    await executeAgentAttempt({
      sessionStore,
      adapter: createClaudeCliAdapter(),
      supervisor: superviseProcess,
    }, { ...baseCommand, prompt: { full: round2Full, resumeDelta: round2Delta } });

    const captures = (await readFile(capturePath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[]; stdin: string });

    expect(captures).toHaveLength(2);
    expect(captures[1]?.args).toContain('--resume');
    expect(captures[1]?.stdin).toBe(assemblePrompt(round2Delta).text);
  });
});
