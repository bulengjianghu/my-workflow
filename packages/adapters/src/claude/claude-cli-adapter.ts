import { randomUUID } from 'node:crypto';

import {
  NODE_OUTCOME_WIRE_JSON_SCHEMA,
  projectNodeOutcomeWire,
} from '../codex/file-structured-outcome-channel.js';

interface ProbeResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface LaunchInput {
  readonly config: {
    readonly executable: string;
    readonly model: string;
    readonly timeoutMs: number;
  };
  readonly prompt: {
    readonly text: string;
  };
  readonly worktreeRealpath: string;
  readonly environment: Readonly<Record<string, string>>;
}

interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

interface ExecutionEvent {
  readonly type:
    | 'session_discovered'
    | 'assistant_output'
    | 'outcome'
    | 'stderr'
    | 'process_exited';
  readonly sessionRef?: { readonly id: string; readonly opaqueRef: string };
  readonly text?: string;
  readonly envelope?: unknown;
  readonly process?: ProcessResult;
}

const claudeNodeOutcomeWireSchema = {
  ...NODE_OUTCOME_WIRE_JSON_SCHEMA,
};
Reflect.deleteProperty(claudeNodeOutcomeWireSchema, '$schema');
const CLAUDE_NODE_OUTCOME_WIRE_JSON = JSON.stringify(
  claudeNodeOutcomeWireSchema,
);

const fixedArguments = (model: string): string[] => [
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
  model,
  '--json-schema',
  CLAUDE_NODE_OUTCOME_WIRE_JSON,
];

const redactedFixedArguments = (model: string): string[] => [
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
  model,
  '--json-schema',
  '[node-outcome-wire-schema]',
];

const terminalControlPattern = new RegExp(
  `${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`,
  'gu',
);

function eventParser(options: {
  readonly maxLineBytes: number;
  readonly maxBufferedBytes: number;
} = {
  maxLineBytes: 1024 * 1024,
  maxBufferedBytes: 2 * 1024 * 1024,
}) {
  let pending = Buffer.alloc(0);
  let terminalResult = false;
  let outcomeSeen = false;
  let structuredOutputToolInput: unknown;
  let finished = false;

  const parseLine = (input: Buffer): ExecutionEvent[] => {
    const line = input.toString('utf8')
      .replaceAll('\r', '')
      .replace(terminalControlPattern, '')
      .trim();
    if (line.length === 0) return [];
    if (terminalResult) {
      throw new Error('protocol event received after terminal result');
    }

    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [{ type: 'stderr', text: line }];
    }

    if (
      record.type === 'system'
      && record.subtype === 'init'
      && typeof record.session_id === 'string'
    ) {
      return [{
        type: 'session_discovered',
        sessionRef: { id: 'session:claude', opaqueRef: record.session_id },
      }];
    }
    if (record.type === 'assistant') {
      const message = record.message;
      const content = (
        typeof message === 'object'
        && message !== null
        && Array.isArray(Reflect.get(message, 'content'))
      ) ? Reflect.get(message, 'content') as unknown[] : [];
      return content.flatMap((item): ExecutionEvent[] => {
        if (typeof item !== 'object' || item === null) return [];
        if (
          Reflect.get(item, 'type') === 'tool_use'
          && Reflect.get(item, 'name') === 'StructuredOutput'
        ) {
          // Claude may retry StructuredOutput after the tool rejects an invalid
          // first schema attempt. The terminal result belongs to the latest
          // accepted attempt, so retain the newest input instead of treating a
          // self-correction as two business outcomes.
          structuredOutputToolInput = Reflect.get(item, 'input');
          return [];
        }
        return Reflect.get(item, 'type') === 'text'
          && typeof Reflect.get(item, 'text') === 'string'
          ? [{ type: 'assistant_output', text: Reflect.get(item, 'text') as string }]
          : [];
      });
    }
    if (record.type === 'result') {
      terminalResult = true;
      const structuredOutput = record.structured_output
        ?? (record.is_error === false ? structuredOutputToolInput : undefined);
      if (structuredOutput === undefined) return [];
      if (outcomeSeen) throw new Error('duplicate business outcome');
      outcomeSeen = true;
      return [{
        type: 'outcome',
        envelope: projectNodeOutcomeWire(structuredOutput),
      }];
    }
    return [];
  };

  return {
    push(chunk: Buffer): ExecutionEvent[] {
      if (finished) throw new Error('protocol event received after process completion');
      pending = Buffer.concat([pending, chunk]);
      if (pending.byteLength > options.maxBufferedBytes) {
        throw new Error('Claude parser buffer limit exceeded');
      }
      const events: ExecutionEvent[] = [];
      let newline = pending.indexOf(0x0a);
      while (newline >= 0) {
        const line = pending.subarray(0, newline);
        if (line.byteLength > options.maxLineBytes) {
          throw new Error('Claude stream-json line limit exceeded');
        }
        pending = pending.subarray(newline + 1);
        events.push(...parseLine(line));
        newline = pending.indexOf(0x0a);
      }
      if (pending.byteLength > options.maxLineBytes) {
        throw new Error('Claude stream-json line limit exceeded');
      }
      return events;
    },
    pushOutcome(envelope: unknown): ExecutionEvent[] {
      if (finished) throw new Error('outcome received after process completion');
      if (outcomeSeen) throw new Error('duplicate business outcome');
      outcomeSeen = true;
      return [{ type: 'outcome', envelope }];
    },
    finish(process: ProcessResult): ExecutionEvent[] {
      if (finished) throw new Error('parser already finished');
      finished = true;
      const events = pending.length === 0 ? [] : parseLine(pending);
      pending = Buffer.alloc(0);
      return [...events, { type: 'process_exited', process }];
    },
  };
}

