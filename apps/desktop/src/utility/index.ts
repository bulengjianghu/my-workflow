interface RuntimeSchema {
  parse(payload: unknown): unknown;
}

interface UtilityDependencies {
  readonly senderPolicy: {
    isAllowed(senderId: number): boolean;
  };
  readonly ownershipPort: {
    assertRunOwned(input: {
      readonly runId: string;
      readonly senderId: number;
    }): Promise<void> | void;
  };
  readonly schemas: Readonly<Record<string, RuntimeSchema>>;
  readonly useCases: Readonly<
    Record<string, (payload: unknown) => Promise<unknown> | unknown>
  >;
}

const RUN_CHANNELS = new Set([
  'run:start',
  'run:cancel',
  'run:submit-human-decision',
  'run:get-detail',
  'run:export-markdown',
]);

function runIdOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  const runId = Reflect.get(payload, 'runId');
  return typeof runId === 'string' && runId.length > 0 ? runId : undefined;
}

export function createUtilityRequestHandler(
  dependencies: UtilityDependencies,
) {
  return async (request: {
    readonly senderId: number;
    readonly channel: string;
    readonly payload: unknown;
  }): Promise<unknown> => {
    if (!dependencies.senderPolicy.isAllowed(request.senderId)) {
      throw new Error('unauthorized Desktop request sender');
    }
    const schema = dependencies.schemas[request.channel];
    const useCase = dependencies.useCases[request.channel];
    if (schema === undefined || useCase === undefined) {
      throw new Error('unknown or disallowed Desktop request channel');
    }
    const payload = schema.parse(request.payload);
    if (RUN_CHANNELS.has(request.channel)) {
      const runId = runIdOf(payload);
      if (runId === undefined) throw new Error('run command schema requires runId');
      await dependencies.ownershipPort.assertRunOwned({
        runId,
        senderId: request.senderId,
      });
    }
    return useCase(payload);
  };
}
