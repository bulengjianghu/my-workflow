import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import {
  canonicalHash,
  canonicalJson,
  validateWorkflowDefinition,
  validateWriteScope,
} from '../src/index.js';

const agentNode = (id: string, writeScope: readonly string[] = []) => ({
  id,
  type: 'agent' as const,
  executorId: `executor:${id}`,
  inputIds: [`input:${id}`],
  gateIds: [`gate:${id}`],
  writeScope,
  failurePolicyId: 'failure:default',
  commitPolicyId: 'commit:default',
  admissionPolicyId: 'admission:hard-check',
  decisionPolicyIds: ['decision:default'],
});

const commandNode = (id: string) => ({
  id,
  type: 'command' as const,
  commandId: `command:${id}`,
  inputIds: [`input:${id}`],
  gateIds: [`gate:${id}`],
  writeScope: [] as readonly string[],
  failurePolicyId: 'failure:default',
  commitPolicyId: 'commit:default',
  admissionPolicyId: 'admission:hard-check',
  decisionPolicyIds: ['decision:default'],
});

function linearDefinition(ids: readonly string[]) {
  return {
    schemaVersion: '1' as const,
    nodes: ids.map((id, index) => index % 2 === 0 ? agentNode(id) : commandNode(id)),
    linearOrder: [...ids],
    nextNodeById: Object.fromEntries(
      ids.map((id, index) => [id, ids[index + 1] ?? null]),
    ),
    collaborationByRequester: {},
  };
}

function issueCodes(result: ReturnType<typeof validateWorkflowDefinition>) {
  return result.success ? [] : result.issues.map((issue) => issue.code);
}

