import {
  validateWorkflowDefinition,
  type ExecutionCapabilityCatalog,
} from '@my-workflow/core';

import type {
  AdapterRegistry,
  ExecutionConfigCatalog,
  ModelConfig,
} from '../orchestration/ports.js';

type JsonRecord = Readonly<Record<string, unknown>>;

export function createExecutionCapabilityCatalog(input: {
  readonly executors: Readonly<Record<string, { readonly modelConfigId: string }>>;
  readonly modelConfigs: Readonly<Record<string, ModelConfig>>;
  readonly inputs: readonly string[];
  readonly gates: readonly string[];
  readonly failurePolicies: readonly string[];
  readonly commitPolicies: readonly string[];
  readonly admissionPolicies: readonly string[];
  readonly decisionPolicies: readonly string[];
  readonly commands: readonly string[];
  readonly roleReviewPolicies?: readonly string[];
  readonly adapterRegistry: AdapterRegistry;
}): {
  readonly referenceValidator: {
    validate(value: {
      readonly revision: JsonRecord;
      readonly command: JsonRecord;
    }): Promise<{ readonly valid: boolean; readonly message?: string }>;
  };
  readonly executionCatalog: ExecutionConfigCatalog;
  readonly adapterRegistry: AdapterRegistry;
} {
  const capabilityCatalog: ExecutionCapabilityCatalog = {
    executorIds: Object.keys(input.executors),
    commandIds: [...input.commands],
    inputIds: [...input.inputs],
    gateIds: [...input.gates],
    failurePolicyIds: [...input.failurePolicies],
    commitPolicyIds: [...input.commitPolicies],
    admissionPolicyIds: [...input.admissionPolicies],
    decisionPolicyIds: [...input.decisionPolicies],
    roleReviewPolicyIds: [...(input.roleReviewPolicies ?? [])],
  };
  const executionCatalog: ExecutionConfigCatalog = {
    async getModelConfig(modelConfigId) {
      const config = input.modelConfigs[modelConfigId];
      return config === undefined ? undefined : structuredClone(config);
    },
  };
  return Object.freeze({
    referenceValidator: Object.freeze({
      async validate({
        revision,
        command,
      }: {
        readonly revision: JsonRecord;
        readonly command: JsonRecord;
      }) {
        const definition = {
          schemaVersion: revision.schemaVersion,
          nodes: revision.nodes,
          linearOrder: revision.linearOrder,
          nextNodeById: revision.nextNodeById,
          collaborationByRequester: revision.collaborationByRequester,
          ...(revision.decisionPolicies === undefined
            ? {}
            : { decisionPolicies: revision.decisionPolicies }),
        };
        const validation = validateWorkflowDefinition(definition, {
          capabilityCatalog,
        });
        if (!validation.success) {
          return {
            valid: false,
            message: validation.issues
              .map(({ code, message }) => `${code}: ${message}`)
              .join('; '),
          };
        }
        const requested = command.executionConfigs;
        if (
          typeof requested !== 'object'
          || requested === null
          || Array.isArray(requested)
        ) {
          return { valid: false, message: 'execution configs are required' };
        }
        for (const node of validation.normalized.nodes) {
          if (node.type !== 'agent') continue;
          const executorId = String(node.executorId);
          const executor = input.executors[executorId];
          const config = Reflect.get(requested, executorId);
          if (
            executor === undefined
            || typeof config !== 'object'
            || config === null
            || Reflect.get(config, 'modelConfigId') !== executor.modelConfigId
          ) {
            return {
              valid: false,
              message: `unknown or mismatched execution profile for ${executorId}`,
            };
          }
        }
        return { valid: true };
      },
    }),
    executionCatalog,
    adapterRegistry: input.adapterRegistry,
  });
}
