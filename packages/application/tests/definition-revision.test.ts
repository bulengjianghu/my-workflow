import { describe, expect, expectTypeOf, test } from 'vitest';

import { createDefinitionRevision } from '../src/index.js';
import type { DefinitionRevisionRepository } from '../src/index.js';

const definition = {
  schemaVersion: '1' as const,
  nodes: [
    {
      id: 'test',
      type: 'agent' as const,
      executorId: 'executor:test',
      inputIds: ['input:requirements'],
      gateIds: ['gate:unit'],
      writeScope: ['packages/**/tests/**'],
      failurePolicyId: 'failure:default',
      commitPolicyId: 'commit:default',
      admissionPolicyId: 'admission:default',
      decisionPolicyIds: ['decision:default'],
    },
  ],
  linearOrder: ['test'],
  nextNodeById: { test: null },
  collaborationByRequester: {},
};

const capabilityCatalog = {
  executorIds: ['executor:test', 'executor:implementation'],
  commandIds: [],
  inputIds: ['input:requirements'],
  gateIds: ['gate:unit'],
  failurePolicyIds: ['failure:default'],
  commitPolicyIds: ['commit:default'],
  admissionPolicyIds: ['admission:default'],
  decisionPolicyIds: ['decision:default'],
  roleReviewPolicyIds: [],
};

const writeScopeContext = {
  projectRootRealpath: '/project',
  resolvedTargetsByPattern: {
    'packages/**/tests/**': '/project/packages',
  },
};

type StoredRevision = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly contentHash: string;
};

class InMemoryRevisionRepository {
  readonly revisions = new Map<string, StoredRevision>();
  readonly requests = new Map<string, { hash: string; revision: StoredRevision }>();
  failNextCreate = false;

  async createAtomically(input: {
    readonly idempotencyKey: string;
    readonly revision: StoredRevision;
  }): Promise<StoredRevision> {
    const existing = this.requests.get(input.idempotencyKey);
    if (existing) {
      if (existing.hash !== input.revision.contentHash) {
        throw new Error('IDEMPOTENCY_CONFLICT');
      }
      return existing.revision;
    }
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error('TRANSACTION_ABORTED');
    }
    const stored = structuredClone(input.revision);
    this.revisions.set(stored.id, stored);
    this.requests.set(input.idempotencyKey, {
      hash: stored.contentHash,
      revision: stored,
    });
    return stored;
  }

  async getById(id: string): Promise<StoredRevision | undefined> {
    const revision = this.revisions.get(id);
    return revision ? structuredClone(revision) : undefined;
  }

  async getByHash(contentHash: string): Promise<StoredRevision | undefined> {
    const revision = [...this.revisions.values()].find(
      (candidate) => candidate.contentHash === contentHash,
    );
    return revision ? structuredClone(revision) : undefined;
  }
}

function useCase(repository = new InMemoryRevisionRepository()) {
  let id = 0;
  return {
    repository,
    execute: (input: {
      readonly idempotencyKey: string;
      readonly definition: unknown;
      readonly writeScopeContext?: typeof writeScopeContext;
    }) =>
      createDefinitionRevision(
        {
          repository,
          idGenerator: () => `revision-${++id}`,
          clock: () => new Date('2026-07-23T04:05:06.007Z'),
          capabilityCatalog,
        },
        {
          writeScopeContext,
          ...input,
        },
      ),
  };
}

