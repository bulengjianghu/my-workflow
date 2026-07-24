import {
  collaborationAdmissionResultSchema,
  collaborationIssueSchema,
  type CollaborationAdmissionResult,
} from '@my-workflow/contracts';

import { deliverWorkspaceBoundary } from '../workspace/workspace-delivery.js';

interface CollaborationAuthorization {
  readonly requesterNodeId: string;
  readonly collaboratorNodeId: string;
  readonly maxRounds: number;
  readonly onLimit: 'fail' | 'wait_for_user';
  readonly roleReviewPolicyId?: string;
}

interface AdmissionCommand {
  readonly frameId: string;
  readonly requester: {
    readonly nodeId: string;
    readonly activationId: string;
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
  readonly ownership: {
    readonly runId: string;
    readonly activationId: string;
    readonly effectId: string;
  };
}

interface AdmissionDependencies {
  readonly workspace: {
    inspect(): Promise<{
      readonly head: string;
      readonly staged: boolean;
      readonly changes: readonly {
        readonly kind: string;
        readonly path: string;
        readonly oldPath?: string;
      }[];
    }>;
    createCommit(input: {
      readonly message: string;
      readonly expectedParent: string;
      readonly expectedPaths: readonly string[];
    }): Promise<string>;
  };
  readonly roleReview?: {
    review(input: {
      readonly policyId: string;
      readonly frameId: string;
      readonly requesterNodeId: string;
      readonly collaboratorNodeId: string;
      readonly issue: ReturnType<typeof collaborationIssueSchema.parse>;
      readonly checkpointCommit: string;
    }): Promise<{
      readonly disposition: 'admit' | 'return_to_requester' | 'wait_for_user';
      readonly evidence?: readonly unknown[];
    }>;
  };
}

function validateStaticAdmission(
  command: AdmissionCommand,
): ReturnType<typeof collaborationIssueSchema.parse> {
  if (
    command.requester.role !== 'mainline'
    || command.requester.nodeId !== command.currentNodeId
    || command.requester.activationId !== command.ownership.activationId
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
  return issue;
}

export async function orchestrateCollaborationAdmission(
  dependencies: AdmissionDependencies,
  command: AdmissionCommand,
): Promise<CollaborationAdmissionResult> {
  const issue = validateStaticAdmission(command);
  const checkpoint = await deliverWorkspaceBoundary({
    workspace: dependencies.workspace,
  }, {
    kind: 'checkpoint',
    startHead: command.startHead,
    writeScope: command.writeScope,
    ownership: command.ownership,
  });

  const policyId = command.authorizedTarget.roleReviewPolicyId;
  if (policyId === undefined) {
    return collaborationAdmissionResultSchema.parse({
      schemaVersion: '1',
      frameId: command.frameId,
      hardCheck: 'passed',
      disposition: 'admit',
    });
  }

  try {
    const review = await dependencies.roleReview?.review({
      policyId,
      frameId: command.frameId,
      requesterNodeId: command.currentNodeId,
      collaboratorNodeId: command.requestedTargetNodeId,
      issue,
      checkpointCommit: checkpoint.commit,
    });
    if (review === undefined) throw new Error('role review dependency is unavailable');
    return collaborationAdmissionResultSchema.parse({
      schemaVersion: '1',
      frameId: command.frameId,
      hardCheck: 'passed',
      disposition: review.disposition,
      ...(review.evidence === undefined ? {} : { reviewEvidence: review.evidence }),
    });
  } catch {
    return {
      schemaVersion: '1',
      frameId: command.frameId,
      hardCheck: 'passed',
      disposition: 'wait_for_user',
    };
  }
}
