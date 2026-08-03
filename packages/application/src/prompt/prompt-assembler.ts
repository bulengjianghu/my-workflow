import { canonicalHash } from '@my-workflow/core';

const SECTION_ORDER = [
  'executor',
  'node',
  'runInput',
  'context',
  'predecessorOutput',
  'collaborationInput',
  'workspace',
  'resultProtocol',
] as const;

const SECTION_TITLES: Readonly<Record<(typeof SECTION_ORDER)[number], string>> = {
  executor: '1. Executor',
  node: '2. Node',
  runInput: '3. Run input',
  context: '4. Context',
  predecessorOutput: '5. Predecessor output',
  collaborationInput: '6. Collaboration or decision input',
  workspace: '7. Workspace',
  resultProtocol: '8. Result protocol',
};

interface PromptInput {
  readonly mode: 'full' | 'resume_delta';
  readonly criticalConstraints?: {
    readonly role: string;
    readonly writeScope: readonly string[];
    readonly currentTask: string;
    readonly worktreeRealpath: string;
    readonly currentHead: string;
    readonly resultProtocol: {
      readonly schemaVersion: string;
      readonly outcome: string;
    };
  };
  readonly sections: Readonly<Partial<
    Record<(typeof SECTION_ORDER)[number], string | undefined>
  >>;
  readonly sectionLimits?: {
    readonly contextBytes?: number;
    readonly overflow: 'reject';
  };
  readonly contextManifest: readonly {
    readonly id: string;
    readonly hash: string;
  }[];
  readonly fromRecordSequence?: number;
  readonly toRecordSequence: number;
}

export interface PromptPayload {
  readonly mode: 'full' | 'resume_delta';
  readonly text: string;
  readonly promptHash: string;
  readonly contextManifestHash: string;
  readonly baseIdentityHash: string;
  readonly fromRecordSequence?: number;
  readonly toRecordSequence: number;
}

export function assemblePrompt(input: PromptInput): PromptPayload {
  const sections = input.criticalConstraints === undefined
    ? input.sections
    : {
        executor: [
          `ROLE=${input.criticalConstraints.role}`,
          `WRITE_SCOPE=${input.criticalConstraints.writeScope.join(',')}`,
          input.sections.executor,
        ].filter(Boolean).join('\n'),
        node: [
          `CURRENT_TASK=${input.criticalConstraints.currentTask}`,
          input.sections.node,
        ].filter(Boolean).join('\n'),
        runInput: input.sections.runInput,
        context: input.sections.context,
        predecessorOutput: input.sections.predecessorOutput,
        collaborationInput: input.sections.collaborationInput,
        workspace: [
          `WORKTREE=${input.criticalConstraints.worktreeRealpath}`,
          `HEAD=${input.criticalConstraints.currentHead}`,
          input.sections.workspace,
        ].filter(Boolean).join('\n'),
        resultProtocol: [
          `RESULT_PROTOCOL=${input.criticalConstraints.resultProtocol.outcome} v${input.criticalConstraints.resultProtocol.schemaVersion}`,
          input.sections.resultProtocol,
        ].filter(Boolean).join('\n'),
      };
  for (const key of SECTION_ORDER) {
    if (sections[key] === undefined || sections[key]?.length === 0) {
      throw new Error(`${key} section is missing`);
    }
  }
  const context = sections.context!;
  if (
    input.sectionLimits?.contextBytes !== undefined
    && new TextEncoder().encode(context).byteLength > input.sectionLimits.contextBytes
  ) {
    throw new Error('context section exceeds its overflow limit');
  }
  if (
    input.mode === 'resume_delta'
    && input.fromRecordSequence === undefined
  ) {
    throw new Error('resume_delta requires fromRecordSequence');
  }

  const text = SECTION_ORDER.map(
    (key) => `## ${SECTION_TITLES[key]}\n${sections[key]}`,
  ).join('\n\n');
  const result = {
    mode: input.mode,
    text,
    promptHash: canonicalHash({ mode: input.mode, text }, '1'),
    contextManifestHash: canonicalHash(input.contextManifest, '1'),
    baseIdentityHash: canonicalHash({
      executor: sections.executor,
      node: sections.node,
      runInput: sections.runInput,
      context: sections.context,
      workspace: sections.workspace?.replace(
        /^HEAD=.*$/mu,
        'HEAD=[dynamic]',
      ),
      resultProtocol: sections.resultProtocol,
      contextManifest: input.contextManifest,
    }, '1'),
    toRecordSequence: input.toRecordSequence,
    ...(input.fromRecordSequence === undefined
      ? {}
      : { fromRecordSequence: input.fromRecordSequence }),
  };
  return Object.freeze(result);
}

export function selectSessionPrompt(input: {
  readonly session: {
    readonly generation: number;
    readonly basePromptHash?: string;
    readonly baseIdentityHash?: string;
    readonly contextManifestHash: string;
    readonly lastSeenRecordSequence: number;
    readonly lastSeenHead: string;
  };
  readonly current: {
    readonly generation: number;
    readonly basePromptHash?: string;
    readonly baseIdentityHash?: string;
    readonly contextManifestHash: string;
    readonly fromRecordSequence: number;
    readonly head: string;
    readonly provenAdvanceFromHead?: string;
  };
  readonly full: PromptPayload;
  readonly resumeDelta: PromptPayload;
}): PromptPayload {
  const identityMatches =
    input.session.baseIdentityHash !== undefined
    || input.current.baseIdentityHash !== undefined
      ? (
          input.session.baseIdentityHash !== undefined
          && input.session.baseIdentityHash === input.current.baseIdentityHash
        )
      : input.session.basePromptHash === input.current.basePromptHash;
  const headMatches = input.session.lastSeenHead === input.current.head
    || input.current.provenAdvanceFromHead === input.session.lastSeenHead;
  const canResume = input.session.generation === input.current.generation
    && identityMatches
    && input.session.contextManifestHash === input.current.contextManifestHash
    && input.session.lastSeenRecordSequence === input.current.fromRecordSequence
    && headMatches
    && input.resumeDelta.fromRecordSequence === input.current.fromRecordSequence;
  return canResume ? input.resumeDelta : input.full;
}
