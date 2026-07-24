import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, test } from 'vitest';

import {
  createClaudeCliAdapter,
  createCodexCliAdapter,
  FileStructuredOutcomeChannel,
  superviseProcess,
} from '../../../packages/adapters/src/index.js';
import {
  assemblePrompt,
  executeAgentAttempt,
} from '../../../packages/application/src/index.js';
import {
  commandPath,
  minimalEnvironment,
} from '../_helpers/process.js';

const execFileAsync = promisify(execFile);
const proxyUrl = 'http://127.0.0.1:7897';
const hash = (character: string): string => `sha256:${character.repeat(64)}`;

interface StoredSession {
  readonly runId: string;
  readonly executorId: string;
  readonly generation: number;
  readonly sessionRef: { readonly id: string; readonly opaqueRef: string };
  readonly basePromptHash: string;
  readonly contextManifestHash: string;
  readonly lastSeenRecordSequence: number;
  readonly lastSeenHead: string;
}

interface SessionFile {
  readonly sessions: Readonly<Record<string, StoredSession>>;
  readonly writes: readonly {
    readonly commandId: string;
    readonly session: StoredSession;
  }[];
}

class PersistentSessionStore {
  constructor(private readonly path: string) {}

  private async load(): Promise<SessionFile> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as SessionFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { sessions: {}, writes: [] };
    }
  }

  async getSession(runId: string, executorId: string): Promise<StoredSession | undefined> {
    return (await this.load()).sessions[`${runId}:${executorId}`];
  }

  async saveSession(input: {
    readonly commandId: string;
    readonly session: StoredSession;
  }): Promise<void> {
    const current = await this.load();
    await writeFile(this.path, JSON.stringify({
      sessions: {
        ...current.sessions,
        [`${input.session.runId}:${input.session.executorId}`]: input.session,
      },
      writes: [...current.writes, input],
    }), 'utf8');
  }

  async facts(): Promise<SessionFile> {
    return await this.load();
  }
}

function assertProxyListening(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: 7897 });
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error('required local proxy 127.0.0.1:7897 is not listening'));
    }, 2_000);
    socket.once('connect', () => {
      clearTimeout(timeout);
      socket.destroy();
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timeout);
      reject(new Error(
        `required local proxy 127.0.0.1:7897 is not listening: ${error.message}`,
      ));
    });
  });
}

async function createGitWorkspace(): Promise<{
  readonly directory: string;
  readonly firstHead: string;
  advanceHead(): Promise<string>;
}> {
  const directory = await mkdtemp(join(tmpdir(), 'm2-dual-model-'));
  await execFileAsync('git', ['init', '--quiet'], { cwd: directory });
  await execFileAsync('git', ['config', 'user.name', 'M2 Capability'], { cwd: directory });
  await execFileAsync('git', ['config', 'user.email', 'm2@example.invalid'], { cwd: directory });
  await writeFile(join(directory, 'state.txt'), 'round=0\n', 'utf8');
  await execFileAsync('git', ['add', 'state.txt'], { cwd: directory });
  await execFileAsync('git', ['commit', '--quiet', '-m', 'initial'], { cwd: directory });
  const firstHead = (await execFileAsync('git', ['rev-parse', 'HEAD'], {
    cwd: directory,
  })).stdout.trim();
  return {
    directory,
    firstHead,
    async advanceHead() {
      await writeFile(join(directory, 'state.txt'), 'round=2\n', 'utf8');
      await execFileAsync('git', ['add', 'state.txt'], { cwd: directory });
      await execFileAsync('git', ['commit', '--quiet', '-m', 'collaboration round two'], {
        cwd: directory,
      });
      return (await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: directory,
      })).stdout.trim();
    },
  };
}

const contextManifest = [{ id: 'approved-context', hash: hash('c') }];

function fullPrompt(input: {
  readonly currentHead: string;
  readonly directory: string;
  readonly role: string;
  readonly task: string;
  readonly collaboration: string;
  readonly sequence: number;
}) {
  return {
    mode: 'full' as const,
    criticalConstraints: {
      role: input.role,
      writeScope: ['state.txt'],
      currentTask: input.task,
      worktreeRealpath: input.directory,
      currentHead: input.currentHead,
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
    },
    sections: {
      runInput: 'M2_DUAL_MODEL=true',
      context: 'APPROVED_CONTEXT=full immutable collaboration history',
      predecessorOutput: 'PREDECESSOR=ready',
      collaborationInput: input.collaboration,
    },
    contextManifest,
    toRecordSequence: input.sequence,
  };
}

