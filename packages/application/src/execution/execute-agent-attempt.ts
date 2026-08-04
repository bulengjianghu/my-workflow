import type { NodeOutcome } from '@my-workflow/contracts';

import { normalizeAttemptOutcome } from './outcome-normalization.js';
import {
  assemblePrompt,
  selectSessionPrompt,
} from '../prompt/prompt-assembler.js';

interface ProcessResult {
  readonly type?: 'spawn_failed';
  readonly errorCode?: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

type PromptInput = Parameters<typeof assemblePrompt>[0] & {
  readonly criticalConstraints: NonNullable<
    Parameters<typeof assemblePrompt>[0]['criticalConstraints']
  >;
};

interface StoredSession {
  readonly runId: string;
  readonly executorId: string;
  readonly generation: number;
  readonly basePromptHash?: string;
  readonly baseIdentityHash?: string;
  readonly contextManifestHash: string;
  readonly lastSeenRecordSequence: number;
  readonly lastSeenHead: string;
  readonly sessionRef: { readonly id: string; readonly opaqueRef: string };
}

interface AttemptCommand {
  readonly runId: string;
  readonly executorId: string;
  readonly generation: number;
  readonly config: {
    readonly executable: string;
    readonly model: string;
    readonly timeoutMs: number;
  };
  readonly environment: Readonly<Record<string, string>>;
  readonly prompt:
    | PromptInput
    | {
        readonly full: PromptInput;
        readonly resumeDelta?: PromptInput;
        readonly provenAdvanceFromHead?: string;
      };
}

interface ParserEvent {
  readonly type: string;
  readonly text?: string;
  readonly sessionRef?: { readonly id: string; readonly opaqueRef: string };
  readonly envelope?: unknown;
}

interface AttemptDependencies {
  readonly sessionStore: {
    getSession(runId: string, executorId: string): Promise<unknown>;
    saveSession(input: unknown): Promise<void>;
  };
  readonly adapter: {
    buildStartSpec(input: {
      readonly config: AttemptCommand['config'];
      readonly prompt: ReturnType<typeof assemblePrompt>;
      readonly worktreeRealpath: string;
      readonly environment: Readonly<Record<string, string>>;
      readonly structuredOutcome?: {
        readonly schemaPath: string;
        readonly outcomePath: string;
      };
    }): unknown;
    buildResumeSpec(
      session: { readonly id: string; readonly opaqueRef: string },
      input: {
        readonly config: AttemptCommand['config'];
        readonly prompt: ReturnType<typeof assemblePrompt>;
        readonly worktreeRealpath: string;
        readonly environment: Readonly<Record<string, string>>;
        readonly structuredOutcome?: {
          readonly schemaPath: string;
          readonly outcomePath: string;
        };
      },
    ): unknown;
    createEventParser(): {
      push(chunk: Buffer): readonly ParserEvent[];
      pushOutcome(envelope: unknown): readonly ParserEvent[];
      finish(process: ProcessResult): readonly ParserEvent[];
    };
  };
  readonly supervisor: (
    spec: unknown,
    options: {
      readonly onEvent: (event: {
        readonly type: 'stdout' | 'stderr';
        readonly text: string;
      }) => void;
      readonly onStdout: (chunk: Buffer) => void;
      readonly onOutcome: (envelope: unknown) => void;
    },
  ) => Promise<ProcessResult>;
  readonly structuredOutcomeChannel?: {
    prepare?(): Promise<{
      readonly schemaPath: string;
      readonly outcomePath: string;
    }>;
    readOne(): Promise<unknown>;
    discard?(): Promise<void>;
  };
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const sessionRef = Reflect.get(value, 'sessionRef');
  return typeof Reflect.get(value, 'runId') === 'string'
    && typeof Reflect.get(value, 'executorId') === 'string'
    && typeof Reflect.get(value, 'generation') === 'number'
    && (
      typeof Reflect.get(value, 'baseIdentityHash') === 'string'
      || typeof Reflect.get(value, 'basePromptHash') === 'string'
    )
    && typeof Reflect.get(value, 'contextManifestHash') === 'string'
    && typeof Reflect.get(value, 'lastSeenRecordSequence') === 'number'
    && typeof Reflect.get(value, 'lastSeenHead') === 'string'
    && typeof sessionRef === 'object'
    && sessionRef !== null
    && typeof Reflect.get(sessionRef, 'id') === 'string'
    && typeof Reflect.get(sessionRef, 'opaqueRef') === 'string';
}

export async function executeAgentAttempt(
  dependencies: AttemptDependencies,
  command: AttemptCommand,
): Promise<{
  readonly outcome: NodeOutcome;
  readonly process: ProcessResult;
  readonly events: readonly ParserEvent[];
}> {
  const promptPair = 'full' in command.prompt
    ? command.prompt
    : { full: command.prompt };
  const full = assemblePrompt(promptPair.full);
  const resumeDelta = promptPair.resumeDelta === undefined
    ? undefined
    : assemblePrompt(promptPair.resumeDelta);
  const stored = await dependencies.sessionStore.getSession(
    command.runId,
    command.executorId,
  );
  const session = isStoredSession(stored) ? stored : undefined;
  const canResume = session !== undefined
    && resumeDelta !== undefined
    && selectSessionPrompt({
      session,
      current: {
        generation: command.generation,
        basePromptHash: full.promptHash,
        baseIdentityHash: full.baseIdentityHash,
        contextManifestHash: full.contextManifestHash,
        fromRecordSequence: resumeDelta.fromRecordSequence!,
        head: promptPair.full.criticalConstraints.currentHead,
        ...(!('provenAdvanceFromHead' in promptPair)
          || promptPair.provenAdvanceFromHead === undefined
          ? {}
          : { provenAdvanceFromHead: promptPair.provenAdvanceFromHead }),
      },
      full,
      resumeDelta,
    }) === resumeDelta;
  const prompt = canResume ? resumeDelta : full;
  const structuredOutcome = await dependencies.structuredOutcomeChannel?.prepare?.();
  const launchInput = {
    config: command.config,
    prompt,
    worktreeRealpath: promptPair.full.criticalConstraints.worktreeRealpath,
    environment: command.environment,
    ...(structuredOutcome === undefined ? {} : { structuredOutcome }),
  };
  const launchSpec = canResume
    ? dependencies.adapter.buildResumeSpec(session.sessionRef, launchInput)
    : dependencies.adapter.buildStartSpec(launchInput);
  const parser = dependencies.adapter.createEventParser();
  const events: ParserEvent[] = [];
  const outcomeEnvelopes: unknown[] = [];
  const protocolErrors: string[] = [];
  let discoveredSession:
    | { readonly id: string; readonly opaqueRef: string }
    | undefined;

  const consume = (next: readonly ParserEvent[]) => {
    events.push(...next);
    for (const event of next) {
      if (event.type === 'session_discovered') discoveredSession = event.sessionRef;
      if (event.type === 'outcome') outcomeEnvelopes.push(event.envelope);
    }
  };
  const consumeStdout = (chunk: Buffer) => {
    try {
      consume(parser.push(chunk));
    } catch (error) {
      protocolErrors.push(error instanceof Error ? error.message : String(error));
    }
  };
  const consumeOutcome = (envelope: unknown) => {
    try {
      consume(parser.pushOutcome(envelope));
    } catch (error) {
      protocolErrors.push(error instanceof Error ? error.message : String(error));
    }
  };

  let process: ProcessResult;
  try {
    process = await dependencies.supervisor(launchSpec, {
      onEvent(event) {
        if (event.type === 'stdout') consumeStdout(Buffer.from(event.text));
      },
      onStdout: consumeStdout,
      onOutcome: consumeOutcome,
    });
  } catch (error) {
    await dependencies.structuredOutcomeChannel?.discard?.();
    throw error;
  }
  if (dependencies.structuredOutcomeChannel !== undefined) {
    try {
      consumeOutcome(await dependencies.structuredOutcomeChannel.readOne());
    } catch (error) {
      protocolErrors.push(error instanceof Error ? error.message : String(error));
    } finally {
      await dependencies.structuredOutcomeChannel.discard?.();
    }
  }
  try {
    consume(parser.finish(process));
  } catch (error) {
    protocolErrors.push(error instanceof Error ? error.message : String(error));
  }

  const effectiveSessionRef = discoveredSession ?? session?.sessionRef;
  if (effectiveSessionRef !== undefined) {
    await dependencies.sessionStore.saveSession({
      commandId: `session:${command.runId}:${command.executorId}:${command.generation}:${prompt.toRecordSequence}`,
      expectedGeneration: session?.generation ?? command.generation - 1,
      session: {
        runId: command.runId,
        executorId: command.executorId,
        generation: command.generation,
        sessionRef: effectiveSessionRef,
        basePromptHash: full.promptHash,
        baseIdentityHash: full.baseIdentityHash,
        contextManifestHash: full.contextManifestHash,
        lastSeenRecordSequence: prompt.toRecordSequence,
        lastSeenHead: promptPair.full.criticalConstraints.currentHead,
      },
    });
  }

  return {
    outcome: normalizeAttemptOutcome({
      process,
      outcomeEnvelopes,
      protocolErrors,
      diagnostics: events.flatMap((event) =>
        (event.type === 'assistant_output' || event.type === 'stderr')
        && typeof event.text === 'string'
          ? [event.text]
          : []),
    }),
    process,
    events,
  };
}
