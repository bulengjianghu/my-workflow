import {
  collaborationAdmissionResultSchema,
  collaborationIssueSchema,
  type CollaborationAdmissionResult,
} from '@my-workflow/contracts';

interface AdmissionCommand {
  readonly frameId: string;
  readonly hardCheck: {
    readonly schemaVersion: '1';
    readonly frameId: string;
    readonly hardCheck: 'passed';
  };
  readonly checkpointCommit: string;
  readonly requesterNodeId: string;
  readonly collaboratorNodeId: string;
  readonly roleReviewPolicyId?: string;
  readonly issue: unknown;
}

interface AdmissionDependencies {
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

function validateAdmission(command: AdmissionCommand) {
  if (
    command.hardCheck.schemaVersion !== '1'
    || command.hardCheck.hardCheck !== 'passed'
  ) {
    throw new Error('collaboration hardCheck fact must have passed');
  }
  if (command.hardCheck.frameId !== command.frameId) {
    throw new Error('collaboration hardCheck frame does not match');
  }
  if (!/^[0-9a-f]{40}$/u.test(command.checkpointCommit)) {
    throw new Error('collaboration checkpoint commit must be a full SHA');
  }
  return collaborationIssueSchema.parse(command.issue);
}

export async function orchestrateCollaborationAdmission(
  dependencies: AdmissionDependencies,
  command: AdmissionCommand,
): Promise<CollaborationAdmissionResult> {
  const issue = validateAdmission(command);

  const policyId = command.roleReviewPolicyId;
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
      requesterNodeId: command.requesterNodeId,
      collaboratorNodeId: command.collaboratorNodeId,
      issue,
      checkpointCommit: command.checkpointCommit,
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