function resumePrompt(input: {
  readonly currentHead: string;
  readonly directory: string;
  readonly role: string;
  readonly task: string;
  readonly collaboration: string;
  readonly from: number;
  readonly to: number;
}) {
  return {
    mode: 'resume_delta' as const,
    criticalConstraints: {
      role: input.role,
      writeScope: ['state.txt'],
      currentTask: input.task,
      worktreeRealpath: input.directory,
      currentHead: input.currentHead,
      resultProtocol: { schemaVersion: '1', outcome: 'NodeOutcome' },
    },
    sections: {
      runInput: 'M2_DUAL_MODEL=true',
      context: `CONTEXT_COMPRESSED=approved-context@${hash('c')}`,
      predecessorOutput: 'PREDECESSOR=unchanged-by-hash',
      collaborationInput: input.collaboration,
    },
    contextManifest,
    fromRecordSequence: input.from,
    toRecordSequence: input.to,
  };
}

function networkEnvironment(): Record<string, string> {
  return minimalEnvironment({
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
  }) as Record<string, string>;
}

function redactedProcessDiagnostics(events: readonly {
  readonly type: string;
  readonly text?: string;
  readonly process?: unknown;
}[]): unknown[] {
  const redact = (value: string): string => value
    .replaceAll(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
      '[session-ref]',
    )
    .replaceAll(/\bBearer\s+\S+/giu, 'Bearer [credential]')
    .replaceAll(/\bsk-[A-Za-z0-9_-]+\b/gu, '[credential]')
    .replaceAll(/(https?:\/\/)[^@\s/]+:[^@\s/]+@/gu, '$1[credential]@');
  return events.flatMap((event) => {
    if (event.type === 'stderr') {
      return [{ type: event.type, text: redact(event.text ?? '') }];
    }
    if (event.type === 'process_exited') {
      return [{ type: event.type, process: event.process }];
    }
    return [];
  });
}