describe('M0.2 definition validation', () => {
  test('accepts a non-empty unique linear order that covers every Agent/Command node', () => {
    const result = validateWorkflowDefinition(linearDefinition(['test', 'implementation']));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.normalized.linearOrder).toEqual(['test', 'implementation']);
      expect(result.normalized.nextNodeById).toEqual({
        test: 'implementation',
        implementation: null,
      });
    }
  });

  test.each([
    ['empty workflow', linearDefinition([]), 'EMPTY_WORKFLOW'],
    [
      'duplicate order entry',
      { ...linearDefinition(['test', 'implementation']), linearOrder: ['test', 'test'] },
      'DUPLICATE_LINEAR_NODE',
    ],
    [
      'node omitted from order',
      { ...linearDefinition(['test', 'implementation']), linearOrder: ['test'] },
      'LINEAR_ORDER_NOT_EXHAUSTIVE',
    ],
    [
      'unknown node in order',
      { ...linearDefinition(['test']), linearOrder: ['test', 'ghost'] },
      'UNKNOWN_LINEAR_NODE',
    ],
    [
      'branch',
      {
        ...linearDefinition(['a', 'b', 'c']),
        nextNodeById: { a: ['b', 'c'], b: null, c: null },
      },
      'NON_LINEAR_SUCCESSOR',
    ],
    [
      'cycle',
      {
        ...linearDefinition(['a', 'b']),
        nextNodeById: { a: 'b', b: 'a' },
      },
      'NEXT_NODE_MISMATCH',
    ],
    [
      'broken link',
      {
        ...linearDefinition(['a', 'b', 'c']),
        nextNodeById: { a: 'c', b: null, c: null },
      },
      'NEXT_NODE_MISMATCH',
    ],
  ])('rejects and locates an invalid %s', (_name, definition, code) => {
    const result = validateWorkflowDefinition(definition);
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain(code);
    if (!result.success) {
      expect(result.issues.find((issue) => issue.code === code)?.path).toBeTruthy();
    }
  });

  test('rejects unsupported node types and missing or unstable references', () => {
    const base = linearDefinition(['test']);
    const unsupported = {
      ...base,
      nodes: [{ ...base.nodes[0], type: 'router' }],
    };
    expect(issueCodes(validateWorkflowDefinition(unsupported))).toContain(
      'UNSUPPORTED_NODE_TYPE',
    );

    const missing = {
      ...base,
      nodes: [{ ...agentNode('test'), executorId: '', gateIds: ['gate with spaces'] }],
    };
    const missingCodes = issueCodes(validateWorkflowDefinition(missing));
    expect(missingCodes).toContain('MISSING_STABLE_REFERENCE');
    expect(missingCodes).toContain('INVALID_STABLE_REFERENCE');
  });

  test('accepts one finite authorization to an earlier node', () => {
    const definition = {
      ...linearDefinition(['test', 'implementation']),
      collaborationByRequester: {
        implementation: {
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          maxRounds: 2,
          onLimit: 'wait_for_user',
          roleReviewPolicyId: 'review:test-role',
        },
      },
    };
    expect(validateWorkflowDefinition(definition).success).toBe(true);
  });

  test.each([
    [
      'future target',
      {
        ...linearDefinition(['test', 'implementation']),
        collaborationByRequester: {
          test: {
            requesterNodeId: 'test',
            collaboratorNodeId: 'implementation',
            maxRounds: 1,
            onLimit: 'fail',
          },
        },
      },
      'COLLABORATOR_NOT_HISTORICAL',
    ],
    [
      'self target',
      {
        ...linearDefinition(['test']),
        collaborationByRequester: {
          test: {
            requesterNodeId: 'test',
            collaboratorNodeId: 'test',
            maxRounds: 1,
            onLimit: 'fail',
          },
        },
      },
      'COLLABORATOR_NOT_HISTORICAL',
    ],
    [
      'unbounded rounds',
      {
        ...linearDefinition(['test', 'implementation']),
        collaborationByRequester: {
          implementation: {
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            maxRounds: Number.POSITIVE_INFINITY,
            onLimit: 'fail',
          },
        },
      },
      'INVALID_COLLABORATION_ROUNDS',
    ],
    [
      'zero rounds',
      {
        ...linearDefinition(['test', 'implementation']),
        collaborationByRequester: {
          implementation: {
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            maxRounds: 0,
            onLimit: 'fail',
          },
        },
      },
      'INVALID_COLLABORATION_ROUNDS',
    ],
  ])('rejects %s collaboration', (_name, definition, code) => {
    expect(issueCodes(validateWorkflowDefinition(definition))).toContain(code);
  });

  test('rejects credentials, runtime state, and model-writable routing fields', () => {
    const base = linearDefinition(['test']);
    for (const extra of [
      { credential: 'secret' },
      { currentNodeId: 'test' },
      { nextNodeSuggestedByModel: 'test' },
    ]) {
      const definition = { ...base, ...extra };
      expect(issueCodes(validateWorkflowDefinition(definition))).toContain(
        'FORBIDDEN_DEFINITION_FIELD',
      );
    }
  });

  test('rejects any unrecognized top-level definition field', () => {
    expect(
      issueCodes(
        validateWorkflowDefinition({
          ...linearDefinition(['test']),
          futureField: true,
        }),
      ),
    ).toContain('FORBIDDEN_DEFINITION_FIELD');
  });

  test.each([null, [], 'definition', 42])(
    'rejects a non-object definition input: %j',
    (input) => {
      const result = validateWorkflowDefinition(input);
      expect(result).toEqual({
        success: false,
        issues: [
          expect.objectContaining({
            code: 'INVALID_DEFINITION',
            path: '$',
          }),
        ],
      });
    },
  );

  test('rejects missing collection fields and non-object nodes without crashing', () => {
    const result = validateWorkflowDefinition({
      schemaVersion: '1',
      nodes: [null],
      linearOrder: null,
      nextNodeById: null,
      collaborationByRequester: null,
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toEqual(
      expect.arrayContaining(['INVALID_NODE', 'EMPTY_WORKFLOW']),
    );
  });

  test('rejects a definition whose nodes field is not an array', () => {
    const result = validateWorkflowDefinition({
      schemaVersion: '1',
      nodes: null,
      linearOrder: [],
      nextNodeById: {},
      collaborationByRequester: {},
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('EMPTY_WORKFLOW');
  });

  test('rejects invalid scalar references and missing reference lists', () => {
    const node = {
      ...agentNode('test'),
      executorId: 'executor with spaces',
      inputIds: undefined,
      gateIds: 'gate:unit',
    };
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes: [node],
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toEqual(
      expect.arrayContaining([
        'INVALID_STABLE_REFERENCE',
        'MISSING_STABLE_REFERENCE',
      ]),
    );
    if (!result.success) {
      expect(result.issues.map(({ path }) => path)).toEqual(
        expect.arrayContaining([
          'nodes.0.executorId',
          'nodes.0.inputIds',
          'nodes.0.gateIds',
        ]),
      );
    }
  });

  test('treats a missing node write scope as the default-deny empty allowlist', () => {
    const { writeScope: _writeScope, ...nodeWithoutScope } = agentNode('test');
    expect(_writeScope).toEqual([]);
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes: [nodeWithoutScope],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.normalized.nodes[0]?.writeScope).toEqual([]);
    }
  });

  test('rejects invalid node write scopes while ignoring non-string entries safely', () => {
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes: [{
        ...agentNode('test'),
        writeScope: [42, '../outside.ts'],
      }],
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('INVALID_WRITE_SCOPE');
    if (!result.success) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          path: 'nodes.0.writeScope.0',
        }),
      );
    }
  });

  test('rejects missing successor and collaboration maps', () => {
    const definition = linearDefinition(['test']);
    const result = validateWorkflowDefinition({
      ...definition,
      nextNodeById: null,
      collaborationByRequester: null,
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('NEXT_NODE_MISMATCH');
  });

  test('rejects malformed collaboration entries and non-string collaborator IDs', () => {
    const base = linearDefinition(['test', 'implementation']);
    const malformed = validateWorkflowDefinition({
      ...base,
      collaborationByRequester: { implementation: null },
    });
    expect(issueCodes(malformed)).toContain('INVALID_COLLABORATION');

    const nonStringTarget = validateWorkflowDefinition({
      ...base,
      collaborationByRequester: {
        implementation: {
          requesterNodeId: 'implementation',
          collaboratorNodeId: 1,
          maxRounds: 1,
          onLimit: 'fail',
        },
      },
    });
    expect(issueCodes(nonStringTarget)).toContain('COLLABORATOR_NOT_HISTORICAL');
  });

  test('normalizes collaboration maps deterministically in either insertion order', () => {
    const base = linearDefinition(['a', 'b', 'c']);
    const authorizationB = {
      requesterNodeId: 'b',
      collaboratorNodeId: 'a',
      maxRounds: 1,
      onLimit: 'fail',
    };
    const authorizationC = {
      requesterNodeId: 'c',
      collaboratorNodeId: 'a',
      maxRounds: 1,
      onLimit: 'fail',
    };
    const ascending = validateWorkflowDefinition({
      ...base,
      collaborationByRequester: { b: authorizationB, c: authorizationC },
    });
    const descending = validateWorkflowDefinition({
      ...base,
      collaborationByRequester: { c: authorizationC, b: authorizationB },
    });
    expect(ascending.success).toBe(true);
    expect(descending.success).toBe(true);
    if (ascending.success && descending.success) {
      expect(ascending.normalized.collaborationByRequester).toEqual(
        descending.normalized.collaborationByRequester,
      );
      expect(ascending.contentHash).toBe(descending.contentHash);
    }
  });

  test.each([
    [
      'duplicate node ID',
      [agentNode('test'), commandNode('test')],
      'DUPLICATE_NODE_ID',
    ],
    [
      'missing node ID',
      [{ ...agentNode('test'), id: undefined }],
      'MISSING_NODE_ID',
    ],
    [
      'invalid node ID',
      [{ ...agentNode('test'), id: 'test node' }],
      'INVALID_NODE_ID',
    ],
  ])('rejects %s before linear routing is frozen', (_name, nodes, code) => {
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes,
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain(code);
  });

  test.each(['credential', 'currentNodeId', 'nextNodeId', 'route'])(
    'rejects unknown credential/control field on a node: %s',
    (field) => {
      const result = validateWorkflowDefinition({
        ...linearDefinition(['test']),
        nodes: [{ ...agentNode('test'), [field]: 'model-controlled' }],
      });
      expect(result.success).toBe(false);
      expect(issueCodes(result)).toContain('FORBIDDEN_NODE_FIELD');
    },
  );

  test('rejects non-string write scope entries instead of silently discarding them', () => {
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes: [{ ...agentNode('test'), writeScope: ['packages/**', 42] }],
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('INVALID_WRITE_SCOPE');
  });

  test.each([
    [{ onLimit: 'continue' }, 'INVALID_COLLABORATION_LIMIT_ACTION'],
    [{ roleReviewPolicyId: 'review with spaces' }, 'INVALID_STABLE_REFERENCE'],
    [{ maxRounds: Number.MAX_SAFE_INTEGER + 1 }, 'INVALID_COLLABORATION_ROUNDS'],
  ])('rejects unsafe collaboration authorization fields', (override, code) => {
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test', 'implementation']),
      collaborationByRequester: {
        implementation: {
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          maxRounds: 1,
          onLimit: 'fail',
          ...override,
        },
      },
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain(code);
  });

  test('validates stable references against the read-only execution capability catalog', () => {
    const result = validateWorkflowDefinition(
      linearDefinition(['test']),
      {
        capabilityCatalog: {
          executorIds: [],
          commandIds: [],
          inputIds: ['input:test'],
          gateIds: ['gate:test'],
          failurePolicyIds: ['failure:default'],
          commitPolicyIds: ['commit:default'],
          admissionPolicyIds: ['admission:hard-check'],
          decisionPolicyIds: ['decision:default'],
          roleReviewPolicyIds: [],
        },
      },
    );
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('UNKNOWN_STABLE_REFERENCE');
    if (!result.success) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({ path: 'nodes.0.executorId' }),
      );
    }
  });

  test('rejects unknown list references from the capability catalog', () => {
    const result = validateWorkflowDefinition(
      linearDefinition(['test']),
      {
        capabilityCatalog: {
          executorIds: ['executor:test'],
          commandIds: [],
          inputIds: [],
          gateIds: ['gate:test'],
          failurePolicyIds: ['failure:default'],
          commitPolicyIds: ['commit:default'],
          admissionPolicyIds: ['admission:hard-check'],
          decisionPolicyIds: ['decision:default'],
          roleReviewPolicyIds: [],
        },
      },
    );
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('UNKNOWN_STABLE_REFERENCE');
    if (!result.success) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({ path: 'nodes.0.inputIds.0' }),
      );
    }
  });

  test('rejects non-array write scope values', () => {
    const result = validateWorkflowDefinition({
      ...linearDefinition(['test']),
      nodes: [{ ...agentNode('test'), writeScope: 'packages/**' }],
    });
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('INVALID_WRITE_SCOPE');
  });

  test('rejects a stable role review policy absent from the capability catalog', () => {
    const base = linearDefinition(['test', 'implementation']);
    const result = validateWorkflowDefinition(
      {
        ...base,
        collaborationByRequester: {
          implementation: {
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            maxRounds: 1,
            onLimit: 'fail',
            roleReviewPolicyId: 'review:test-role',
          },
        },
      },
      {
        capabilityCatalog: {
          executorIds: ['executor:test'],
          commandIds: ['command:implementation'],
          inputIds: ['input:test', 'input:implementation'],
          gateIds: ['gate:test', 'gate:implementation'],
          failurePolicyIds: ['failure:default'],
          commitPolicyIds: ['commit:default'],
          admissionPolicyIds: ['admission:hard-check'],
          decisionPolicyIds: ['decision:default'],
          roleReviewPolicyIds: [],
        },
      },
    );
    expect(result.success).toBe(false);
    expect(issueCodes(result)).toContain('UNKNOWN_STABLE_REFERENCE');
    if (!result.success) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          path: 'collaborationByRequester.implementation.roleReviewPolicyId',
        }),
      );
    }
  });

  test.each([undefined, '2', 1])(
    'rejects unsupported or missing definition schemaVersion: %j',
    (schemaVersion) => {
      const result = validateWorkflowDefinition({
        ...linearDefinition(['test']),
        schemaVersion,
      });
      expect(result.success).toBe(false);
      expect(issueCodes(result)).toContain('INVALID_SCHEMA_VERSION');
    },
  );

  test.each(['credential', 'futureField'])(
    'rejects unknown collaboration authorization field: %s',
    (field) => {
      const result = validateWorkflowDefinition({
        ...linearDefinition(['test', 'implementation']),
        collaborationByRequester: {
          implementation: {
            requesterNodeId: 'implementation',
            collaboratorNodeId: 'test',
            maxRounds: 1,
            onLimit: 'fail',
            [field]: 'forbidden',
          },
        },
      });
      expect(result.success).toBe(false);
      expect(issueCodes(result)).toContain('FORBIDDEN_COLLABORATION_FIELD');
    },
  );
});

