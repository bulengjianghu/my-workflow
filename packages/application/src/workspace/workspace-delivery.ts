import type {
  CommitProposal,
  GateResult,
} from '@my-workflow/contracts';
import { legacyGateResultSchema } from '@my-workflow/contracts';

interface WorkspaceChange {
  readonly kind: string;
  readonly path: string;
  readonly oldPath?: string;
}

interface BoundaryCommand {
  readonly kind: 'checkpoint' | 'collaboration_delivery' | 'delivery';
  readonly startHead: string;
  readonly writeScope: readonly string[];
  readonly proposal?: CommitProposal;
  readonly ownership: {
    readonly runId: string;
    readonly activationId: string;
    readonly effectId: string;
  };
}

function globMatches(pattern: string, path: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
  const expression = escaped
    .replace(/\*\*/gu, '__MY_WORKFLOW_DOUBLE_STAR__')
    .replace(/\*/gu, '[^/]*')
    .replace(/__MY_WORKFLOW_DOUBLE_STAR__/gu, '.*');
  return new RegExp(`^${expression}$`, 'u').test(path);
}

function changedPaths(changes: readonly WorkspaceChange[]): string[] {
  return [...new Set(changes.flatMap(({ path, oldPath }) =>
    oldPath === undefined ? [path] : [oldPath, path]))].sort();
}

function withoutProtectedTrailers(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  const filtered = body
    .split(/\r?\n/u)
    .filter((line) => !/^My-Workflow-(?:Run|Activation|Effect):/iu.test(line.trim()))
    .join('\n')
    .trim();
  return filtered.length === 0 ? undefined : filtered;
}

function validatedSubject(subject: string): string {
  if (
    /[\r\n]/u.test(subject)
    || /^My-Workflow-(?:Run|Activation|Effect):/iu.test(subject.trim())
  ) {
    throw new Error('commit subject cannot contain protected metadata');
  }
  return subject;
}

export async function deliverWorkspaceBoundary(
  dependencies: {
    readonly workspace: {
      inspect(): Promise<{
        readonly head: string;
        readonly staged: boolean;
        readonly changes: readonly WorkspaceChange[];
      }>;
      createCommit(input: {
        readonly message: string;
        readonly expectedParent: string;
        readonly expectedPaths: readonly string[];
      }): Promise<string>;
    };
  },
  command: BoundaryCommand,
): Promise<{ readonly commit: string; readonly changed: boolean }> {
  const status = await dependencies.workspace.inspect();
  if (status.staged) throw new Error('staged changes are not allowed');
  if (status.head !== command.startHead) throw new Error('workspace HEAD drift detected');
  const paths = changedPaths(status.changes);
  if (paths.length === 0) {
    return { commit: status.head, changed: false };
  }
  if (
    paths.some((path) =>
      !command.writeScope.some((pattern) => globMatches(pattern, path)))
  ) {
    throw new Error('changed path is outside the frozen write scope allowlist');
  }
  if (command.kind === 'delivery') {
    if (command.proposal === undefined) throw new Error('delivery proposal is required');
    const expected = [...new Set(command.proposal.expectedPaths)].sort();
    if (JSON.stringify(expected) !== JSON.stringify(paths)) {
      throw new Error('commit proposal path set does not match the real diff');
    }
  }
  const subject = validatedSubject(
    command.proposal?.subject ?? `my-workflow ${command.kind.replace('_', ' ')}`,
  );
  const body = withoutProtectedTrailers(command.proposal?.body);
  const message = [
    subject,
    body,
    `My-Workflow-Run: ${command.ownership.runId}`,
    `My-Workflow-Activation: ${command.ownership.activationId}`,
    `My-Workflow-Effect: ${command.ownership.effectId}`,
  ].filter((value): value is string => value !== undefined && value.length > 0)
    .join('\n\n');
  const commit = await dependencies.workspace.createCommit({
    message,
    expectedParent: command.startHead,
    expectedPaths: paths,
  });
  return { commit, changed: true };
}

export async function executeGate(
  dependencies: {
    readonly gateExecution: {
      execute(input: Readonly<Record<string, unknown>>): Promise<GateResult>;
    };
    readonly onPassed: () => void;
  },
  command: {
    readonly gate: Readonly<Record<string, unknown>>;
    readonly commit: string;
    readonly currentHead: string;
    readonly definitionContentHash: string;
    readonly effectId: string;
  },
): Promise<GateResult> {
  if (!/^[0-9a-f]{40}$/u.test(command.commit)) {
    throw new Error('gate commit must be a full 40-character SHA');
  }
  const rawResult = await dependencies.gateExecution.execute({
    gate: command.gate,
    commit: command.commit,
    definitionContentHash: command.definitionContentHash,
    effectId: command.effectId,
    useValidationWorktree: command.commit !== command.currentHead,
  });
  const result = legacyGateResultSchema.parse(rawResult);
  if (
    result.gateId !== command.gate.id
    || result.effectId !== command.effectId
    || result.definitionContentHash !== command.definitionContentHash
    || result.commit !== command.commit
  ) {
    throw new Error('GateResult identity does not match the requested gate effect');
  }
  if (
    result.status === 'passed'
    && (
      result.exitCode === null
      || !(command.gate.acceptedExitCodes as readonly number[]).includes(result.exitCode)
      || result.signal !== null
      || result.timedOut
    )
  ) {
    throw new Error('passed GateResult conflicts with process facts or evidence');
  }
  if (result.status === 'passed') dependencies.onPassed();
  return result;
}