export function createClaudeCliAdapter(dependencies?: {
  readonly createSessionId?: () => string;
  readonly runProbe?: (spec: {
    readonly executable: string;
    readonly args: string[];
  }) => Promise<ProbeResult>;
}) {
  const createSessionId = dependencies?.createSessionId ?? randomUUID;
  return {
    kind: 'claude_code' as const,
    async probe(config: { readonly executable: string }) {
      const runProbe = dependencies?.runProbe;
      if (runProbe === undefined) throw new Error('probe runner is required');
      const version = await runProbe({
        executable: config.executable,
        args: ['--version'],
      });
      if (version.exitCode !== 0) throw new Error('Claude executable probe failed');
      const match = version.stdout.match(/^(\d+\.\d+\.\d+)\s+\(Claude Code\)/u);
      if (match?.[1] === undefined) throw new Error('unsupported Claude version output');
      const auth = await runProbe({
        executable: config.executable,
        args: ['auth', 'status'],
      });
      let authenticated = false;
      try {
        authenticated = auth.exitCode === 0
          && Reflect.get(JSON.parse(auth.stdout) as object, 'loggedIn') === true;
      } catch {
        authenticated = false;
      }
      return {
        executable: true,
        cliVersion: match[1],
        authenticated,
        structuredOutput: true,
        sessionStart: true,
        sessionResume: true,
        readOnlyStart: true,
        readOnlyResume: true,
        workspaceWriterStart: true,
        workspaceWriterResume: true,
        resumePreservesToolProfile: true,
        processGroupCancellation: true,
      };
    },
    buildStartSpec(input: LaunchInput) {
      const sessionId = createSessionId();
      const args = [...fixedArguments(input.config.model), '--session-id', sessionId];
      return {
        executable: input.config.executable,
        args,
        cwd: input.worktreeRealpath,
        env: { ...input.environment },
        stdin: input.prompt.text,
        transport: 'claude_pty' as const,
        timeoutMs: input.config.timeoutMs,
        redactedCommandPreview: [
          input.config.executable,
          ...redactedFixedArguments(input.config.model),
          '--session-id',
          '[session-ref]',
        ],
      };
    },
    buildResumeSpec(
      session: { readonly opaqueRef: string },
      input: LaunchInput,
    ) {
      const args = [
        ...fixedArguments(input.config.model),
        '--resume',
        session.opaqueRef,
      ];
      return {
        executable: input.config.executable,
        args,
        cwd: input.worktreeRealpath,
        env: { ...input.environment },
        stdin: input.prompt.text,
        transport: 'claude_pty' as const,
        timeoutMs: input.config.timeoutMs,
        redactedCommandPreview: [
          input.config.executable,
          ...redactedFixedArguments(input.config.model),
          '--resume',
          '[session-ref]',
        ],
      };
    },
    createEventParser: eventParser,
  };
}
