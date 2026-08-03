export interface ExecutionProfileReference {
  readonly modelConfigId: string;
  readonly adapterKind: 'codex' | 'claude_code';
  readonly toolProfile: 'read_only' | 'workspace_writer';
}

export function createExecutionProfileCatalog(
  profiles: Readonly<Record<string, ExecutionProfileReference>>,
): {
  readonly resolve: (executorId: string) => ExecutionProfileReference;
} {
  const frozenProfiles = structuredClone(profiles);
  return Object.freeze({
    resolve(executorId: string) {
      const profile = frozenProfiles[executorId];
      if (profile === undefined) {
        throw new Error(`unknown execution profile catalog entry: ${executorId}`);
      }
      return Object.freeze(structuredClone(profile));
    },
  });
}

export function adapterKindFromFrozenConfig(
  config: Readonly<Record<string, unknown>>,
): 'codex' | 'claude_code' {
  if (config.adapterKind === 'codex' || config.adapterKind === 'claude_code') {
    return config.adapterKind;
  }
  throw new Error('frozen execution config has no supported adapter kind');
}
