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
  readonly structuredOutcome?: {
    readonly schemaPath: string;
    readonly outcomePath: string;
  };
}

interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

interface ExecutionEvent {
  readonly type: 'session_discovered' | 'assistant_output' | 'outcome' | 'process_exited';
  readonly sessionRef?: { readonly id: string; readonly opaqueRef: string };
  readonly text?: string;
  readonly envelope?: unknown;
  readonly process?: ProcessResult;
}

function parser(options: {
  readonly maxLineBytes: number;
  readonly maxBufferedBytes: number;
} = {
  maxLineBytes: 1024 * 1024,
  maxBufferedBytes: 2 * 1024 * 1024,
}) {
  let pending = Buffer.alloc(0);
  let controlTerminal = false;
  let finished = false;
  const parseLine = (line: string): ExecutionEvent[] => {
    if (line.trim().length === 0) return [];
    const record = JSON.parse(line) as Record<string, unknown>;
    if (record.type === 'thread.started' && typeof record.thread_id === 'string') {
      return [{
        type: 'session_discovered',
        sessionRef: { id: 'session:codex', opaqueRef: record.thread_id },
      }];
    }
    if (
      record.type === 'item.completed'
      && typeof record.item === 'object'
      && record.item !== null
      && Reflect.get(record.item, 'type') === 'agent_message'
      && typeof Reflect.get(record.item, 'text') === 'string'
    ) {
      const text = Reflect.get(record.item, 'text') as string;
      return [{ type: 'assistant_output', text }];
    }
    if (record.type === 'turn.completed') {
      if (controlTerminal) throw new Error('duplicate terminal protocol event');
      controlTerminal = true;
      return [];
    }
    return [];
  };
  return {
    push(chunk: Buffer): ExecutionEvent[] {
      if (controlTerminal) throw new Error('control event received after terminal outcome');
      pending = Buffer.concat([pending, chunk]);
      if (pending.byteLength > options.maxBufferedBytes) {
        throw new Error('Codex parser buffer limit exceeded');
      }
      const events: ExecutionEvent[] = [];
      let newline = pending.indexOf(0x0a);
      while (newline >= 0) {
        const line = pending.subarray(0, newline);
        if (line.byteLength > options.maxLineBytes) {
          throw new Error('Codex JSONL line limit exceeded');
        }
        pending = pending.subarray(newline + 1);
        events.push(...parseLine(line.toString('utf8')));
        newline = pending.indexOf(0x0a);
      }
      if (pending.byteLength > options.maxLineBytes) {
        throw new Error('Codex JSONL line limit exceeded');
      }
      return events;
    },
    pushOutcome(envelope: unknown): ExecutionEvent[] {
      if (finished) throw new Error('outcome received after process completion');
      return [{ type: 'outcome', envelope }];
    },
    pushControl(record: Record<string, unknown>): ExecutionEvent[] {
      if (record.type !== 'turn.completed') return [];
      if (controlTerminal) throw new Error('duplicate terminal protocol event');
      controlTerminal = true;
      return [];
    },
    finish(process: ProcessResult): ExecutionEvent[] {
      if (finished) throw new Error('parser already finished');
      finished = true;
      const events = pending.length === 0 ? [] : parseLine(pending.toString('utf8'));
      pending = Buffer.alloc(0);
      return [...events, { type: 'process_exited' as const, process }];
    },
  };
}

export function createCodexCliAdapter(dependencies?: {
  readonly runProbe: (spec: {
    readonly executable: string;
    readonly args: string[];
  }) => Promise<ProbeResult>;
}) {
  return {
    kind: 'codex' as const,
    async probe(config: { readonly executable: string }) {
      const runProbe = dependencies?.runProbe;
      if (runProbe === undefined) {
        throw new Error('probe runner is required');
      }
      const version = await runProbe({ executable: config.executable, args: ['--version'] });
      if (version.exitCode !== 0) throw new Error('Codex executable probe failed');
      const match = version.stdout.match(/codex-cli\s+([0-9.]+)/u);
      if (match?.[1] === undefined) throw new Error('unsupported Codex version output');
      const auth = await runProbe({
        executable: config.executable,
        args: ['login', 'status'],
      });
      return {
        executable: true,
        cliVersion: match[1],
        authenticated: auth.exitCode === 0 && /Logged in/iu.test(`${auth.stdout}${auth.stderr}`),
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
      const args = [
        '-a',
        'never',
        '-s',
        'workspace-write',
        '-C',
        input.worktreeRealpath,
        'exec',
        '-m',
        input.config.model,
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        ...(input.structuredOutcome === undefined
          ? []
          : [
              '--output-schema',
              input.structuredOutcome.schemaPath,
              '--output-last-message',
              input.structuredOutcome.outcomePath,
            ]),
        '-',
      ];
      return {
        executable: input.config.executable,
        args,
        cwd: input.worktreeRealpath,
        env: { ...input.environment },
        stdin: input.prompt.text,
        transport: 'pipe' as const,
        timeoutMs: input.config.timeoutMs,
        redactedCommandPreview: [input.config.executable, ...args],
      };
    },
    buildResumeSpec(
      session: { readonly opaqueRef: string },
      input: LaunchInput,
    ) {
      const args = [
        'exec',
        'resume',
        '-c',
        'sandbox_mode="workspace-write"',
        '-c',
        'approval_policy="never"',
        '-m',
        input.config.model,
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        ...(input.structuredOutcome === undefined
          ? []
          : [
              '--output-schema',
              input.structuredOutcome.schemaPath,
              '--output-last-message',
              input.structuredOutcome.outcomePath,
            ]),
        session.opaqueRef,
        '-',
      ];
      return {
        executable: input.config.executable,
        args,
        cwd: input.worktreeRealpath,
        env: { ...input.environment },
        stdin: input.prompt.text,
        transport: 'pipe' as const,
        timeoutMs: input.config.timeoutMs,
        redactedCommandPreview: [input.config.executable, ...args],
      };
    },
    createEventParser: parser,
  };
}