describe('M0.2 immutable DefinitionRevision creation', () => {
  test('repository port exposes immutable lookup by both ID and hash', () => {
    expectTypeOf<DefinitionRevisionRepository>().toMatchTypeOf<{
      getById(id: string): Promise<unknown>;
      getByHash(contentHash: string): Promise<unknown>;
    }>();
  });

  test('atomically creates a normalized revision with stable ID/hash metadata', async () => {
    const service = useCase();
    const revision = await service.execute({
      idempotencyKey: 'request-1',
      definition,
    });

    expect(revision).toMatchObject({
      schemaVersion: '1',
      id: 'revision-1',
      createdAt: '2026-07-23T04:05:06.007Z',
      linearOrder: ['test'],
    });
    expect(revision.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(service.repository.revisions.size).toBe(1);
  });

  test('returns the same revision for an identical repeated request', async () => {
    const service = useCase();
    const command = { idempotencyKey: 'request-1', definition };
    const first = await service.execute(command);
    const repeated = await service.execute(structuredClone(command));

    expect(repeated).toEqual(first);
    expect(repeated.id).toBe(first.id);
    expect(service.repository.revisions.size).toBe(1);
  });

  test('reuses the immutable revision when unchanged content is frozen with a new request key', async () => {
    const service = useCase();
    const first = await service.execute({
      idempotencyKey: 'request-1',
      definition,
    });
    const repeated = await service.execute({
      idempotencyKey: 'request-2',
      definition: structuredClone(definition),
    });

    expect(repeated).toEqual(first);
    expect(repeated.id).toBe(first.id);
    expect(service.repository.revisions.size).toBe(1);
  });

  test('rejects reuse of an idempotency key with different normalized content', async () => {
    const service = useCase();
    await service.execute({ idempotencyKey: 'request-1', definition });

    await expect(
      service.execute({
        idempotencyKey: 'request-1',
        definition: {
          ...definition,
          nodes: [
            ...definition.nodes,
            {
              ...definition.nodes[0],
              id: 'implementation',
              executorId: 'executor:implementation',
            },
          ],
          linearOrder: ['test', 'implementation'],
          nextNodeById: { test: 'implementation', implementation: null },
        },
      }),
    ).rejects.toThrow(/idempotency/i);
    expect(service.repository.revisions.size).toBe(1);
  });

  test('does not leave a partial revision when atomic persistence fails', async () => {
    const service = useCase();
    service.repository.failNextCreate = true;

    await expect(
      service.execute({ idempotencyKey: 'request-1', definition }),
    ).rejects.toThrow('TRANSACTION_ABORTED');
    expect(service.repository.revisions.size).toBe(0);
    expect(service.repository.requests.size).toBe(0);
  });

  test('creates a new revision for changed content while preserving historical reads', async () => {
    const service = useCase();
    const original = await service.execute({
      idempotencyKey: 'request-1',
      definition,
    });
    const changedDefinition = {
      ...definition,
      nodes: [{ ...definition.nodes[0], writeScope: [] }],
    };
    const changed = await service.execute({
      idempotencyKey: 'request-2',
      definition: changedDefinition,
    });

    expect(changed.id).not.toBe(original.id);
    expect(changed.contentHash).not.toBe(original.contentHash);
    expect(await service.repository.getById(original.id)).toEqual(original);
  });

  test('does not retain caller-owned mutable references', async () => {
    const service = useCase();
    const mutable = structuredClone(definition);
    const revision = await service.execute({
      idempotencyKey: 'request-1',
      definition: mutable,
    });
    mutable.linearOrder[0] = 'changed-after-create';
    mutable.nodes[0]!.writeScope.push('outside/**');

    expect(await service.repository.getById(revision.id)).toEqual(revision);
    expect(revision.linearOrder).toEqual(['test']);
    expect(revision.nodes[0]?.writeScope).toEqual(['packages/**/tests/**']);
  });

  test('supports read-only historical lookup by both revision ID and content hash', async () => {
    const service = useCase();
    const revision = await service.execute({
      idempotencyKey: 'request-1',
      definition,
    });
    const byId = await service.repository.getById(revision.id);
    const byHash = await service.repository.getByHash(revision.contentHash);
    expect(byId).toEqual(revision);
    expect(byHash).toEqual(revision);
    expect(byId).not.toBe(byHash);
  });

  test('returned revision mutations cannot alter stored history or repeated requests', async () => {
    const service = useCase();
    const command = { idempotencyKey: 'request-1', definition };
    const returned = await service.execute(command);
    const historical = structuredClone(returned);

    (returned.linearOrder as string[])[0] = 'mutated';
    (returned.nodes[0]!.writeScope as string[]).push('outside/**');

    expect(await service.repository.getById(returned.id)).toEqual(historical);
    expect(await service.execute(command)).toEqual(historical);
  });

  test('passes verified symlink context into revision validation and rejects escape', async () => {
    const service = useCase();
    const linkedDefinition = {
      ...definition,
      nodes: [{ ...definition.nodes[0], writeScope: ['linked/**'] }],
    };
    await expect(
      service.execute({
        idempotencyKey: 'request-symlink',
        definition: linkedDefinition,
        writeScopeContext: {
          projectRootRealpath: '/project',
          resolvedTargetsByPattern: { 'linked/**': '/outside/secret' },
        },
      }),
    ).rejects.toThrow(/SYMLINK_SCOPE_ESCAPE/);
    expect(service.repository.revisions.size).toBe(0);
  });

  test('does not persist a revision whose path is rejected by the contract schema', async () => {
    const service = useCase();
    await expect(
      service.execute({
        idempotencyKey: 'contract-invalid-path',
        definition: {
          ...definition,
          nodes: [{ ...definition.nodes[0], writeScope: ['a/./b'] }],
        },
        writeScopeContext: {
          projectRootRealpath: '/project',
          resolvedTargetsByPattern: { 'a/./b': '/project/a/b' },
        },
      }),
    ).rejects.toThrow(/INVALID_WRITE_SCOPE|contract/i);
    expect(service.repository.revisions.size).toBe(0);
  });

  test('rejects revision creation when capability catalog or scope proof is omitted', async () => {
    const dependencies = {
      repository: new InMemoryRevisionRepository(),
      idGenerator: () => 'revision-1',
      clock: () => new Date('2026-07-23T04:05:06.007Z'),
      capabilityCatalog,
    };
    await expect(
      createDefinitionRevision(
        { ...dependencies, capabilityCatalog: undefined },
        { idempotencyKey: 'missing-catalog', definition, writeScopeContext },
      ),
    ).rejects.toThrow(/capability.*required/i);
    await expect(
      createDefinitionRevision(
        dependencies,
        { idempotencyKey: 'missing-scope', definition },
      ),
    ).rejects.toThrow(/write.*scope.*required/i);
  });

  test('rejects unknown catalog references and linked scopes without verified targets', async () => {
    const service = useCase();
    await expect(
      service.execute({
        idempotencyKey: 'unknown-executor',
        definition: {
          ...definition,
          nodes: [{ ...definition.nodes[0], executorId: 'executor:unknown' }],
        },
      }),
    ).rejects.toThrow(/UNKNOWN_STABLE_REFERENCE/);
    await expect(
      service.execute({
        idempotencyKey: 'unverified-link',
        definition: {
          ...definition,
          nodes: [{ ...definition.nodes[0], writeScope: ['linked/**'] }],
        },
        writeScopeContext: {
          projectRootRealpath: '/project',
          resolvedTargetsByPattern: {},
        },
      }),
    ).rejects.toThrow(/UNVERIFIED_WRITE_SCOPE/);
  });
});