describe('M0.2 default-deny write scope and path containment', () => {
  test('treats an empty allowlist as valid and denies all paths', () => {
    expect(validateWriteScope([], {
      projectRootRealpath: '/project',
      resolvedTargetsByPattern: {},
    })).toEqual({ success: true, normalized: [] });

    const result = validateWorkflowDefinition(linearDefinition(['test']));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.normalized.nodes[0]?.writeScope).toEqual([]);
    }
  });

  test.each([
    '/absolute/file.ts',
    'C:\\absolute\\file.ts',
    '../outside.ts',
    'packages/../outside.ts',
    './packages/core/src/**',
    '',
    'necessary files',
    '按需修改文件',
  ])('rejects an absolute, escaping, non-normalized, or ambiguous scope: %s', (scope) => {
    const result = validateWriteScope([scope], {
      projectRootRealpath: '/project',
      resolvedTargetsByPattern: {},
    });
    expect(result.success).toBe(false);
  });

  test('rejects a symlink expression whose verified realpath escapes the project', () => {
    const result = validateWriteScope(['linked/**'], {
      projectRootRealpath: '/project',
      resolvedTargetsByPattern: {
        'linked/**': '/outside/secret',
      },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.map((issue) => issue.code)).toContain('SYMLINK_SCOPE_ESCAPE');
    }
  });

  test('normalizes separators and duplicate explicit scopes deterministically', () => {
    expect(
      validateWriteScope(
        ['packages/core/src/**', 'packages/contracts/src/index.ts', 'packages/core/src/**'],
        {
          projectRootRealpath: '/project',
          resolvedTargetsByPattern: {
            'packages/core/src/**': '/project/packages/core/src',
            'packages/contracts/src/index.ts': '/project/packages/contracts/src/index.ts',
          },
        },
      ),
    ).toEqual({
      success: true,
      normalized: ['packages/contracts/src/index.ts', 'packages/core/src/**'],
    });
  });

  test('rejects an otherwise valid scope when verified target proof is required but missing', () => {
    const result = validateWriteScope(['packages/core/**'], {
      projectRootRealpath: '/project',
      resolvedTargetsByPattern: {},
      requireVerifiedTargets: true,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: 'UNVERIFIED_WRITE_SCOPE',
          path: 'writeScope.0',
        }),
      );
    }
  });

  test('rejects an internal dot segment even with a verified in-project target', () => {
    const context = {
      projectRootRealpath: '/project',
      resolvedTargetsByPattern: {
        'a/./b': '/project/a/b',
      },
      requireVerifiedTargets: true,
    };
    expect(validateWriteScope(['a/./b'], context).success).toBe(false);

    const definition = linearDefinition(['test']);
    definition.nodes[0]!.writeScope = ['a/./b'];
    const result = validateWorkflowDefinition(definition, {
      capabilityCatalog: {
        executorIds: ['executor:test'],
        commandIds: [],
        inputIds: ['input:test'],
        gateIds: ['gate:test'],
        failurePolicyIds: ['failure:default'],
        commitPolicyIds: ['commit:default'],
        admissionPolicyIds: ['admission:hard-check'],
        decisionPolicyIds: ['decision:default'],
        roleReviewPolicyIds: [],
      },
      writeScopeContext: context,
    });
    expect(issueCodes(result)).toContain('INVALID_WRITE_SCOPE');
  });
});

