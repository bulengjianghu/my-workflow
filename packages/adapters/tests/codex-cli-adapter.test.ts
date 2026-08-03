import { describe, expect, test } from 'vitest';

import { createCodexCliAdapter } from '../src/index.js';
import { normalizeAttemptOutcome } from '../../application/src/index.js';

const config = {
  id: 'model:codex',
  adapterKind: 'codex' as const,
  executable: '/usr/local/bin/codex',
  model: 'gpt-5.4',
  timeoutMs: 60_000,
  environmentRefs: [],
  adapterOptions: {},
  detectedCliVersion: '0.143.0',
  configHash: `sha256:${'a'.repeat(64)}`,
};
const prompt = {
  mode: 'full' as const,
  text: 'SECRET PROMPT THROUGH STDIN',
  promptHash: `sha256:${'b'.repeat(64)}`,
  contextManifestHash: `sha256:${'c'.repeat(64)}`,
  toRecordSequence: 4,
};

describe('M1.3 Codex CLI adapter', () => {
  test('probes executable/version/authentication into structured capabilities', async () => {
    const commands: string[][] = [];
    const adapter = createCodexCliAdapter({
      runProbe: async (spec: { args: string[] }) => {
        commands.push(spec.args);
        return spec.args[0] === '--version'
          ? { exitCode: 0, stdout: 'codex-cli 0.143.0\n', stderr: '' }
          : { exitCode: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' };
      },
    });

    await expect(adapter.probe(config)).resolves.toEqual({
      executable: true,
      cliVersion: '0.143.0',
      authenticated: true,
      structuredOutput: true,
      sessionStart: true,
      sessionResume: true,
      readOnlyStart: true,
      readOnlyResume: true,
      workspaceWriterStart: true,
      workspaceWriterResume: true,
      resumePreservesToolProfile: true,
      processGroupCancellation: true,
    });
    expect(commands).toEqual([['--version'], ['login', 'status']]);
  });

  test('builds start/resume LaunchSpecs with stdin prompt, pipe transport, and no secret preview', () => {
    const adapter = createCodexCliAdapter();
    const input = {
      config,
      prompt,
      worktreeRealpath: '/managed/run-1',
      environment: { PATH: '/usr/bin:/bin', CODEX_HOME: '/secure/codex' },
    };
    const start = adapter.buildStartSpec(input);
    const resumed = adapter.buildResumeSpec({
      id: 'session:codex',
      opaqueRef: '019f8e06-b58e-7a30-88d3-9c1f5334da22',
    }, {
      ...input,
      prompt: { ...prompt, mode: 'resume_delta' as const, fromRecordSequence: 4 },
    });

    expect(start).toMatchObject({
      executable: config.executable,
      cwd: '/managed/run-1',
      stdin: prompt.text,
      transport: 'pipe',
      timeoutMs: 60_000,
    });
    expect(start.args).toContain('exec');
    expect(start.args).toContain('--json');
    expect(start.args).not.toContain(prompt.text);
    expect(start.redactedCommandPreview.join(' ')).not.toContain(prompt.text);
    expect(resumed.args).toEqual(expect.arrayContaining([
      'exec',
      'resume',
      '019f8e06-b58e-7a30-88d3-9c1f5334da22',
    ]));
    expect(resumed.stdin).toBe(prompt.text);
    const resumeDashCIndexes = resumed.args.flatMap((value, index) =>
      (value === '-c' ? [index] : []));
    const resumeConfigOverrides = resumeDashCIndexes.map((index) => resumed.args[index + 1]);
    expect(resumeConfigOverrides).toEqual(
      expect.arrayContaining(['sandbox_mode="workspace-write"', 'approval_policy="never"']),
    );
  });

  test('does not treat usage or ordinary assistant text as a business outcome', () => {
    const parser = createCodexCliAdapter().createEventParser();
    const first = parser.push(Buffer.from(
      '{"type":"thread.started","thread_id":"019f8e06-b58e-7a30-88d3-9c1f5334da22"}\n'
      + '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}\n',
    ));
    const second = parser.push(Buffer.from(
      '{"type":"turn.completed","usage":{"input_tokens":1}}\n',
    ));
    const terminal = parser.finish({
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
    });

    expect([...first, ...second, ...terminal].map(({ type }) => type)).toEqual([
      'session_discovered',
      'assistant_output',
      'process_exited',
    ]);
    expect([...first, ...second, ...terminal].filter(({ type }) =>
      type === 'outcome')).toHaveLength(0);
  });

  test('keeps JSON-shaped agent_message text as assistant output only', () => {
    const completed = {
      schemaVersion: '1',
      type: 'completed',
      output: { summary: 'completed through Codex', data: {} },
    };
    const parser = createCodexCliAdapter().createEventParser();
    const events = parser.push(Buffer.from(`${JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'agent_message',
        text: JSON.stringify(completed),
      },
    })}\n`));

    expect(events).toEqual([{
      type: 'assistant_output',
      text: JSON.stringify(completed),
    }]);
    expect(events.some(({ type }) => type === 'outcome')).toBe(false);
  });

  test('feeds only an independent structured-result channel into NodeOutcome', () => {
    const completed = {
      schemaVersion: '1',
      type: 'completed',
      output: { summary: 'completed through Codex', data: {} },
    };
    const parser = createCodexCliAdapter().createEventParser();
    const events = [
      ...parser.pushOutcome(completed),
      ...parser.pushControl({
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 20 },
      }),
      ...parser.finish({
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      }),
    ];
    const outcomeEnvelopes = events.flatMap((event) =>
      event.type === 'outcome' ? [event.envelope] : []);
    const processEvent = events.find(({ type }) => type === 'process_exited');

    expect(outcomeEnvelopes).toEqual([completed]);
    expect(processEvent?.process).toBeDefined();
    expect(normalizeAttemptOutcome({
      process: processEvent!.process!,
      outcomeEnvelopes,
      protocolErrors: [],
    })).toEqual(completed);
  });

  test('decodes split UTF-8 JSONL without replacement characters', () => {
    const parser = createCodexCliAdapter().createEventParser({
      maxLineBytes: 512,
      maxBufferedBytes: 768,
    });
    const line = Buffer.from(`${JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: '完成' },
    })}\n`);
    const split = line.indexOf(Buffer.from('完成')) + 1;
    const events = [
      ...parser.push(line.subarray(0, split)),
      ...parser.push(line.subarray(split)),
    ];
    expect(events).toEqual([
      { type: 'assistant_output', text: '完成' },
    ]);
  });

  test('enforces logical-line and total-buffer limits across chunks', () => {
    const limited = createCodexCliAdapter().createEventParser({
      maxLineBytes: 16,
      maxBufferedBytes: 32,
    });
    expect(() => {
      limited.push(Buffer.from('{"type":"item.'));
      limited.push(Buffer.from('completed","padding":"too-long"}'));
    }).toThrow(/line|buffer|limit/i);
  });
});
