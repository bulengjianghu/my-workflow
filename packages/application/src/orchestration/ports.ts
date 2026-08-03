export type JsonObject = Readonly<Record<string, unknown>>;

export type AdapterKind = 'codex' | 'claude_code';
export type ToolProfile = 'read_only' | 'workspace_writer';

export interface ExecutionCapabilities {
  readonly executable: boolean;
  readonly cliVersion: string;
  readonly authenticated: boolean | 'unknown';
  readonly structuredOutput: boolean;
  readonly sessionStart: boolean;
  readonly sessionResume: boolean;
  readonly readOnlyStart: boolean;
  readonly readOnlyResume: boolean;
  readonly workspaceWriterStart: boolean;
  readonly workspaceWriterResume: boolean;
  readonly resumePreservesToolProfile: boolean;
  readonly processGroupCancellation: boolean;
}

export interface ModelConfig {
  readonly id: string;
  readonly adapterKind: AdapterKind;
  readonly executable: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly environmentRefs: readonly string[];
  readonly toolProfile: ToolProfile;
  readonly adapterOptions: Readonly<Record<string, unknown>>;
}

export interface ExecutionConfigCatalog {
  getModelConfig(modelConfigId: string): Promise<ModelConfig | undefined>;
}

export interface ExecutionAdapter {
  readonly kind: AdapterKind;
  probe(config: ModelConfig): Promise<ExecutionCapabilities>;
}

export interface AdapterRegistry {
  get(adapterKind: string): ExecutionAdapter | undefined;
}

export interface StoredEffect {
  readonly intent: unknown;
  readonly result: unknown | null;
}

export interface StoredRunFacts {
  readonly runId: string;
  readonly version: number;
  readonly snapshot: unknown;
  readonly state: unknown;
  readonly audit: readonly unknown[];
  readonly effects?: readonly StoredEffect[];
  readonly runResult?: unknown;
  readonly revision?: unknown;
  readonly activations?: readonly unknown[];
  readonly attempts?: readonly unknown[];
  readonly records?: unknown;
}

export interface EffectTransition {
  readonly runId: string;
  readonly expectedVersion: number;
  readonly nextState: unknown;
  readonly audit: JsonObject & { readonly sequence: number };
  readonly additionalAudit?: readonly (
    JsonObject & { readonly sequence: number }
  )[];
  readonly effectIntent?: JsonObject;
  readonly effectResult?: JsonObject;
  readonly runResult?: unknown;
  readonly activations?: readonly unknown[];
  readonly attempts?: readonly unknown[];
  readonly records?: unknown;
}

export interface RunOrchestrationStore {
  getRun(runId: string): Promise<StoredRunFacts | undefined>;
  commitEffectTransition(input: EffectTransition): Promise<StoredRunFacts>;
  requestCancellation?(input: {
    readonly runId: string;
    readonly effectId?: string;
  }): Promise<void>;
}

export interface RunEffectExecutor {
  execute(input: {
    readonly run: StoredRunFacts;
    readonly effect: JsonObject;
    readonly decision: JsonObject;
  }): Promise<JsonObject>;
}

export interface RunLeaseStore {
  acquireRunLease?(input: {
    readonly runId: string;
    readonly ownerId: string;
    readonly acquiredAt: string;
    readonly expiresAt: string;
  }): Promise<{
    readonly acquired: boolean;
    readonly ownerId: string;
    readonly expiresAt: string;
    readonly leaseToken?: string;
    readonly generation?: number;
  }>;
  renewRunLease?(input: {
    readonly runId: string;
    readonly ownerId: string;
    readonly expectedExpiresAt: string;
    readonly renewedAt: string;
    readonly expiresAt: string;
    readonly leaseToken?: string;
    readonly generation?: number;
  }): Promise<{
    readonly renewed: boolean;
    readonly expiresAt: string;
    readonly leaseToken?: string;
    readonly generation?: number;
  }>;
  releaseRunLease?(input: {
    readonly runId: string;
    readonly ownerId: string;
    readonly leaseToken?: string;
    readonly generation?: number;
  }): Promise<{ readonly released: boolean }>;
  listRecoverableRuns?(input: {
    readonly now: string;
  }): Promise<StoredRunFacts[]>;
  getRunOwnership?(runId: string): Promise<{
    readonly runId: string;
    readonly utilityOwnerId: string;
  } | undefined>;
}

export interface CommandClaimStore {
  claimCommand(input: {
    readonly commandId: string;
    readonly requestHash: string;
  }): Promise<
    | {
      readonly disposition: 'execute';
      readonly effectId: string;
      readonly runId?: string;
    }
    | { readonly disposition: 'replay'; readonly result: unknown }
    | { readonly disposition: 'wait'; readonly result: Promise<unknown> }
  >;
  getCommandResult(commandId: string, requestHash?: string): Promise<unknown>;
  completeCommand(input: {
    readonly commandId: string;
    readonly result: unknown;
  }): Promise<void>;
  failCommand?(input: { readonly commandId: string }): Promise<void>;
}
