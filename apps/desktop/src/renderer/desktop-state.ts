type JsonRecord = Readonly<Record<string, unknown>>;
type ApiOperation = (input: unknown) => Promise<unknown>;

interface DesktopApi {
  readonly validateDefinition: ApiOperation;
  readonly createDefinitionRevision: ApiOperation;
  readonly getDefinitionRevision: ApiOperation;
  readonly prepareRun: ApiOperation;
  readonly previewPrompt: ApiOperation;
  readonly startRun: ApiOperation;
  readonly cancelRun: ApiOperation;
  readonly submitHumanDecision: ApiOperation;
  readonly getRunDetail: ApiOperation;
  readonly exportRunMarkdown: ApiOperation;
}

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function freeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
}

function fieldErrors(value: unknown): Readonly<Record<string, readonly string[]>> {
  const issues: readonly unknown[] = Array.isArray(record(value).issues)
    ? record(value).issues as readonly unknown[]
    : [];
  const result: Record<string, string[]> = {};
  for (const candidate of issues) {
    const issue = record(candidate);
    if (!Array.isArray(issue.path) || typeof issue.message !== 'string') continue;
    const path = issue.path.map(String).join('.');
    (result[path] ??= []).push(issue.message);
  }
  return freeze(result);
}

export function createDesktopRendererState(api: DesktopApi) {
  const listeners = new Set<() => void>();
  let state: JsonRecord = freeze({
    fieldErrors: {},
    revision: null,
    preparedRun: null,
    promptPreview: null,
    run: null,
    decisionResult: null,
    runDetail: null,
    exportResult: null,
    runError: null,
  });
  const update = (changes: JsonRecord): void => {
    state = freeze({ ...state, ...structuredClone(changes) });
    for (const listener of listeners) listener();
  };
  const runId = (): string => {
    const candidate = record(state.run).runId ?? record(state.preparedRun).runId;
    if (typeof candidate !== 'string' || candidate.length === 0) {
      throw new Error('Desktop run has not been prepared');
    }
    return candidate;
  };
  const operation = async (
    execute: () => Promise<unknown>,
    changes: (result: unknown) => JsonRecord,
  ): Promise<void> => {
    try {
      const result = await execute();
      update({ ...changes(result), runError: null });
    } catch (error) {
      update({
        runError: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  return {
    adoptRun(runId: string): void {
      if (runId.length === 0) throw new Error('Desktop run ID is required');
      update({ preparedRun: { runId }, run: { runId } });
    },
    async validateDefinition(input: unknown): Promise<void> {
      await operation(
        async () => api.validateDefinition(input),
        (result) => ({ fieldErrors: fieldErrors(result) }),
      );
    },
    async createRevision(input: unknown): Promise<void> {
      await operation(
        async () => api.createDefinitionRevision(input),
        (result) => ({ revision: freeze(structuredClone(record(result))) }),
      );
    },
    async prepareRun(input: unknown): Promise<void> {
      await operation(
        async () => api.prepareRun(input),
        (result) => ({
          preparedRun: record(result),
          run: record(result),
          runDetail: null,
          promptPreview: null,
          decisionResult: null,
          exportResult: null,
        }),
      );
    },
    async previewPrompt(input: unknown): Promise<void> {
      await operation(
        async () => api.previewPrompt({ runId: runId(), ...record(input) }),
        (result) => ({ promptPreview: record(result) }),
      );
    },
    async startRun(): Promise<void> {
      await operation(
        async () => api.startRun({ runId: runId() }),
        (result) => ({ run: record(result) }),
      );
    },
    async cancelRun(): Promise<void> {
      await operation(
        async () => api.cancelRun({ runId: runId() }),
        (result) => ({ run: record(result) }),
      );
    },
    async submitHumanDecision(input: unknown): Promise<void> {
      await operation(
        async () => api.submitHumanDecision({
          runId: runId(),
          ...record(input),
        }),
        (result) => ({ decisionResult: record(result), run: record(result) }),
      );
    },
    async refreshRunDetail(): Promise<void> {
      await operation(
        async () => api.getRunDetail({ runId: runId() }),
        (result) => ({ runDetail: record(result) }),
      );
    },
    async exportMarkdown(): Promise<void> {
      await operation(
        async () => api.exportRunMarkdown({
          runId: runId(),
          destination: 'report.md',
        }),
        (result) => ({ exportResult: record(result) }),
      );
    },
    snapshot: (): JsonRecord => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
