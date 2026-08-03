type JsonRecord = Readonly<Record<string, unknown>>;

interface ValidationIssue {
  readonly code?: string;
  readonly path: readonly (string | number)[];
  readonly message: string;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function cloneRecords(value: unknown): JsonRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is JsonRecord =>
        typeof item === 'object' && item !== null && !Array.isArray(item),
    )
    .map((item) => structuredClone(item));
}

export function createWorkflowEditorModel(input: JsonRecord) {
  const nodes = cloneRecords(input.nodes);
  const executionProfileCatalog =
    typeof input.executionProfileCatalog === 'object'
    && input.executionProfileCatalog !== null
    && !Array.isArray(input.executionProfileCatalog)
      ? structuredClone(input.executionProfileCatalog) as Record<string, JsonRecord>
      : {};
  const issues = Array.isArray(input.issues)
    ? input.issues.filter(
        (issue): issue is ValidationIssue =>
          typeof issue === 'object'
          && issue !== null
          && Array.isArray((issue as Partial<ValidationIssue>).path)
          && typeof (issue as Partial<ValidationIssue>).message === 'string',
      )
    : [];
  const fieldErrors: Record<string, string[]> = {};
  const fieldIssues: Record<string, { readonly code: string; readonly message: string }[]> = {};
  for (const issue of issues) {
    const path = issue.path.map(String).join('.');
    (fieldErrors[path] ??= []).push(issue.message);
    (fieldIssues[path] ??= []).push({
      code: issue.code ?? 'VALIDATION_ERROR',
      message: issue.message,
    });
  }
  const revision = input.revision === undefined
    ? undefined
    : deepFreeze(structuredClone(input.revision));

  return {
    revision,
    valid: issues.length === 0,
    fieldErrors: deepFreeze(fieldErrors),
    fieldIssues: deepFreeze(fieldIssues),
    executionProfileFor(nodeId: string): JsonRecord | undefined {
      const node = nodes.find(({ id }) => id === nodeId);
      const executorId = node?.executorId;
      if (typeof executorId !== 'string') return undefined;
      const profile = executionProfileCatalog[executorId];
      return profile === undefined
        ? undefined
        : deepFreeze(structuredClone(profile));
    },
    addNode(node: unknown): void {
      if (typeof node !== 'object' || node === null || Array.isArray(node)) {
        throw new Error('workflow node must be a structured object');
      }
      nodes.push(structuredClone(node as JsonRecord));
    },
    removeNode(nodeId: string): void {
      const index = nodes.findIndex(({ id }) => id === nodeId);
      if (index >= 0) nodes.splice(index, 1);
    },
    moveNode(nodeId: string, targetIndex: number): void {
      const sourceIndex = nodes.findIndex(({ id }) => id === nodeId);
      if (sourceIndex < 0) throw new Error('workflow node was not found');
      if (
        !Number.isSafeInteger(targetIndex)
        || targetIndex < 0
        || targetIndex >= nodes.length
      ) {
        throw new Error('workflow node target index is outside the list');
      }
      const [node] = nodes.splice(sourceIndex, 1);
      if (node !== undefined) nodes.splice(targetIndex, 0, node);
    },
    snapshot(): { readonly nodes: readonly JsonRecord[] } {
      return deepFreeze({ nodes: structuredClone(nodes) });
    },
  };
}

export function createRunController(api: JsonRecord) {
  const invoke = (name: string, input: unknown): Promise<unknown> => {
    const operation = api[name];
    if (typeof operation !== 'function') {
      throw new Error(`Desktop API ${name} is unavailable`);
    }
    return Promise.resolve(operation(input));
  };
  const sanitizePrepareInput = (input: unknown): unknown => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return input;
    }
    const command = structuredClone(input) as Record<string, unknown>;
    const executionConfigs = command.executionConfigs;
    if (
      typeof executionConfigs === 'object'
      && executionConfigs !== null
      && !Array.isArray(executionConfigs)
    ) {
      command.executionConfigs = Object.fromEntries(
        Object.entries(executionConfigs).flatMap(([executorId, value]) => {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            return [];
          }
          const config = value as Record<string, unknown>;
          return [[executorId, {
            ...(typeof config.executorId === 'string'
              ? { executorId: config.executorId }
              : {}),
            ...(typeof config.modelConfigId === 'string'
              ? { modelConfigId: config.modelConfigId }
              : {}),
            ...(Array.isArray(config.writeScope)
              ? { writeScope: config.writeScope.filter(
                  (scope): scope is string => typeof scope === 'string',
                ) }
              : {}),
          }]];
        }),
      );
    }
    return command;
  };
  return {
    prepare: (input: unknown) => invoke('prepareRun', sanitizePrepareInput(input)),
    previewPrompt: (input: unknown) => invoke('previewPrompt', input),
    start: (input: unknown) => invoke('startRun', input),
    cancel: (input: unknown) => invoke('cancelRun', input),
    decide: (input: unknown) => invoke('submitHumanDecision', input),
  };
}