describe('M0.2 canonical normalization and hash compatibility', () => {
  test('matches the V0.4 canonical serialization and domain-separated hash vector', () => {
    const value = {
      z: true,
      schemaVersion: '1',
      list: [3, 2, 1],
      a: 'e\u0301',
    };
    expect(canonicalJson(value, '1')).toBe(
      '{"a":"é","list":[3,2,1],"schemaVersion":"1","z":true}',
    );
    expect(canonicalHash(value, '1')).toBe(
      'sha256:85df724c5b810b14e181179a828f0d8caa231b02126eecd49f89c2fdc6aa07a3',
    );
  });

  test('is independent of object insertion order and Unicode composition', () => {
    const first = { b: { y: 2, x: 'é' }, a: true };
    const second = { a: true, b: { x: 'e\u0301', y: 2 } };
    expect(canonicalJson(first, '1')).toBe(canonicalJson(second, '1'));
    expect(canonicalHash(first, '1')).toBe(canonicalHash(second, '1'));
  });

  test('canonicalizes an already ascending object without changing key order', () => {
    expect(canonicalJson({ a: 1, b: 2 }, '1')).toBe('{"a":1,"b":2}');
  });

  test('rejects object keys that collide after NFC normalization', () => {
    expect(() =>
      canonicalJson({ 'é': 1, 'e\u0301': 2 }, '1'),
    ).toThrowError(expect.objectContaining({ code: 'CANONICAL_KEY_COLLISION' }));
  });

  test('sorts keys by Unicode code point rather than UTF-16 code units', () => {
    expect(canonicalJson({ '\u{10000}': 'astral', '\uE000': 'bmp' }, '1')).toBe(
      '{"":"bmp","𐀀":"astral"}',
    );
  });

  test('preserves business array order and rejects unsupported canonical versions', () => {
    expect(canonicalHash({ values: [1, 2] }, '1')).not.toBe(
      canonicalHash({ values: [2, 1] }, '1'),
    );
    expect(() => canonicalJson({}, '2')).toThrow(/version/i);
    expect(() => canonicalHash({}, '2')).toThrow(/version/i);
  });

  test.each([
    { value: undefined },
    { value: Number.NaN },
    { value: Number.POSITIVE_INFINITY },
  ])('rejects values outside canonical JSON: $value', (input) => {
    expect(typeof canonicalJson).toBe('function');
    expect(() => canonicalJson(input, '1')).toThrow();
  });

  test('produces the same normalized definition and hash for all object key permutations', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
          { minLength: 1, maxLength: 8 },
        ),
        (ids) => {
          const definition = linearDefinition(ids);
          const reversedKeys = {
            collaborationByRequester: definition.collaborationByRequester,
            nextNodeById: definition.nextNodeById,
            linearOrder: definition.linearOrder,
            nodes: definition.nodes.map((node) =>
              Object.fromEntries(Object.entries(node).reverse()),
            ),
            schemaVersion: definition.schemaVersion,
          };
          const first = validateWorkflowDefinition(definition);
          const second = validateWorkflowDefinition(reversedKeys);
          expect(first.success).toBe(true);
          expect(second.success).toBe(true);
          if (first.success && second.success) {
            expect(first.contentHash).toBe(second.contentHash);
            expect(first.normalized).toEqual(second.normalized);
          }
        },
      ),
    );
  });

  test('accepts every generated valid unique chain and rejects a duplicated order entry', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
          { minLength: 1, maxLength: 12 },
        ),
        (ids) => {
          expect(validateWorkflowDefinition(linearDefinition(ids)).success).toBe(true);
          const duplicated = {
            ...linearDefinition(ids),
            linearOrder: [...ids, ids[0]],
          };
          expect(validateWorkflowDefinition(duplicated).success).toBe(false);
        },
      ),
    );
  });
});
