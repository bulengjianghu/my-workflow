import { terminateDetachedProcessTree } from './process-supervisor.js';

interface ProcessResult {
  readonly cancelled: boolean;
  readonly survivingProcessIds: readonly number[];
}

interface ManagedEntry {
  readonly runId: string;
  readonly effectId: string;
  readonly activationId?: string;
  readonly attemptId?: string;
  readonly abortController: AbortController;
  readonly started: Promise<void>;
  readonly completion: Promise<ProcessResult>;
  resolveStarted(): void;
  rejectStarted(error: unknown): void;
  resolveCompletion(result: ProcessResult): void;
  rejectCompletion(error: unknown): void;
  processId?: string;
  processGroupId?: number;
}

export function createManagedProcessController(dependencies: {
  readonly recordProcessStarted: (fact: {
    readonly runId: string;
    readonly effectId: string;
    readonly processId: string;
    readonly processGroupId: number;
    readonly activationId?: string;
    readonly attemptId?: string;
    readonly startedAt: string;
  }) => Promise<void>;
  readonly requestCancellation: (input: {
    readonly runId: string;
    readonly effectId: string;
  }) => Promise<void>;
  readonly readActiveProcess?: (runId: string) => Promise<{
    readonly effectId: string;
    readonly processId: string;
    readonly processGroupId: number;
  } | undefined>;
  readonly clock?: () => Date;
}) {
  const entries = new Map<string, ManagedEntry>();
  const clock = dependencies.clock ?? (() => new Date());

  return {
    begin(input: {
      readonly runId: string;
      readonly effectId: string;
      readonly activationId?: string;
      readonly attemptId?: string;
    }) {
      if (entries.has(input.effectId)) {
        throw new Error(`process effect is already managed: ${input.effectId}`);
      }
      let resolveStarted!: () => void;
      let rejectStarted!: (error: unknown) => void;
      const started = new Promise<void>((resolve, reject) => {
        resolveStarted = resolve;
        rejectStarted = reject;
      });
      void started.catch(() => undefined);
      let resolveCompletion!: (result: ProcessResult) => void;
      let rejectCompletion!: (error: unknown) => void;
      const completion = new Promise<ProcessResult>((resolve, reject) => {
        resolveCompletion = resolve;
        rejectCompletion = reject;
      });
      void completion.catch(() => undefined);
      const entry: ManagedEntry = {
        ...input,
        abortController: new AbortController(),
        started,
        completion,
        resolveStarted,
        rejectStarted,
        resolveCompletion,
        rejectCompletion,
      };
      entries.set(input.effectId, entry);
      return {
        signal: entry.abortController.signal,
        started,
        onSpawn: async (fact: {
          readonly processId: string;
          readonly processGroupId: number;
        }): Promise<void> => {
          entry.processId = fact.processId;
          entry.processGroupId = fact.processGroupId;
          try {
            await dependencies.recordProcessStarted({
              ...input,
              ...fact,
              startedAt: clock().toISOString(),
            });
            entry.resolveStarted();
          } catch (error) {
            entry.rejectStarted(error);
            throw error;
          }
        },
        complete(result: ProcessResult): void {
          entry.resolveCompletion(result);
          entries.delete(input.effectId);
        },
        fail(error: unknown): void {
          entry.rejectStarted(error);
          entry.rejectCompletion(error);
          entries.delete(input.effectId);
        },
      };
    },

    async terminateProcessTree(input: {
      readonly runId: string;
      readonly effectId: string;
      readonly processId?: string;
      readonly processGroupId?: number;
    }): Promise<{
      readonly ownershipConfirmed: boolean;
      readonly survivingProcessIds: readonly number[];
      readonly signals: readonly string[];
    }> {
      const entry = entries.get(input.effectId);
      const persisted = entry === undefined
        ? await dependencies.readActiveProcess?.(input.runId)
        : undefined;
      const owner = entry ?? persisted;
      const ownershipConfirmed = owner !== undefined
        && (entry === undefined || entry.runId === input.runId)
        && owner.effectId === input.effectId
        && (
          input.processId === undefined
          || owner.processId === input.processId
        )
        && (
          input.processGroupId === undefined
          || owner.processGroupId === input.processGroupId
        );
      if (!ownershipConfirmed || owner === undefined) {
        return {
          ownershipConfirmed: false,
          survivingProcessIds: [],
          signals: [],
        };
      }
      await dependencies.requestCancellation({
        runId: input.runId,
        effectId: input.effectId,
      });
      if (entry === undefined) {
        return {
          ownershipConfirmed: true,
          ...await terminateDetachedProcessTree({
            processGroupId: persisted!.processGroupId,
          }),
        };
      }
      entry.abortController.abort();
      const result = await entry.completion;
      entries.delete(input.effectId);
      return {
        ownershipConfirmed: true,
        survivingProcessIds: result.survivingProcessIds,
        signals: result.cancelled ? ['SIGTERM', 'SIGKILL'] : [],
      };
    },
  };
}
