import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nodeOutcomeSchema } from '@my-workflow/contracts';
import { z } from 'zod';

const nodeOutcomeWireSchema = z.strictObject({
  schemaVersion: z.literal('1'),
  type: z.enum([
    'completed',
    'collaboration_requested',
    'waiting_for_user',
    'failed',
    'cancelled',
  ]),
  completed: z.strictObject({
    summary: z.string(),
    dataJson: z.string(),
    commitProposalJson: z.string().nullable(),
  }).nullable(),
  collaborationRequested: z.strictObject({
    issueJson: z.string(),
  }).nullable(),
  waitingForUser: z.strictObject({
    question: z.string(),
  }).nullable(),
  failed: z.strictObject({
    code: z.string(),
    message: z.string(),
  }).nullable(),
  cancelled: z.strictObject({
    reason: z.string().nullable(),
  }).nullable(),
});

export const NODE_OUTCOME_WIRE_JSON_SCHEMA = z.toJSONSchema(nodeOutcomeWireSchema, {
  target: 'draft-2020-12',
});
export const NODE_OUTCOME_WIRE_JSON = JSON.stringify(
  NODE_OUTCOME_WIRE_JSON_SCHEMA,
);

function parsedJson(value: string, label: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
}

function projectWireOutcome(value: unknown): unknown {
  const wire = nodeOutcomeWireSchema.parse(value);
  const branches = {
    completed: wire.completed,
    collaboration_requested: wire.collaborationRequested,
    waiting_for_user: wire.waitingForUser,
    failed: wire.failed,
    cancelled: wire.cancelled,
  } as const;
  if (
    Object.entries(branches).some(([type, branch]) =>
      (type === wire.type) !== (branch !== null))
  ) {
    throw new Error('structured outcome wire branch does not match its type');
  }
  switch (wire.type) {
    case 'completed': {
      const completed = wire.completed!;
      return {
        schemaVersion: '1',
        type: 'completed',
        output: {
          summary: completed.summary,
          data: parsedJson(completed.dataJson, 'completed.dataJson'),
        },
        ...(completed.commitProposalJson === null
          ? {}
          : {
              commitProposal: parsedJson(
                completed.commitProposalJson,
                'completed.commitProposalJson',
              ),
            }),
      };
    }
    case 'collaboration_requested':
      return {
        schemaVersion: '1',
        type: 'collaboration_requested',
        issue: parsedJson(
          wire.collaborationRequested!.issueJson,
          'collaborationRequested.issueJson',
        ),
      };
    case 'waiting_for_user':
      return {
        schemaVersion: '1',
        type: 'waiting_for_user',
        question: wire.waitingForUser!.question,
      };
    case 'failed':
      return {
        schemaVersion: '1',
        type: 'failed',
        code: wire.failed!.code,
        message: wire.failed!.message,
      };
    case 'cancelled':
      return {
        schemaVersion: '1',
        type: 'cancelled',
        ...(wire.cancelled!.reason === null ? {} : { reason: wire.cancelled!.reason }),
      };
  }
}

export function projectNodeOutcomeWire(value: unknown) {
  return nodeOutcomeSchema.parse(projectWireOutcome(value));
}

export class FileStructuredOutcomeChannel {
  #directory: string | undefined;
  #outcomePath: string | undefined;

  constructor(readonly options: {
    readonly managedRoot: string;
    readonly maxBytes?: number;
  }) {}

  async prepare(): Promise<{
    readonly schemaPath: string;
    readonly outcomePath: string;
  }> {
    if (this.#directory !== undefined) {
      throw new Error('structured outcome channel is already prepared');
    }
    await mkdir(this.options.managedRoot, { recursive: true });
    const directory = await mkdtemp(join(this.options.managedRoot, 'codex-outcome-'));
    const schemaPath = join(directory, 'node-outcome.schema.json');
    const outcomePath = join(directory, 'node-outcome.json');
    await writeFile(schemaPath, NODE_OUTCOME_WIRE_JSON, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    this.#directory = directory;
    this.#outcomePath = outcomePath;
    return { schemaPath, outcomePath };
  }

  async readOne(): Promise<unknown> {
    const directory = this.#directory;
    const outcomePath = this.#outcomePath;
    if (directory === undefined || outcomePath === undefined) {
      throw new Error('structured outcome channel has not been prepared');
    }
    try {
      const content = await readFile(outcomePath);
      if (content.byteLength === 0 || content.byteLength > (this.options.maxBytes ?? 1024 * 1024)) {
        throw new Error('structured outcome file violates its byte limit');
      }
      const wire = JSON.parse(content.toString('utf8')) as unknown;
      return projectNodeOutcomeWire(wire);
    } finally {
      this.#directory = undefined;
      this.#outcomePath = undefined;
      await rm(directory, { recursive: true, force: true });
    }
  }

  async discard(): Promise<void> {
    const directory = this.#directory;
    this.#directory = undefined;
    this.#outcomePath = undefined;
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
