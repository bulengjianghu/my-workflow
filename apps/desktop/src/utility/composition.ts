import { z } from 'zod';

import { createUtilityRequestHandler } from './index.js';

const schemaVersion = z.literal('1');
const identifier = z.string().min(1);
const payload = z.unknown();

const schemas = Object.freeze({
  'definition:validate': z.strictObject({
    schemaVersion,
    definition: payload,
  }),
  'definition:create-revision': z.strictObject({
    schemaVersion,
    idempotencyKey: identifier,
    definition: payload,
  }),
  'definition:get-revision': z.strictObject({
    schemaVersion,
    revisionId: identifier,
  }),
  'run:prepare': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    idempotencyKey: identifier.optional(),
    revisionId: identifier,
    revisionContentHash: z.string().optional(),
    project: z.unknown().optional(),
    executionConfigs: z.unknown().optional(),
    inputs: z.unknown().optional(),
    context: z.unknown().optional(),
    securityPolicyId: identifier.optional(),
    gateDefinitions: z.unknown().optional(),
    bootstrapDefinitions: z.unknown().optional(),
    bootstrapDefinitionId: identifier.optional(),
  }),
  'prompt:preview': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    runId: identifier,
    nodeId: identifier,
  }),
  'run:start': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    idempotencyKey: identifier.optional(),
    runId: identifier,
  }),
  'run:cancel': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    idempotencyKey: identifier.optional(),
    runId: identifier,
    reason: z.string().optional(),
  }),
  'run:submit-human-decision': z.union([
    z.strictObject({
      schemaVersion: schemaVersion.optional(),
      idempotencyKey: identifier.optional(),
      runId: identifier,
      response: z.strictObject({
        schemaVersion,
        decisionPointId: identifier,
        optionId: identifier,
        idempotencyKey: identifier,
        input: z.string().optional(),
      }),
    }),
    z.strictObject({
      runId: identifier,
      decisionPointId: identifier,
      optionId: identifier,
      input: z.string().optional(),
    }),
  ]),
  'run:get-detail': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    runId: identifier,
  }),
  'run:export-markdown': z.strictObject({
    schemaVersion: schemaVersion.optional(),
    runId: identifier,
    destination: z.literal('report.md'),
  }),
});

type DesktopChannel = keyof typeof schemas;
type AsyncOperation = (input: unknown) => Promise<unknown>;

export interface DesktopUtilityCompositionDependencies {
  readonly utilityOwnerId: string;
  readonly senderPolicy: { isAllowed(senderId: number): boolean };
  readonly runOwnership: {
    claim(runId: string, ownerId: string): Promise<void>;
    assertOwned(runId: string, ownerId: string): Promise<void>;
  };
  readonly definition: {
    validate: AsyncOperation;
    createRevision: AsyncOperation;
    getRevision: AsyncOperation;
  };
  readonly run: {
    prepare: AsyncOperation;
    start: AsyncOperation;
    cancel: AsyncOperation;
    submitDecision: AsyncOperation;
  };
  readonly prompt: { preview: AsyncOperation };
  readonly review: {
    getRunDetail: AsyncOperation;
    exportMarkdown: AsyncOperation;
  };
}

function runIdOf(value: unknown): string {
  if (typeof value !== 'object' || value === null) {
    throw new Error('run use case result schema is invalid');
  }
  const runId = Reflect.get(value, 'runId');
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('run use case result requires runId');
  }
  return runId;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

const sensitiveResponseKey = /^(?:api[_-]?key|credential(?:s)?|password|secret|sessionRef|token)$/iu;

function sanitizedClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizedClone);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) =>
      sensitiveResponseKey.test(key) ? [] : [[key, sanitizedClone(child)]]),
  );
}

export function createDesktopUtilityComposition(
  dependencies: DesktopUtilityCompositionDependencies,
) {
  if (dependencies.utilityOwnerId.length === 0) {
    throw new Error('Desktop Utility owner ID is required');
  }
  const owned = (operation: AsyncOperation): AsyncOperation =>
    async (input) => {
      const command = input as Readonly<Record<string, unknown>>;
      const runId = typeof command.runId === 'string' ? command.runId : '';
      return operation({
      ...command,
      schemaVersion: command.schemaVersion ?? '1',
      idempotencyKey: command.idempotencyKey
        ?? `desktop:${operation.name || 'command'}:${runId}`,
      utilityOwnerId: dependencies.utilityOwnerId,
      });
    };
  const useCases: Readonly<Record<DesktopChannel, AsyncOperation>> = {
    'definition:validate': dependencies.definition.validate,
    'definition:create-revision': dependencies.definition.createRevision,
    'definition:get-revision': async (input) =>
      deepFreeze(structuredClone(await dependencies.definition.getRevision(input))),
    'run:prepare': async (input) => {
      const command = input as Readonly<Record<string, unknown>>;
      const result = await owned(dependencies.run.prepare)({
        ...command,
        idempotencyKey: command.idempotencyKey
          ?? `desktop:prepare:${String(command.revisionId)}`,
      });
      await dependencies.runOwnership.claim(
        runIdOf(result),
        dependencies.utilityOwnerId,
      );
      return result;
    },
    'prompt:preview': async (input) =>
      deepFreeze(sanitizedClone(await dependencies.prompt.preview(input))),
    'run:start': owned(dependencies.run.start),
    'run:cancel': owned(dependencies.run.cancel),
    'run:submit-human-decision': async (input) => {
      const command = input as Readonly<Record<string, unknown>>;
      if (command.response !== undefined) {
        return owned(dependencies.run.submitDecision)(command);
      }
      const decisionPointId = String(command.decisionPointId);
      const optionId = String(command.optionId);
      return owned(dependencies.run.submitDecision)({
        runId: command.runId,
        idempotencyKey: `desktop:decision:${decisionPointId}:${optionId}`,
        response: {
          schemaVersion: '1',
          decisionPointId,
          optionId,
          idempotencyKey: `desktop:decision:${decisionPointId}:${optionId}`,
          ...(command.input === undefined ? {} : { input: command.input }),
        },
      });
    },
    'run:get-detail': dependencies.review.getRunDetail,
    'run:export-markdown': dependencies.review.exportMarkdown,
  };
  const handler = createUtilityRequestHandler({
    senderPolicy: dependencies.senderPolicy,
    ownershipPort: {
      assertRunOwned: async ({ runId }) => {
        await dependencies.runOwnership.assertOwned(
          runId,
          dependencies.utilityOwnerId,
        );
      },
    },
    schemas,
    useCases,
  });
  return Object.freeze({
    utilityOwnerId: dependencies.utilityOwnerId,
    channels: Object.freeze(Object.keys(schemas) as DesktopChannel[]),
    schemas,
    handle: handler,
  });
}
