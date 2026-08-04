import { describe, expect, test } from 'vitest';

import { createClaudeCliAdapter } from '../src/index.js';

const config = {
  id: 'model:claude',
  adapterKind: 'claude_code' as const,
  executable: '/usr/local/bin/claude',
  model: 'sonnet',
  timeoutMs: 60_000,
  environmentRefs: [],
  adapterOptions: {},
  detectedCliVersion: '2.1.218',
  configHash: `sha256:${'a'.repeat(64)}`,
};
const prompt = {
  mode: 'full' as const,
  text: 'SECRET PROMPT THROUGH STDIN',
  promptHash: `sha256:${'b'.repeat(64)}`,
  contextManifestHash: `sha256:${'c'.repeat(64)}`,
  toRecordSequence: 4,
};
const sessionId = '019fa3c7-54f0-75e8-a819-e055387b323b';
const fixedArgumentPrefix = [
  '--print',
  '--verbose',
  '--output-format',
  'stream-json',
  '--input-format',
  'text',
  '--tools',
  'Read,Write,Edit',
  '--permission-mode',
  'acceptEdits',
  '--safe-mode',
  '--model',
  'sonnet',
];

describe('M2.3 Claude Code CLI adapter', () => {
  test('probes executable/version/authentication into structured capabilities', async () => {
    const commands: string[][] = [];
    const adapter = createClaudeCliAdapter({
      createSessionId: () => sessionId,
      runProbe: async (spec: { args: string[] }) => {
        commands.push(spec.args);
        return spec.args[0] === '--version'
          ? { exitCode: 0, stdout: '2.1.218 (Claude Code)\n', stderr: '' }
          : {
              exitCode: 0,
              stdout: '{"loggedIn":true,"authMethod":"claude.ai"}\n',
              stderr: '',
            };
      },
    });

    await expect(adapter.probe(config)).resolves.toEqual({
      executable: true,
      cliVersion: '2.1.218',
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
    expect(commands).toEqual([['--version'], ['auth', 'status']]);
  });

  test('builds fixed start/resume specs with stdin, minimal env, and no-echo PTY transport', () => {
    const adapter = createClaudeCliAdapter({
      createSessionId: () => sessionId,
    });
    const input = {
      config,
      prompt,
      worktreeRealpath: '/managed/run-1',
      environment: {
        PATH: '/usr/bin:/bin',
        CLAUDE_CONFIG_DIR: '/secure/claude',
        HTTPS_PROXY: 'http://127.0.0.1:7897',
      },
    };
    const start = adapter.buildStartSpec(input);
    const resumed = adapter.buildResumeSpec({
      id: 'session:claude',
      opaqueRef: sessionId,
    }, {
      ...input,
      prompt: {
        ...prompt,
        mode: 'resume_delta' as const,
        fromRecordSequence: 4,
      },
    });
    const schemaArgumentIndex = start.args.indexOf('--json-schema');
    expect(schemaArgumentIndex).toBeGreaterThan(-1);
    const schemaJson = start.args[schemaArgumentIndex + 1];
    expect(schemaJson).toBeTypeOf('string');
    const wireSchema = JSON.parse(schemaJson!) as Record<string, unknown>;

    expect(start).toEqual({
      executable: config.executable,
      args: [
        ...fixedArgumentPrefix,
        '--json-schema',
        schemaJson,
        '--session-id',
        sessionId,
      ],
      cwd: '/managed/run-1',
      env: input.environment,
      stdin: prompt.text,
      transport: 'claude_pty',
      timeoutMs: 60_000,
      redactedCommandPreview: [
        config.executable,
        ...fixedArgumentPrefix,
        '--json-schema',
        '[node-outcome-wire-schema]',
        '--session-id',
        '[session-ref]',
      ],
    });
    expect(resumed).toEqual({
      executable: config.executable,
      args: [
        ...fixedArgumentPrefix,
        '--json-schema',
        schemaJson,
        '--resume',
        sessionId,
      ],
      cwd: '/managed/run-1',
      env: input.environment,
      stdin: prompt.text,
      transport: 'claude_pty',
      timeoutMs: 60_000,
      redactedCommandPreview: [
        config.executable,
        ...fixedArgumentPrefix,
        '--json-schema',
        '[node-outcome-wire-schema]',
        '--resume',
        '[session-ref]',
      ],
    });
    expect(wireSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: [
        'schemaVersion',
        'type',
        'completed',
        'collaborationRequested',
        'waitingForUser',
        'failed',
        'cancelled',
      ],
      properties: {
        schemaVersion: { const: '1' },
        type: {
          enum: [
            'completed',
            'collaboration_requested',
            'waiting_for_user',
            'failed',
            'cancelled',
          ],
        },
      },
    });
    expect(resumed.args[resumed.args.indexOf('--json-schema') + 1]).toBe(schemaJson);
    expect(start.args).not.toContain(prompt.text);
    expect(resumed.args).not.toContain(prompt.text);
    expect(start.redactedCommandPreview.join(' ')).not.toContain(prompt.text);
    expect(resumed.redactedCommandPreview.join(' ')).not.toContain(sessionId);
    expect(start).not.toHaveProperty('additionalArgs');
    expect(resumed).not.toHaveProperty('additionalArgs');
  });

  test('incrementally strips PTY control sequences and classifies stream-json and diagnostics', () => {
    const parser = createClaudeCliAdapter().createEventParser();
    const init = JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
    });
    const assistant = JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '完成' }],
      },
    });
    const result = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      session_id: sessionId,
      result: '完成',
      structured_output: {
        schemaVersion: '1',
        type: 'completed',
        completed: {
          summary: 'completed through Claude',
          dataJson: '{"reviewed":true}',
          commitProposalJson: null,
        },
        collaborationRequested: null,
        waitingForUser: null,
        failed: null,
        cancelled: null,
      },
    });
    const bytes = Buffer.from(
      `\u001b[?2004l${init}\r\n${assistant}\r\nprovider diagnostic\r\n${result}\r\n`,
    );
    const utf8Split = bytes.indexOf(Buffer.from('完成')) + 1;
    const events = [
      ...parser.push(bytes.subarray(0, utf8Split)),
      ...parser.push(bytes.subarray(utf8Split)),
      ...parser.finish({
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      }),
    ];

    expect(events).toEqual([
      {
        type: 'session_discovered',
        sessionRef: { id: 'session:claude', opaqueRef: sessionId },
      },
      { type: 'assistant_output', text: '完成' },
      expect.objectContaining({ type: 'stderr', text: 'provider diagnostic' }),
      {
        type: 'outcome',
        envelope: {
          schemaVersion: '1',
          type: 'completed',
          output: {
            summary: 'completed through Claude',
            data: { reviewed: true },
          },
        },
      },
      {
        type: 'process_exited',
        process: {
          exitCode: 0,
          signal: null,
          timedOut: false,
          cancelled: false,
        },
      },
    ]);
  });

  test('projects collaboration_requested wire JSON into the formal NodeOutcome', () => {
    const issue = {
      schemaVersion: '1',
      classification: 'implementation_defect',
      reproduction: { steps: ['Run the M2 dual-model smoke'] },
      expected: 'Claude returns a canonical structured outcome.',
      actual: 'The requester requires a historical collaborator.',
      evidence: [],
      workspace: {
        startHead: '1'.repeat(40),
        currentHead: '2'.repeat(40),
      },
      progress: {
        completedParts: ['Requester analysis'],
        remainingParts: ['Historical collaborator review'],
      },
      requestedAction: 'Review the contract and return evidence.',
    };
    const parser = createClaudeCliAdapter().createEventParser();
    const events = parser.push(Buffer.from(`${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      session_id: sessionId,
      structured_output: {
        schemaVersion: '1',
        type: 'collaboration_requested',
        completed: null,
        collaborationRequested: {
          issueJson: JSON.stringify(issue),
        },
        waitingForUser: null,
        failed: null,
        cancelled: null,
      },
    })}\n`));

    expect(events).toEqual([{
      type: 'outcome',
      envelope: {
        schemaVersion: '1',
        type: 'collaboration_requested',
        issue,
      },
    }]);
  });

  test('does not promote ordinary result or JSON-shaped assistant text into an outcome', () => {
    const businessLikeText = JSON.stringify({
      schemaVersion: '1',
      type: 'completed',
      output: { summary: 'only text', data: {} },
    });
    const parser = createClaudeCliAdapter().createEventParser();
    const events = parser.push(Buffer.from(
      `${JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: businessLikeText }],
        },
      })}\n`
      + `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        terminal_reason: 'completed',
        session_id: sessionId,
        result: businessLikeText,
      })}\n`,
    ));

    expect(events).toEqual([
      { type: 'assistant_output', text: businessLikeText },
    ]);
    expect(events.some(({ type }) => type === 'outcome')).toBe(false);
  });

  test('uses Claude StructuredOutput tool input when the terminal result omits structured_output', () => {
    const parser = createClaudeCliAdapter().createEventParser();
    const wire = {
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'completed through the tool result fallback',
        dataJson: '{"red":true}',
        commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    };
    const events = parser.push(Buffer.from(
      `${JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', name: 'StructuredOutput', input: wire }],
        },
      })}\n`
      + `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        terminal_reason: 'completed',
        session_id: sessionId,
        result: '',
      })}\n`,
    ));

    expect(events).toEqual([{
      type: 'outcome',
      envelope: {
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: 'completed through the tool result fallback',
          data: { red: true },
        },
      },
    }]);
  });

  test('uses the latest StructuredOutput input when Claude corrects a rejected schema attempt', () => {
    const parser = createClaudeCliAdapter().createEventParser();
    const invalid = { schemaVersion: '1', type: 'completed' };
    const corrected = {
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'corrected output', dataJson: '{}', commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    };
    const assistant = (input: unknown) => JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{
        type: 'tool_use', name: 'StructuredOutput', input,
      }] },
    });
    const events = parser.push(Buffer.from(
      `${assistant(invalid)}\n${assistant(corrected)}\n${JSON.stringify({
        type: 'result', subtype: 'success', is_error: false,
        terminal_reason: 'completed', session_id: sessionId, result: '',
      })}\n`,
    ));
    expect(events).toEqual([{
      type: 'outcome',
      envelope: {
        schemaVersion: '1', type: 'completed',
        output: { summary: 'corrected output', data: {} },
      },
    }]);
  });

  test('rejects duplicate terminal results and protocol events after a terminal result', () => {
    const terminal = `${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      session_id: sessionId,
      result: 'done',
    })}\n`;

    const duplicate = createClaudeCliAdapter().createEventParser();
    duplicate.push(Buffer.from(terminal));
    expect(() => duplicate.push(Buffer.from(terminal))).toThrow(/duplicate|terminal|protocol/i);

    const afterTerminal = createClaudeCliAdapter().createEventParser();
    afterTerminal.push(Buffer.from(terminal));
    expect(() => afterTerminal.push(Buffer.from(`${JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'too late' }],
      },
    })}\n`))).toThrow(/after|terminal|protocol/i);
  });

  test.each([
    {
      name: 'in the same chunk',
      push(parser: ReturnType<ReturnType<typeof createClaudeCliAdapter>['createEventParser']>) {
        return parser.push(Buffer.from(
          `${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            terminal_reason: 'completed',
            session_id: sessionId,
            structured_output: {
              schemaVersion: '1',
              type: 'completed',
              completed: {
                summary: 'housekeeping accepted',
                dataJson: '{}',
                commitProposalJson: null,
              },
              collaborationRequested: null,
              waitingForUser: null,
              failed: null,
              cancelled: null,
            },
          })}\r\n\u001b[?2004l\r\n \t\r\n`,
        ));
      },
    },
    {
      name: 'in the next chunk',
      push(parser: ReturnType<ReturnType<typeof createClaudeCliAdapter>['createEventParser']>) {
        const events = parser.push(Buffer.from(`${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          terminal_reason: 'completed',
          session_id: sessionId,
          structured_output: {
            schemaVersion: '1',
            type: 'completed',
            completed: {
              summary: 'housekeeping accepted',
              dataJson: '{}',
              commitProposalJson: null,
            },
            collaborationRequested: null,
            waitingForUser: null,
            failed: null,
            cancelled: null,
          },
        })}\r\n`));
        return [
          ...events,
          ...parser.push(Buffer.from('\u001b[?2004l\r\n \t\r\n')),
        ];
      },
    },
  ])('accepts pure PTY housekeeping after a terminal result $name', ({ push }) => {
    const parser = createClaudeCliAdapter().createEventParser();
    const events = [
      ...push(parser),
      ...parser.finish({
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      }),
    ];

    expect(events.filter(({ type }) => type === 'outcome')).toEqual([{
      type: 'outcome',
      envelope: {
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: 'housekeeping accepted',
          data: {},
        },
      },
    }]);
    expect(events.at(-1)).toEqual({
      type: 'process_exited',
      process: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
      },
    });
  });

  test('rejects duplicate business outcomes even when only one result record is terminal', () => {
    const parser = createClaudeCliAdapter().createEventParser();
    const first = {
      schemaVersion: '1',
      type: 'completed',
      output: { summary: 'first', data: {} },
    };
    parser.pushOutcome(first);
    expect(() => parser.pushOutcome({
      ...first,
      output: { summary: 'second', data: {} },
    })).toThrow(/duplicate|outcome|terminal|protocol/i);
  });

  test('enforces logical-line and total-buffer limits across chunks', () => {
    const lineLimited = createClaudeCliAdapter().createEventParser({
      maxLineBytes: 16,
      maxBufferedBytes: 64,
    });
    expect(() => {
      lineLimited.push(Buffer.from('{"type":"assist'));
      lineLimited.push(Buffer.from('ant","padding":"too-long"}'));
    }).toThrow(/line|buffer|limit/i);

    const bufferLimited = createClaudeCliAdapter().createEventParser({
      maxLineBytes: 64,
      maxBufferedBytes: 16,
    });
    expect(() => {
      bufferLimited.push(Buffer.from('123456789'));
      bufferLimited.push(Buffer.from('123456789'));
    }).toThrow(/buffer|limit/i);
  });
});
