import { describe, expect, test } from 'vitest';

import { validateWorkflowDefinition } from '../src/index.js';

function definition() {
  return {
    schemaVersion: '1',
    nodes: [{
      id: 'implementation',
      type: 'agent',
      executorId: 'executor:implementation',
      inputIds: [],
      gateIds: [],
      writeScope: ['packages/application/**'],
      failurePolicyId: 'failure:default',
      commitPolicyId: 'commit:default',
      admissionPolicyId: 'admission:default',
      decisionPolicyIds: ['decision:collaboration-limit'],
    }],
    linearOrder: ['implementation'],
    nextNodeById: { implementation: null },
    collaborationByRequester: {},
    decisionPolicies: {
      'decision:collaboration-limit': {
        schemaVersion: '1',
        id: 'decision:collaboration-limit',
        reason: 'collaboration_limit',
        options: [
          { id: 'option:continue', action: 'continue', input: 'required_text' },
          { id: 'option:cancel', action: 'cancel', input: 'none' },
        ],
      },
    },
  };
}

describe('frozen DecisionPolicy definitions', () => {
  test('normalizes policy definitions into the immutable revision content', () => {
    const input = definition();
    input.decisionPolicies = {
      'decision:alpha': {
      schemaVersion: '1',
      id: 'decision:alpha',
      reason: 'effect_unknown',
      options: [
        { id: 'option:fail', action: 'fail', input: 'none' },
      ],
      },
      ...input.decisionPolicies,
    };
    const result = validateWorkflowDefinition(input);

    expect(result).toMatchObject({
      success: true,
      normalized: {
        decisionPolicies: {
          'decision:alpha': {
            id: 'decision:alpha',
            reason: 'effect_unknown',
          },
          'decision:collaboration-limit': {
            id: 'decision:collaboration-limit',
            reason: 'collaboration_limit',
            options: [
              { id: 'option:continue', action: 'continue' },
              { id: 'option:cancel', action: 'cancel' },
            ],
          },
        },
      },
    });
    const forwardSort = definition();
    forwardSort.decisionPolicies['decision:alpha'] =
      input.decisionPolicies['decision:alpha']!;
    expect(validateWorkflowDefinition(forwardSort)).toMatchObject({
      success: true,
    });

    const noReferences = definition();
    noReferences.nodes[0]!.decisionPolicyIds = 'invalid' as unknown as string[];
    expect(validateWorkflowDefinition(noReferences)).toMatchObject({
      success: false,
    });
  });

  test('rejects a node reference that is absent from an explicitly frozen policy map', () => {
    const invalid = definition();
    invalid.decisionPolicies = {};

    expect(validateWorkflowDefinition(invalid)).toMatchObject({
      success: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          code: 'UNKNOWN_DECISION_POLICY',
          path: 'nodes.0.decisionPolicyIds.0',
        }),
      ]),
    });
  });

  test('rejects malformed policies and key/ID mismatches', () => {
    const malformed = definition();
    malformed.decisionPolicies['decision:collaboration-limit']!.options = [];
    expect(validateWorkflowDefinition(malformed)).toMatchObject({
      success: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_DECISION_POLICY' }),
      ]),
    });

    const mismatched = definition();
    mismatched.decisionPolicies['decision:collaboration-limit']!.id =
      'decision:different';
    expect(validateWorkflowDefinition(mismatched)).toMatchObject({
      success: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'DECISION_POLICY_ID_MISMATCH' }),
      ]),
    });

    const nonRecord = {
      ...definition(),
      decisionPolicies: [] as unknown,
    };
    expect(validateWorkflowDefinition(nonRecord)).toMatchObject({
      success: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: 'UNKNOWN_DECISION_POLICY' }),
      ]),
    });

    const nonStringReference = definition();
    nonStringReference.nodes[0]!.decisionPolicyIds = [42] as unknown as string[];
    expect(validateWorkflowDefinition(nonStringReference)).toMatchObject({
      success: false,
    });
  });
});