describe('M2 real dual-model collaboration capability', () => {
  test('uses real Codex requester and Claude collaborator with structured outcomes', async () => {
    await assertProxyListening();
    const [codex, claude] = await Promise.all([
      commandPath('codex'),
      commandPath('claude'),
    ]);
    const workspace = await createGitWorkspace();
    const store = new PersistentSessionStore(join(workspace.directory, 'sessions.json'));
    const launches: Array<{
      readonly executable: string;
      readonly args: readonly string[];
      readonly stdin: string;
      readonly transport: string;
    }> = [];
    const productionSupervisor = async (spec: unknown, options: unknown) => {
      launches.push(spec as (typeof launches)[number]);
      return await superviseProcess(
        spec as Parameters<typeof superviseProcess>[0],
        options as Parameters<typeof superviseProcess>[1],
      );
    };
    const requester = await executeAgentAttempt({
      sessionStore: store,
      adapter: createCodexCliAdapter(),
      supervisor: productionSupervisor,
      structuredOutcomeChannel: new FileStructuredOutcomeChannel({
        managedRoot: join(workspace.directory, 'codex-outcomes'),
      }),
    }, {
      runId: 'm2-real',
      executorId: 'requester:codex',
      generation: 1,
      config: { executable: codex, model: 'gpt-5.4', timeoutMs: 90_000 },
      environment: networkEnvironment(),
      prompt: fullPrompt({
        currentHead: workspace.firstHead,
        directory: workspace.directory,
        role: 'implementation requester',
        task: [
          'Do not edit files. Request one historical test collaborator.',
          'Return collaboration_requested. Set issueJson to the JSON string encoding exactly:',
          JSON.stringify({
            schemaVersion: '1',
            classification: 'implementation_defect',
            reproduction: { steps: ['Review the M2 dual-model collaboration contract'] },
            expected: 'The historical test collaborator confirms the contract.',
            actual: 'The requester requires historical test evidence before completion.',
            evidence: [],
            workspace: {
              startHead: workspace.firstHead,
              currentHead: workspace.firstHead,
            },
            progress: {
              completedParts: ['Requester analysis'],
              remainingParts: ['Historical test review'],
            },
            requestedAction: 'Review the M2 contract and return structured evidence.',
          }),
        ].join(' '),
        collaboration: 'COLLABORATION=none',
        sequence: 1,
      }),
    });

    expect(requester.outcome, JSON.stringify(requester.outcome)).toMatchObject({
      schemaVersion: '1',
      type: 'collaboration_requested',
    });

    const collaborator = await executeAgentAttempt({
      sessionStore: store,
      adapter: createClaudeCliAdapter(),
      supervisor: productionSupervisor,
    }, {
      runId: 'm2-real',
      executorId: 'collaborator:claude',
      generation: 1,
      config: { executable: claude, model: 'sonnet', timeoutMs: 90_000 },
      environment: networkEnvironment(),
      prompt: fullPrompt({
        currentHead: workspace.firstHead,
        directory: workspace.directory,
        role: 'historical test collaborator',
        task: [
          'Do not edit files and do not request further collaboration.',
          'Return completed with summary M2_CLAUDE_COLLABORATION_OK and empty data.',
        ].join(' '),
        collaboration: `REQUESTER_OUTCOME=${JSON.stringify(requester.outcome)}`,
        sequence: 2,
      }),
    });

    expect(collaborator.outcome, JSON.stringify({
      outcome: collaborator.outcome,
      diagnostics: redactedProcessDiagnostics(collaborator.events),
    })).toMatchObject({
      schemaVersion: '1',
      type: 'completed',
      output: { summary: 'M2_CLAUDE_COLLABORATION_OK' },
    });
    expect(launches.map(({ transport }) => transport)).toEqual(['pipe', 'claude_pty']);
    expect(launches[0]?.stdin).toContain('CURRENT_TASK=');
    expect(launches[1]?.stdin).toContain('REQUESTER_OUTCOME=');
    expect(launches.every(({ stdin, args }) => !args.includes(stdin))).toBe(true);

    const facts = await store.facts();
    expect(Object.keys(facts.sessions).sort()).toEqual([
      'm2-real:collaborator:claude',
      'm2-real:requester:codex',
    ]);
  }, 240_000);

  test('persists two return rounds, same-executor resume, and invalid-resume full fallback', async () => {
    const workspace = await createGitWorkspace();
    const sessionPath = join(workspace.directory, 'sessions.json');
    const launches: Array<{
      readonly args: readonly string[];
      readonly stdin: string;
      readonly transport: string;
    }> = [];
    let nativeSession = 0;
    const outcomeQueue = [
      {
        schemaVersion: '1',
        type: 'collaboration_requested',
        collaborationRequested: {
          issueJson: JSON.stringify({ targetNodeId: 'test-history', round: 1 }),
        },
      },
      {
        schemaVersion: '1',
        type: 'completed',
        completed: {
          summary: 'collaboration delivery round 1',
          dataJson: '{}',
          commitProposalJson: null,
        },
      },
      {
        schemaVersion: '1',
        type: 'collaboration_requested',
        collaborationRequested: {
          issueJson: JSON.stringify({ targetNodeId: 'test-history', round: 2 }),
        },
      },
      {
        schemaVersion: '1',
        type: 'completed',
        completed: {
          summary: 'collaboration delivery round 2',
          dataJson: '{}',
          commitProposalJson: null,
        },
      },
      {
        schemaVersion: '1',
        type: 'completed',
        completed: {
          summary: 'requester final delivery',
          dataJson: '{}',
          commitProposalJson: null,
        },
      },
    ];
    const syntheticSupervisor = async (
      spec: {
        readonly args: readonly string[];
        readonly stdin: string;
        readonly transport: string;
      },
      events: {
        readonly onStdout: (chunk: Buffer) => void;
        readonly onOutcome: (outcome: unknown) => void;
      },
    ) => {
      launches.push(spec);
      const outcome = outcomeQueue.shift();
      if (outcome === undefined) throw new Error('unexpected additional attempt');
      nativeSession += 1;
      if (spec.transport === 'claude_pty') {
        const structuredOutput = {
          completed: null,
          collaborationRequested: null,
          waitingForUser: null,
          failed: null,
          cancelled: null,
          ...outcome,
        };
        events.onStdout(Buffer.from(
          `${JSON.stringify({
            type: 'system',
            subtype: 'init',
            session_id: `019fa3c7-54f0-75e8-a819-${String(nativeSession).padStart(12, '0')}`,
          })}\n`
          + `${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            terminal_reason: 'completed',
            structured_output: structuredOutput,
          })}\n`,
        ));
      } else {
        events.onStdout(Buffer.from(`${JSON.stringify({
          type: 'thread.started',
          thread_id: `019fa3c7-54f0-75e8-a819-${String(nativeSession).padStart(12, '0')}`,
        })}\n`));
        events.onOutcome(outcome);
      }
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        cancelled: false,
        observedProcessIds: [],
        survivingProcessIds: [],
      };
    };
    const execute = async (input: {
      readonly adapter: ReturnType<
        typeof createCodexCliAdapter | typeof createClaudeCliAdapter
      >;
      readonly executorId: string;
      readonly generation: number;
      readonly prompt: {
        readonly full: ReturnType<typeof fullPrompt>;
        readonly resumeDelta?: ReturnType<typeof resumePrompt>;
      };
    }) => await executeAgentAttempt({
      // Reopen the file-backed store for every activation to prove recovery from persisted facts.
      sessionStore: new PersistentSessionStore(sessionPath),
      adapter: input.adapter,
      supervisor: syntheticSupervisor,
    }, {
      runId: 'm2-persisted',
      executorId: input.executorId,
      generation: input.generation,
      config: {
        executable: input.executorId.includes('codex') ? '/bin/codex' : '/bin/claude',
        model: input.executorId.includes('codex') ? 'gpt-5.4' : 'sonnet',
        timeoutMs: 5_000,
      },
      environment: { PATH: '/usr/bin:/bin' },
      prompt: input.prompt,
    });

    const requesterFull = fullPrompt({
      currentHead: workspace.firstHead,
      directory: workspace.directory,
      role: 'requester',
      task: 'request collaboration twice, then complete',
      collaboration: 'COLLABORATION=none',
      sequence: 1,
    });
    await execute({
      adapter: createCodexCliAdapter(),
      executorId: 'requester:codex',
      generation: 1,
      prompt: { full: requesterFull },
    });
    const collaboratorFull = fullPrompt({
      currentHead: workspace.firstHead,
      directory: workspace.directory,
      role: 'collaborator',
      task: 'deliver requested evidence',
      collaboration: 'ROUND=1 REQUEST=new',
      sequence: 2,
    });
    await execute({
      adapter: createClaudeCliAdapter({ createSessionId: () => randomUUID() }),
      executorId: 'collaborator:claude',
      generation: 1,
      prompt: { full: collaboratorFull },
    });
    await execute({
      adapter: createCodexCliAdapter(),
      executorId: 'requester:codex',
      generation: 1,
      prompt: {
        full: requesterFull,
        resumeDelta: resumePrompt({
          currentHead: workspace.firstHead,
          directory: workspace.directory,
          role: 'requester',
          task: 'request collaboration twice, then complete',
          collaboration: 'ROUND=1 DELIVERY=available NEW_FACT_SEQUENCE=2',
          from: 1,
          to: 3,
        }),
      },
    });
    await execute({
      adapter: createClaudeCliAdapter({ createSessionId: () => randomUUID() }),
      executorId: 'collaborator:claude',
      generation: 1,
      prompt: {
        full: collaboratorFull,
        resumeDelta: resumePrompt({
          currentHead: workspace.firstHead,
          directory: workspace.directory,
          role: 'collaborator',
          task: 'deliver requested evidence',
          collaboration: 'ROUND=2 REQUEST=available NEW_FACT_SEQUENCE=4',
          from: 2,
          to: 4,
        }),
      },
    });
    const secondHead = await workspace.advanceHead();
    const finalFull = fullPrompt({
      currentHead: secondHead,
      directory: workspace.directory,
      role: 'requester',
      task: 'complete after two collaboration returns',
      collaboration: 'ROUND=2 DELIVERY=available RESUME_INVALID=true',
      sequence: 5,
    });
    await execute({
      adapter: createCodexCliAdapter(),
      executorId: 'requester:codex',
      generation: 2,
      prompt: {
        full: finalFull,
        resumeDelta: resumePrompt({
          currentHead: secondHead,
          directory: workspace.directory,
          role: 'requester',
          task: 'complete after two collaboration returns',
          collaboration: 'MUST_NOT_SEND_AS_DELTA=true',
          from: 3,
          to: 5,
        }),
      },
    });

    expect(launches).toHaveLength(5);
    expect(launches[2]?.args).toContain('resume');
    expect(launches[3]?.args).toContain('--resume');
    expect(launches[2]?.stdin).toContain('CONTEXT_COMPRESSED=approved-context@');
    expect(launches[2]?.stdin).toContain('ROUND=1 DELIVERY=available');
    expect(launches[3]?.stdin).toContain('ROUND=2 REQUEST=available');
    expect(launches[4]?.args).not.toContain('resume');
    expect(launches[4]?.stdin).toBe(assemblePrompt(finalFull).text);
    expect(launches[4]?.stdin).not.toContain('MUST_NOT_SEND_AS_DELTA=true');
    expect(launches[4]?.stdin).toContain(`HEAD=${secondHead}`);

    const facts = await new PersistentSessionStore(sessionPath).facts();
    const requester = facts.sessions['m2-persisted:requester:codex'];
    const collaborator = facts.sessions['m2-persisted:collaborator:claude'];
    expect(requester).toMatchObject({
      generation: 2,
      lastSeenRecordSequence: 5,
      lastSeenHead: secondHead,
      contextManifestHash: assemblePrompt(finalFull).contextManifestHash,
    });
    expect(collaborator).toMatchObject({
      generation: 1,
      lastSeenRecordSequence: 4,
      lastSeenHead: workspace.firstHead,
    });
    expect(facts.writes).toHaveLength(5);
    expect(facts.writes.map(({ session }) => session.lastSeenRecordSequence)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });
});
