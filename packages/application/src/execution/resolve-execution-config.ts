import { canonicalHash } from '@my-workflow/core';

import type {
  AdapterRegistry,
  ExecutionCapabilities,
  ExecutionConfigCatalog,
  ModelConfig,
} from '../orchestration/ports.js';

type JsonRecord = Readonly<Record<string, unknown>>;

function requireString(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(message);
  return value;
}

function requireStringArray(value: unknown, message: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(message);
  }
  return [...value];
}

function validateModelConfig(value: ModelConfig): ModelConfig {
  const adapterKind = requireString(value.adapterKind, 'unknown adapter kind');
  if (adapterKind !== 'codex' && adapterKind !== 'claude_code') {
    throw new Error(`unknown adapter kind: ${adapterKind}`);
  }
  const toolProfile = requireString(value.toolProfile, 'unknown tool profile');
  if (toolProfile !== 'read_only' && toolProfile !== 'workspace_writer') {
    throw new Error(`unknown tool profile: ${toolProfile}`);
  }
  const options = value.adapterOptions as JsonRecord;
  if (options.kind !== adapterKind) {
    throw new Error('adapter options kind does not match adapter kind');
  }
  const profileMatches =
    adapterKind === 'codex'
      ? (
          options.approvalPolicy === 'never'
          && options.ignoreUserConfig === true
          && options.ignoreRepositoryRules === true
          && options.sandboxMode === (
            toolProfile === 'workspace_writer' ? 'workspace_write' : 'read_only'
          )
        )
      : (
          options.safeMode === true
          && options.transport === 'claude_pty'
          && options.permissionMode === (
            toolProfile === 'workspace_writer' ? 'accept_edits' : 'dont_ask'
          )
        );
  if (!profileMatches) throw new Error('tool profile does not match adapter options');
  requireString(value.executable, 'model config executable is required');
  requireString(value.model, 'model config model is required');
  if (!Number.isSafeInteger(value.timeoutMs) || value.timeoutMs <= 0) {
    throw new Error('model config timeout must be a positive integer');
  }
  requireStringArray(value.environmentRefs, 'model config environment refs are invalid');
  return structuredClone(value);
}

function assertCapabilities(
  capabilities: ExecutionCapabilities,
  toolProfile: ModelConfig['toolProfile'],
): void {
  if (!capabilities.executable) throw new Error('CLI_NOT_FOUND');
  if (
    !/^\d+\.\d+\.\d+(?:[-+].*)?$/u.test(capabilities.cliVersion)
    || capabilities.cliVersion === '0.0.1'
  ) {
    throw new Error('VERSION_UNSUPPORTED');
  }
  if (capabilities.authenticated !== true) throw new Error('AUTH_REQUIRED');
  if (!capabilities.structuredOutput) {
    throw new Error('STRUCTURED_OUTPUT_UNAVAILABLE');
  }
  if (!capabilities.sessionStart || !capabilities.sessionResume) {
    throw new Error('RESUME_UNAVAILABLE');
  }
  if (toolProfile === 'workspace_writer') {
    if (!capabilities.workspaceWriterResume) throw new Error('RESUME_UNAVAILABLE');
    if (
      !capabilities.workspaceWriterStart
      || !capabilities.resumePreservesToolProfile
    ) {
      throw new Error('TOOL_PROFILE_UNAVAILABLE');
    }
  } else if (!capabilities.readOnlyStart || !capabilities.readOnlyResume) {
    throw new Error('TOOL_PROFILE_UNAVAILABLE');
  }
}

export async function resolveExecutionConfigs(input: {
  readonly revision: JsonRecord;
  readonly requestedConfigs: Readonly<Record<string, JsonRecord>>;
  readonly executionCatalog: ExecutionConfigCatalog;
  readonly adapterRegistry: AdapterRegistry;
}): Promise<Readonly<Record<string, JsonRecord>>> {
  const nodes = Array.isArray(input.revision.nodes) ? input.revision.nodes : [];
  const result: Record<string, JsonRecord> = {};
  for (const rawNode of nodes) {
    if (
      typeof rawNode !== 'object'
      || rawNode === null
      || Array.isArray(rawNode)
      || Reflect.get(rawNode, 'type') !== 'agent'
    ) {
      continue;
    }
    const executorId = requireString(
      Reflect.get(rawNode, 'executorId'),
      'agent node executor is required',
    );
    const requested = input.requestedConfigs[executorId];
    if (requested === undefined || requested.executorId !== executorId) {
      throw new Error(`execution config mismatch for ${executorId}`);
    }
    const nodeWriteScope = requireStringArray(
      Reflect.get(rawNode, 'writeScope'),
      'node write scope is invalid',
    );
    const requestedWriteScope = requireStringArray(
      requested.writeScope,
      'execution config write scope is invalid',
    );
    if (requestedWriteScope.some((scope) => !nodeWriteScope.includes(scope))) {
      throw new Error(`write scope mismatch for ${executorId}`);
    }
    const modelConfigId = requireString(
      requested.modelConfigId,
      'model config reference is required',
    );
    const found = await input.executionCatalog.getModelConfig(modelConfigId);
    if (found === undefined) throw new Error(`unknown model config: ${modelConfigId}`);
    const modelConfig = validateModelConfig(found);
    if (modelConfig.id !== modelConfigId) {
      throw new Error(`model config ID mismatch: ${modelConfigId}`);
    }
    const adapter = input.adapterRegistry.get(modelConfig.adapterKind);
    if (adapter === undefined) {
      throw new Error(`unknown adapter kind: ${modelConfig.adapterKind}`);
    }
    const capabilities = structuredClone(await adapter.probe(modelConfig));
    assertCapabilities(capabilities, modelConfig.toolProfile);
    const effectiveWithoutHash = {
      executorId,
      modelConfigId,
      writeScope: [...requestedWriteScope],
      adapterKind: modelConfig.adapterKind,
      executable: modelConfig.executable,
      model: modelConfig.model,
      timeoutMs: modelConfig.timeoutMs,
      environmentRefs: [...modelConfig.environmentRefs],
      toolProfile: modelConfig.toolProfile,
      adapterOptions: structuredClone(modelConfig.adapterOptions),
      detectedCliVersion: capabilities.cliVersion,
      capabilities,
    };
    result[executorId] = {
      ...effectiveWithoutHash,
      configHash: canonicalHash(effectiveWithoutHash, '1'),
    };
  }
  if (Object.keys(result).length !== Object.keys(input.requestedConfigs).length) {
    throw new Error('execution config does not match frozen agent nodes');
  }
  return result;
}
