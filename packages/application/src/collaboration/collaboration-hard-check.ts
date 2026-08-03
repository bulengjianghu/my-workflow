import { collaborationIssueSchema } from '@my-workflow/contracts';

interface CollaborationAuthorization {
  readonly requesterNodeId: string;
  readonly collaboratorNodeId: string;
  readonly maxRounds: number;
  readonly onLimit: 'fail' | 'wait_for_user';
  readonly roleReviewPolicyId?: string;
}

interface HardCheckCommand {
  readonly frameId: string;
  readonly requester: {
    readonly nodeId: string;
    readonly role: 'mainline' | 'collaborator';
  };
  readonly currentNodeId: string;
  readonly authorizedTarget: CollaborationAuthorization;
  readonly requestedTargetNodeId: string;
  readonly completedMainlineNodeIds: readonly string[];
  readonly nextRound: number;
  readonly issue: unknown;
  readonly startHead: string;
  readonly writeScope: readonly string[];
}

interface WorkspaceChange {
  readonly kind: string;
  readonly path: string;
  readonly oldPath?: string;
}

interface HardCheckDependencies {
  readonly workspace: {
    inspect(): Promise<{
      readonly head: string;
      readonly staged: boolean;
      readonly changes: readonly WorkspaceChange[];
      readonly externalModification?: boolean;
      readonly sensitiveHit?: boolean;
    }>;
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

function validateStaticRequest(command: HardCheckCommand): void {
  if (
    command.requester.role !== 'mainline'
    || command.requester.nodeId !== command.currentNodeId
  ) {
    throw new Error('collaboration requester must be the current mainline activation');
  }
  if (
    command.authorizedTarget.requesterNodeId !== command.currentNodeId
    || command.authorizedTarget.collaboratorNodeId !== command.requestedTargetNodeId
  ) {
    throw new Error('collaboration target is outside the frozen authorization');
  }
  if (!command.completedMainlineNodeIds.includes(command.requestedTargetNodeId)) {
    throw new Error('collaboration target has no completed mainline history');
  }
  if (
    !Number.isSafeInteger(command.nextRound)
    || command.nextRound < 1
    || command.nextRound > command.authorizedTarget.maxRounds
  ) {
    throw new Error('collaboration round exceeds the frozen authorization');
  }
  const issue = collaborationIssueSchema.parse(command.issue);
  if (
    issue.workspace.startHead !== command.startHead
    || issue.workspace.currentHead !== command.startHead
  ) {
    throw new Error('collaboration issue workspace does not match the activation facts');
  }
}

export async function orchestrateCollaborationHardCheck(
  dependencies: HardCheckDependencies,
  command: HardCheckCommand,
): Promise<{
  readonly schemaVersion: '1';
  readonly frameId: string;
  readonly hardCheck: 'passed';
}> {
  validateStaticRequest(command);
  const status = await dependencies.workspace.inspect();
  if (status.head !== command.startHead) {
    throw new Error('workspace HEAD drift detected during collaboration hard check');
  }
  if (status.staged) {
    throw new Error('staged changes are not allowed during collaboration hard check');
  }
  if (status.externalModification === true) {
    throw new Error('external modification blocks collaboration admission');
  }
  if (status.sensitiveHit === true) {
    throw new Error('sensitive content blocks collaboration admission');
  }
  const paths = changedPaths(status.changes);
  if (
    paths.some((path) =>
      !command.writeScope.some((pattern) => globMatches(pattern, path)))
  ) {
    throw new Error('changed path is outside the frozen write scope allowlist');
  }
  return {
    schemaVersion: '1',
    frameId: command.frameId,
    hardCheck: 'passed',
  };
}
