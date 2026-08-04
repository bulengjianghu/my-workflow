import {
  validateWorkflowDefinition,
  type ExecutionCapabilityCatalog,
} from '@my-workflow/core';

export interface DefinitionRevisionRepository {
  createAtomically(input: {
    readonly idempotencyKey: string;
    readonly revision: DefinitionRevisionRecord;
  }): Promise<DefinitionRevisionRecord>;
  getById(id: string): Promise<DefinitionRevisionRecord | undefined>;
  getByHash(contentHash: string): Promise<DefinitionRevisionRecord | undefined>;
}

export type DefinitionRevisionRecord = Readonly<Record<string, unknown>> & {
  readonly schemaVersion: '1';
  readonly id: string;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly nodes: readonly Record<string, unknown>[];
  readonly linearOrder: readonly string[];
  readonly nextNodeById: Readonly<Record<string, string | null>>;
  readonly collaborationByRequester: Readonly<Record<string, unknown>>;
  readonly decisionPolicies?: Readonly<Record<string, unknown>>;
};

interface CreateDefinitionRevisionDependencies {
  readonly repository: DefinitionRevisionRepository;
  readonly idGenerator: () => string;
  readonly clock: () => Date;
  readonly capabilityCatalog: ExecutionCapabilityCatalog;
}

interface CreateDefinitionRevisionCommand {
  readonly idempotencyKey: string;
  readonly definition: unknown;
  readonly writeScopeContext: {
    readonly projectRootRealpath: string;
    readonly resolvedTargetsByPattern: Readonly<Record<string, string>>;
  };
}

export async function createDefinitionRevision(
  dependencies: CreateDefinitionRevisionDependencies,
  command: CreateDefinitionRevisionCommand,
): Promise<DefinitionRevisionRecord> {
  if (dependencies.capabilityCatalog === undefined) {
    throw new Error('capability catalog is required');
  }
  if (command.writeScopeContext === undefined) {
    throw new Error('verified write scope context is required');
  }
  const validation = validateWorkflowDefinition(command.definition, {
    capabilityCatalog: dependencies.capabilityCatalog,
    writeScopeContext: {
      ...command.writeScopeContext,
      requireVerifiedTargets: true,
    },
  });
  if (!validation.success) {
    const summary = validation.issues
      .map(({ code, path }) => `${code}@${path}`)
      .join(', ');
    throw new Error(`definition validation failed: ${summary}`);
  }
  const existing = await dependencies.repository.getByHash(validation.contentHash);
  if (existing !== undefined) return structuredClone(existing);
  const revision: DefinitionRevisionRecord = {
    ...structuredClone(validation.normalized),
    schemaVersion: '1',
    id: dependencies.idGenerator(),
    contentHash: validation.contentHash,
    createdAt: dependencies.clock().toISOString(),
  };
  const stored = await dependencies.repository.createAtomically({
    idempotencyKey: command.idempotencyKey,
    revision,
  });
  return structuredClone(stored);
}
