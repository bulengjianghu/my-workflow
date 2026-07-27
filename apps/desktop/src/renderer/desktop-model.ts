type JsonRecord = Readonly<Record<string, unknown>>;

interface ValidationIssue {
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
  for (const issue of issues) {
    const path = issue.path.map(String).join('.');
    (fieldErrors[path] ??= []).push(issue.message);
  }
  const revision = input.revision === undefined
    ? undefined
    : deepFreeze(structuredClone(input.revision));

  return {
    revision,
    fieldErrors: deepFreeze(fieldErrors),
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
  return {
    prepare: (input: unknown) => invoke('prepareRun', input),
    previewPrompt: (input: unknown) => invoke('previewPrompt', input),
    start: (input: unknown) => invoke('startRun', input),
    cancel: (input: unknown) => invoke('cancelRun', input),
    decide: (input: unknown) => invoke('submitHumanDecision', input),
  };
}
