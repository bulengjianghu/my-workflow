import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { canonicalHash, canonicalJson } from '@my-workflow/core';

interface StoredRun {
  readonly runId: string;
  readonly version: number;
  readonly snapshot: unknown;
  readonly state: unknown;
  readonly audit: readonly unknown[];
  readonly effects: readonly {
    readonly intent: unknown;
    readonly result: unknown | null;
  }[];
  readonly runResult?: unknown;
  readonly activations?: readonly unknown[];
  readonly attempts?: readonly unknown[];
  readonly records?: unknown;
}

const MIGRATION_VERSION = 1;
const MIGRATION_SOURCE = `
  CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL,
    state_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_records (
    run_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    record_json TEXT NOT NULL,
    PRIMARY KEY (run_id, sequence),
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS commands (
    command_id TEXT PRIMARY KEY,
    request_json TEXT NOT NULL,
    result_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS executor_sessions (
    run_id TEXT NOT NULL,
    executor_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    session_json TEXT NOT NULL,
    PRIMARY KEY (run_id, executor_id),
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS command_claims (
    command_id TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    effect_id TEXT NOT NULL,
    run_id TEXT,
    result_json TEXT
  );
`;

const ORCHESTRATION_MIGRATION_VERSION = 1;
const ORCHESTRATION_MIGRATION_SOURCE = `
  CREATE TABLE IF NOT EXISTS effect_records (
    run_id TEXT NOT NULL,
    effect_id TEXT NOT NULL,
    intent_json TEXT NOT NULL,
    result_json TEXT,
    PRIMARY KEY (run_id, effect_id),
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS run_results (
    run_id TEXT PRIMARY KEY,
    result_json TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS run_leases (
    run_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    acquired_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    lease_token TEXT NOT NULL,
    generation INTEGER NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS run_ownership (
    run_id TEXT PRIMARY KEY,
    utility_owner_id TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
  CREATE TABLE IF NOT EXISTS run_workflow_facts (
    run_id TEXT PRIMARY KEY,
    activations_json TEXT NOT NULL,
    attempts_json TEXT NOT NULL,
    records_json TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
`;

const CONTROL_MIGRATION_VERSION = 1;
const CONTROL_MIGRATION_SOURCE = `
  CREATE TABLE IF NOT EXISTS run_process_control (
    run_id TEXT PRIMARY KEY,
    effect_id TEXT NOT NULL,
    process_id TEXT,
    process_group_id INTEGER,
    activation_id TEXT,
    attempt_id TEXT,
    started_at TEXT,
    cancellation_requested INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (run_id) REFERENCES runs(run_id)
  );
`;

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function requiredString(
  value: Readonly<Record<string, unknown>>,
  field: string,
): string {
  const result = value[field];
  if (typeof result !== 'string' || result.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return result;
}

function ownershipFromSnapshot(snapshot: unknown): string | undefined {
  const owner = asRecord(snapshot).utilityOwnerId;
  return typeof owner === 'string' && owner.length > 0 ? owner : undefined;
}

function ensureLeaseWindow(start: string, end: string): void {
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  if (
    !Number.isFinite(startTime)
    || !Number.isFinite(endTime)
    || endTime <= startTime
  ) {
    throw new Error('run lease requires a valid increasing RFC 3339 window');
  }
}

export class SqliteRunStore {
  readonly #database: Database.Database;
  readonly #pendingClaims = new Map<string, {
    readonly promise: Promise<unknown>;
    readonly resolve: (result: unknown) => void;
    readonly reject: (error: unknown) => void;
  }>();

  constructor(path: string) {
    this.#database = new Database(path);
  }

  initialize(): {
    readonly foreignKeys: boolean;
    readonly migrationVersion: number;
    readonly migrationChecksum: string;
  } {
    this.#database.pragma('journal_mode = WAL');
    this.#database.pragma('foreign_keys = ON');
    const checksum = canonicalHash({
      version: MIGRATION_VERSION,
      source: MIGRATION_SOURCE,
    }, '1');
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS schema_metadata (
        version INTEGER PRIMARY KEY,
        checksum TEXT NOT NULL
      );
    `);
    const existing = this.#database.prepare(
      'SELECT version, checksum FROM schema_metadata ORDER BY version DESC LIMIT 1',
    ).get() as { version: number; checksum: string } | undefined;
    if (existing !== undefined && existing.version > MIGRATION_VERSION) {
      throw new Error('database migration version is newer than this application');
    }
    if (
      existing?.version === MIGRATION_VERSION
      && existing.checksum !== checksum
    ) {
      throw new Error('migration checksum mismatch');
    }
    const migrate = this.#database.transaction(() => {
      this.#database.exec(MIGRATION_SOURCE);
      this.#database.prepare(
        'INSERT OR IGNORE INTO schema_metadata(version, checksum) VALUES (?, ?)',
      ).run(MIGRATION_VERSION, checksum);
      this.#database.exec(`
        CREATE TABLE IF NOT EXISTS orchestration_schema_metadata (
          version INTEGER PRIMARY KEY,
          checksum TEXT NOT NULL
        );
      `);
      const orchestrationChecksum = canonicalHash({
        version: ORCHESTRATION_MIGRATION_VERSION,
        source: ORCHESTRATION_MIGRATION_SOURCE,
      }, '1');
      const orchestrationMetadata = this.#database.prepare(
        'SELECT version, checksum FROM orchestration_schema_metadata ORDER BY version DESC LIMIT 1',
      ).get() as { version: number; checksum: string } | undefined;
      if (
        orchestrationMetadata !== undefined
        && (
          orchestrationMetadata.version !== ORCHESTRATION_MIGRATION_VERSION
          || orchestrationMetadata.checksum !== orchestrationChecksum
        )
      ) {
        throw new Error('orchestration migration checksum mismatch');
      }
      this.#database.exec(ORCHESTRATION_MIGRATION_SOURCE);
      this.#database.prepare(
        'INSERT OR IGNORE INTO orchestration_schema_metadata(version, checksum) VALUES (?, ?)',
      ).run(ORCHESTRATION_MIGRATION_VERSION, orchestrationChecksum);
      this.#database.exec(`
        CREATE TABLE IF NOT EXISTS control_schema_metadata (
          version INTEGER PRIMARY KEY,
          checksum TEXT NOT NULL
        );
      `);
      const controlChecksum = canonicalHash({
        version: CONTROL_MIGRATION_VERSION,
        source: CONTROL_MIGRATION_SOURCE,
      }, '1');
      const controlMetadata = this.#database.prepare(
        'SELECT version, checksum FROM control_schema_metadata ORDER BY version DESC LIMIT 1',
      ).get() as { version: number; checksum: string } | undefined;
      if (
        controlMetadata !== undefined
        && (
          controlMetadata.version !== CONTROL_MIGRATION_VERSION
          || controlMetadata.checksum !== controlChecksum
        )
      ) {
        throw new Error('control migration checksum mismatch');
      }
      this.#database.exec(CONTROL_MIGRATION_SOURCE);
      this.#database.prepare(
        'INSERT OR IGNORE INTO control_schema_metadata(version, checksum) VALUES (?, ?)',
      ).run(CONTROL_MIGRATION_VERSION, controlChecksum);
    });
    migrate();
    return {
      foreignKeys: true,
      migrationVersion: MIGRATION_VERSION,
      migrationChecksum: checksum,
    };
  }

  async createRun(input: {
    readonly commandId: string;
    readonly runId: string;
    readonly snapshot: unknown;
    readonly state: unknown;
    readonly audit: { readonly sequence: number };
    readonly commandResult?: unknown;
    readonly utilityOwnerId?: string;
    readonly activations?: readonly unknown[];
    readonly attempts?: readonly unknown[];
    readonly records?: unknown;
  }): Promise<StoredRun> {
    const requestJson = canonicalJson(input, '1');
    const transaction = this.#database.transaction(() => {
      const prior = this.#database.prepare(
        'SELECT request_json, result_json FROM commands WHERE command_id = ?',
      ).get(input.commandId) as {
        request_json: string;
        result_json: string;
      } | undefined;
      if (prior !== undefined) {
        if (prior.request_json !== requestJson) {
          throw new Error('idempotency command conflicts with prior content');
        }
        return JSON.parse(prior.result_json) as StoredRun;
      }
      this.#database.prepare(
        'INSERT INTO runs(run_id, version, snapshot_json, state_json) VALUES (?, 0, ?, ?)',
      ).run(input.runId, JSON.stringify(input.snapshot), JSON.stringify(input.state));
      this.#database.prepare(
        'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
      ).run(input.runId, input.audit.sequence, JSON.stringify(input.audit));
      const utilityOwnerId = input.utilityOwnerId
        ?? ownershipFromSnapshot(input.snapshot);
      if (utilityOwnerId !== undefined) {
        this.#database.prepare(
          'INSERT INTO run_ownership(run_id, utility_owner_id) VALUES (?, ?)',
        ).run(input.runId, utilityOwnerId);
      }
      if (
        input.activations !== undefined
        || input.attempts !== undefined
        || input.records !== undefined
      ) {
        this.#database.prepare(`
          INSERT INTO run_workflow_facts(
            run_id,
            activations_json,
            attempts_json,
            records_json
          )
          VALUES (?, ?, ?, ?)
        `).run(
          input.runId,
          JSON.stringify(input.activations ?? []),
          JSON.stringify(input.attempts ?? []),
          JSON.stringify(input.records ?? {}),
        );
      }
      const result: StoredRun = {
        runId: input.runId,
        version: 0,
        snapshot: input.snapshot,
        state: input.state,
        audit: [input.audit],
        effects: [],
        ...(input.activations === undefined
          ? {}
          : { activations: input.activations }),
        ...(input.attempts === undefined ? {} : { attempts: input.attempts }),
        ...(input.records === undefined ? {} : { records: input.records }),
      };
      const commandResult = 'commandResult' in input
        ? input.commandResult
        : result;
      this.#database.prepare(
        'INSERT INTO commands(command_id, request_json, result_json) VALUES (?, ?, ?)',
      ).run(input.commandId, requestJson, JSON.stringify(commandResult));
      this.#database.prepare(
        'UPDATE command_claims SET result_json = ? WHERE command_id = ?',
      ).run(JSON.stringify(commandResult), input.commandId);
      return result;
    });
    return transaction();
  }

  async transition(input: {
    readonly commandId: string;
    readonly runId: string;
    readonly expectedVersion: number;
    readonly nextState: unknown;
    readonly audit: { readonly sequence: number };
  }): Promise<StoredRun> {
    const requestJson = canonicalJson(input, '1');
    const transaction = this.#database.transaction(() => {
      const prior = this.#database.prepare(
        'SELECT request_json, result_json FROM commands WHERE command_id = ?',
      ).get(input.commandId) as {
        request_json: string;
        result_json: string;
      } | undefined;
      if (prior !== undefined) {
        if (prior.request_json !== requestJson) {
          throw new Error('idempotency command conflicts with prior content');
        }
        return JSON.parse(prior.result_json) as StoredRun;
      }
      const update = this.#database.prepare(
        'UPDATE runs SET version = version + 1, state_json = ? WHERE run_id = ? AND version = ?',
      ).run(JSON.stringify(input.nextState), input.runId, input.expectedVersion);
      if (update.changes !== 1) throw new Error('run version CAS conflict');
      this.#database.prepare(
        'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
      ).run(input.runId, input.audit.sequence, JSON.stringify(input.audit));
      const result = this.#getRun(input.runId);
      if (result === undefined) throw new Error('run disappeared during transition');
      this.#database.prepare(
        'INSERT INTO commands(command_id, request_json, result_json) VALUES (?, ?, ?)',
      ).run(input.commandId, requestJson, JSON.stringify(result));
      return result;
    });
    return transaction();
  }

  async commitEffectTransition(input: {
    readonly runId: string;
    readonly expectedVersion: number;
    readonly nextState: unknown;
    readonly audit: { readonly sequence: number };
    readonly additionalAudit?: readonly { readonly sequence: number }[];
    readonly effectIntent?: Readonly<Record<string, unknown>>;
    readonly effectResult?: Readonly<Record<string, unknown>>;
    readonly runResult?: unknown;
    readonly activations?: readonly unknown[];
    readonly attempts?: readonly unknown[];
    readonly records?: unknown;
  }): Promise<StoredRun> {
    if (input.effectIntent !== undefined && input.effectResult !== undefined) {
      throw new Error('effect intent and result require separate durable transitions');
    }
    const transaction = this.#database.transaction(() => {
      const current = this.#database.prepare(
        'SELECT version, state_json FROM runs WHERE run_id = ?',
      ).get(input.runId) as {
        version: number;
        state_json: string;
      } | undefined;
      if (
        current === undefined
        || current.version !== input.expectedVersion
      ) {
        throw new Error('run version CAS conflict');
      }
      if (input.effectResult !== undefined) {
        const currentState = asRecord(JSON.parse(current.state_json));
        const pending = asRecord(currentState.pendingEffect);
        const effectId = requiredString(input.effectResult, 'effectId');
        const kind = requiredString(input.effectResult, 'kind');
        if (pending.id !== effectId || pending.kind !== kind) {
          throw new Error('effect result conflicts with the current pending effect');
        }
        const intentRow = this.#database.prepare(`
          SELECT intent_json
          FROM effect_records
          WHERE run_id = ? AND effect_id = ?
        `).get(input.runId, effectId) as { intent_json: string } | undefined;
        if (intentRow === undefined) {
          throw new Error('effect result has no durable intent');
        }
        const intent = asRecord(JSON.parse(intentRow.intent_json));
        const resultHash = input.effectResult.intentHash;
        if (
          intent.kind !== kind
          || (
            resultHash !== undefined
            && (
              typeof resultHash !== 'string'
              || resultHash !== intent.intentHash
              || resultHash !== pending.intentHash
            )
          )
        ) {
          throw new Error('effect result kind or intent hash conflicts with its intent');
        }
      }
      const update = this.#database.prepare(
        'UPDATE runs SET version = version + 1, state_json = ? WHERE run_id = ? AND version = ?',
      ).run(JSON.stringify(input.nextState), input.runId, input.expectedVersion);
      if (update.changes !== 1) throw new Error('run version CAS conflict');

      this.#database.prepare(
        'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
      ).run(input.runId, input.audit.sequence, JSON.stringify(input.audit));
      for (const audit of input.additionalAudit ?? []) {
        this.#database.prepare(
          'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
        ).run(input.runId, audit.sequence, JSON.stringify(audit));
      }

      if (input.effectIntent !== undefined) {
        const effectId = requiredString(input.effectIntent, 'id');
        this.#database.prepare(`
          INSERT INTO effect_records(run_id, effect_id, intent_json, result_json)
          VALUES (?, ?, ?, NULL)
        `).run(
          input.runId,
          effectId,
          JSON.stringify(input.effectIntent),
        );
      }
      if (input.effectResult !== undefined) {
        const effectId = requiredString(input.effectResult, 'effectId');
        const result = this.#database.prepare(`
          UPDATE effect_records
          SET result_json = ?
          WHERE run_id = ? AND effect_id = ? AND result_json IS NULL
        `).run(JSON.stringify(input.effectResult), input.runId, effectId);
        if (result.changes !== 1) {
          throw new Error('effect result has no unique pending intent');
        }
      }
      if (input.runResult !== undefined) {
        this.#database.prepare(
          'INSERT INTO run_results(run_id, result_json) VALUES (?, ?)',
        ).run(input.runId, JSON.stringify(input.runResult));
      }
      if (
        input.activations !== undefined
        || input.attempts !== undefined
        || input.records !== undefined
      ) {
        const existingFacts = this.#database.prepare(`
          SELECT activations_json, attempts_json, records_json
          FROM run_workflow_facts
          WHERE run_id = ?
        `).get(input.runId) as {
          activations_json: string;
          attempts_json: string;
          records_json: string;
        } | undefined;
        const activations = input.activations
          ?? (existingFacts === undefined ? [] : JSON.parse(existingFacts.activations_json));
        const attempts = input.attempts
          ?? (existingFacts === undefined ? [] : JSON.parse(existingFacts.attempts_json));
        const records = input.records
          ?? (existingFacts === undefined ? {} : JSON.parse(existingFacts.records_json));
        this.#database.prepare(`
          INSERT INTO run_workflow_facts(
            run_id,
            activations_json,
            attempts_json,
            records_json
          )
          VALUES (?, ?, ?, ?)
          ON CONFLICT(run_id) DO UPDATE SET
            activations_json = excluded.activations_json,
            attempts_json = excluded.attempts_json,
            records_json = excluded.records_json
        `).run(
          input.runId,
          JSON.stringify(activations),
          JSON.stringify(attempts),
          JSON.stringify(records),
        );
      }
      const auditType = asRecord(input.audit).type;
      if (
        auditType === 'RunCancelled'
        || auditType === 'OrphanProcessTerminated'
        || input.effectResult?.kind === 'start_process'
      ) {
        const workflow = this.#database.prepare(
          'SELECT records_json FROM run_workflow_facts WHERE run_id = ?',
        ).get(input.runId) as { records_json: string } | undefined;
        if (workflow !== undefined) {
          const records = asRecord(JSON.parse(workflow.records_json));
          this.#database.prepare(`
            UPDATE run_workflow_facts
            SET records_json = ?
            WHERE run_id = ?
          `).run(JSON.stringify({
            ...records,
            activeProcess: null,
            cancellationRequested: false,
          }), input.runId);
        }
        this.#database.prepare(
          'DELETE FROM run_process_control WHERE run_id = ?',
        ).run(input.runId);
      }
      const stored = this.#getRun(input.runId);
      if (stored === undefined) throw new Error('run disappeared during effect transition');
      return stored;
    });
    return transaction();
  }

  async getRun(runId: string): Promise<StoredRun | undefined> {
    return this.#getRun(runId);
  }

  async recordProcessStarted(input: {
    readonly runId: string;
    readonly effectId: string;
    readonly processId: string;
    readonly processGroupId: number;
    readonly activationId?: string;
    readonly attemptId?: string;
    readonly startedAt: string;
  }): Promise<void> {
    if (
      input.processId.length === 0
      || !Number.isSafeInteger(input.processGroupId)
      || input.processGroupId <= 0
      || !Number.isFinite(Date.parse(input.startedAt))
    ) {
      throw new Error('spawned process fact is invalid');
    }
    const transaction = this.#database.transaction(() => {
      const row = this.#database.prepare(
        'SELECT state_json FROM runs WHERE run_id = ?',
      ).get(input.runId) as { state_json: string } | undefined;
      if (row === undefined) throw new Error(`run not found: ${input.runId}`);
      const pending = asRecord(asRecord(JSON.parse(row.state_json)).pendingEffect);
      if (pending.id !== input.effectId || pending.kind !== 'start_process') {
        throw new Error('spawned process does not own the current start_process effect');
      }
      this.#database.prepare(`
        INSERT INTO run_process_control(
          run_id,
          effect_id,
          process_id,
          process_group_id,
          activation_id,
          attempt_id,
          started_at,
          cancellation_requested
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(run_id) DO UPDATE SET
          effect_id = excluded.effect_id,
          process_id = excluded.process_id,
          process_group_id = excluded.process_group_id,
          activation_id = excluded.activation_id,
          attempt_id = excluded.attempt_id,
          started_at = excluded.started_at
      `).run(
        input.runId,
        input.effectId,
        input.processId,
        input.processGroupId,
        input.activationId ?? null,
        input.attemptId ?? null,
        input.startedAt,
      );
      const workflow = this.#database.prepare(
        'SELECT records_json FROM run_workflow_facts WHERE run_id = ?',
      ).get(input.runId) as { records_json: string } | undefined;
      const records = asRecord(
        workflow === undefined ? {} : JSON.parse(workflow.records_json),
      );
      const nextRecords = {
        ...records,
        activeProcess: {
          effectId: input.effectId,
          processId: input.processId,
          processGroupId: input.processGroupId,
          ...(input.activationId === undefined
            ? {}
            : { activationId: input.activationId }),
          ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
          startedAt: input.startedAt,
        },
        cancellationRequested: false,
      };
      this.#database.prepare(`
        INSERT INTO run_workflow_facts(
          run_id,
          activations_json,
          attempts_json,
          records_json
        )
        VALUES (?, '[]', '[]', ?)
        ON CONFLICT(run_id) DO UPDATE SET records_json = excluded.records_json
      `).run(input.runId, JSON.stringify(nextRecords));
      const sequence = this.#nextAuditSequence(input.runId);
      this.#database.prepare(
        'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
      ).run(input.runId, sequence, JSON.stringify({
        sequence,
        type: 'ProcessStarted',
        source: 'machine',
        effectId: input.effectId,
        processId: input.processId,
        processGroupId: input.processGroupId,
        ...(input.activationId === undefined
          ? {}
          : { activationId: input.activationId }),
        ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
        startedAt: input.startedAt,
      }));
    });
    transaction();
  }

  async requestCancellation(input: {
    readonly runId: string;
    readonly effectId?: string;
  }): Promise<void> {
    const transaction = this.#database.transaction(() => {
      const row = this.#database.prepare(
        'SELECT state_json FROM runs WHERE run_id = ?',
      ).get(input.runId) as { state_json: string } | undefined;
      if (row === undefined) throw new Error(`run not found: ${input.runId}`);
      const pending = asRecord(asRecord(JSON.parse(row.state_json)).pendingEffect);
      const effectId = input.effectId
        ?? (typeof pending.id === 'string' ? pending.id : undefined);
      if (effectId === undefined) return;
      this.#database.prepare(`
        INSERT INTO run_process_control(run_id, effect_id, cancellation_requested)
        VALUES (?, ?, 1)
        ON CONFLICT(run_id) DO UPDATE SET
          cancellation_requested = 1
      `).run(input.runId, effectId);
      const workflow = this.#database.prepare(
        'SELECT records_json FROM run_workflow_facts WHERE run_id = ?',
      ).get(input.runId) as { records_json: string } | undefined;
      const records = asRecord(
        workflow === undefined ? {} : JSON.parse(workflow.records_json),
      );
      this.#database.prepare(`
        INSERT INTO run_workflow_facts(
          run_id,
          activations_json,
          attempts_json,
          records_json
        )
        VALUES (?, '[]', '[]', ?)
        ON CONFLICT(run_id) DO UPDATE SET records_json = excluded.records_json
      `).run(input.runId, JSON.stringify({
        ...records,
        cancellationRequested: true,
      }));
    });
    transaction();
  }

  async getActiveProcess(runId: string): Promise<{
    readonly effectId: string;
    readonly processId: string;
    readonly processGroupId: number;
  } | undefined> {
    const row = this.#database.prepare(`
      SELECT effect_id, process_id, process_group_id
      FROM run_process_control
      WHERE run_id = ?
        AND process_id IS NOT NULL
        AND process_group_id IS NOT NULL
    `).get(runId) as {
      effect_id: string;
      process_id: string;
      process_group_id: number;
    } | undefined;
    return row === undefined
      ? undefined
      : {
        effectId: row.effect_id,
        processId: row.process_id,
        processGroupId: row.process_group_id,
      };
  }

  async getDecisionContext(input: {
    readonly runId: string;
    readonly decisionPointId: string;
  }): Promise<{
    readonly point: never;
    readonly priorResponses: readonly never[];
    readonly runVersion: number;
  } | undefined> {
    const run = this.#getRun(input.runId);
    if (run === undefined) return undefined;
    const records = asRecord(run.records);
    const points = asRecord(records.decisionPoints);
    const point = asRecord(points[input.decisionPointId]);
    if (Object.keys(point).length === 0) return undefined;
    const responses = Array.isArray(records.decisionResponses)
      ? records.decisionResponses.filter((response) =>
        asRecord(response).decisionPointId === input.decisionPointId)
      : [];
    return {
      point: point as never,
      priorResponses: responses as unknown as readonly never[],
      runVersion: run.version,
    };
  }

  async commitDecisionResolution(input: {
    readonly runId: string;
    readonly expectedVersion: number;
    readonly point: unknown;
    readonly response: unknown;
    readonly resolution: {
      readonly status: 'Running' | 'Failed' | 'Cancelled';
      readonly resumeActivationId: string | null;
      readonly response: unknown;
    };
  }): Promise<StoredRun> {
    const transaction = this.#database.transaction(() => {
      const run = this.#getRun(input.runId);
      if (run === undefined) throw new Error(`run not found: ${input.runId}`);
      const point = asRecord(input.point);
      const response = asRecord(input.response);
      const records = asRecord(run.records);
      const responses = Array.isArray(records.decisionResponses)
        ? records.decisionResponses
        : [];
      const sameKey = responses.find((candidate) =>
        asRecord(candidate).idempotencyKey === response.idempotencyKey);
      if (sameKey !== undefined) {
        if (canonicalJson(sameKey, '1') !== canonicalJson(input.response, '1')) {
          throw new Error('decision response idempotency key conflicts with prior content');
        }
        return run;
      }
      if (run.version !== input.expectedVersion) {
        throw new Error('run version CAS conflict');
      }
      if (asRecord(records.openDecisionPoint).id !== point.id) {
        throw new Error('human decision point is not open');
      }
      const state = asRecord(run.state);
      const options = Array.isArray(point.options) ? point.options : [];
      const selected = options.find((option) =>
        asRecord(option).id === response.optionId);
      const retryApproved = Array.isArray(records.retryApprovedActivationIds)
        ? [...records.retryApprovedActivationIds]
        : [];
      if (
        asRecord(selected).action === 'retry'
        && typeof point.responsibleActivationId === 'string'
        && !retryApproved.includes(point.responsibleActivationId)
      ) {
        retryApproved.push(point.responsibleActivationId);
      }
      const nextRecords = {
        ...records,
        openDecisionPoint: null,
        decisionResponses: [...responses, input.resolution.response],
        retryApprovedActivationIds: retryApproved,
      };
      const terminal = input.resolution.status !== 'Running';
      const nextState = {
        ...state,
        status: input.resolution.status,
        activeActivationId: input.resolution.resumeActivationId,
        ...(terminal
          ? {
            activeCollaborationFrame: null,
            pendingEffect: null,
          }
          : {}),
      };
      const update = this.#database.prepare(
        'UPDATE runs SET version = version + 1, state_json = ? WHERE run_id = ? AND version = ?',
      ).run(JSON.stringify(nextState), input.runId, input.expectedVersion);
      if (update.changes !== 1) throw new Error('run version CAS conflict');
      this.#database.prepare(
        'UPDATE run_workflow_facts SET records_json = ? WHERE run_id = ?',
      ).run(JSON.stringify(nextRecords), input.runId);
      const sequence = this.#nextAuditSequence(input.runId);
      this.#database.prepare(
        'INSERT INTO audit_records(run_id, sequence, record_json) VALUES (?, ?, ?)',
      ).run(input.runId, sequence, JSON.stringify({
        sequence,
        type: 'HumanDecisionResolved',
        decisionPointId: point.id,
        optionId: response.optionId,
        idempotencyKey: response.idempotencyKey,
        status: input.resolution.status,
      }));
      const stored = this.#getRun(input.runId);
      if (stored === undefined) throw new Error('run disappeared during decision');
      return stored;
    });
    return transaction();
  }

  async getCommandResult(commandId: string, requestHash?: string): Promise<unknown> {
    if (requestHash !== undefined) {
      const claim = this.#database.prepare(
        'SELECT request_hash, result_json FROM command_claims WHERE command_id = ?',
      ).get(commandId) as {
        request_hash: string;
        result_json: string | null;
      } | undefined;
      if (claim !== undefined && claim.request_hash !== requestHash) {
        throw new Error('idempotency command conflicts with prior content');
      }
      if (claim?.result_json !== null && claim?.result_json !== undefined) {
        return JSON.parse(claim.result_json);
      }
    }
    const row = this.#database.prepare(
      'SELECT result_json FROM commands WHERE command_id = ?',
    ).get(commandId) as { result_json: string } | undefined;
    return row === undefined ? undefined : JSON.parse(row.result_json);
  }

  async claimCommand(input: {
    readonly commandId: string;
    readonly requestHash: string;
  }): Promise<
    | { readonly disposition: 'execute'; readonly effectId: string; readonly runId?: string }
    | { readonly disposition: 'replay'; readonly result: unknown }
    | { readonly disposition: 'wait'; readonly result: Promise<unknown> }
  > {
    const claim = this.#database.prepare(
      'SELECT request_hash, effect_id, run_id, result_json FROM command_claims WHERE command_id = ?',
    ).get(input.commandId) as {
      request_hash: string;
      effect_id: string;
      run_id: string | null;
      result_json: string | null;
    } | undefined;
    if (claim !== undefined) {
      if (claim.request_hash !== input.requestHash) {
        throw new Error('idempotency command conflicts with prior content');
      }
      if (claim.result_json !== null) {
        return { disposition: 'replay', result: JSON.parse(claim.result_json) };
      }
      const completed = this.#database.prepare(
        'SELECT result_json FROM commands WHERE command_id = ?',
      ).get(input.commandId) as { result_json: string } | undefined;
      if (completed !== undefined) {
        this.#database.prepare(
          'UPDATE command_claims SET result_json = ? WHERE command_id = ?',
        ).run(completed.result_json, input.commandId);
        return { disposition: 'replay', result: JSON.parse(completed.result_json) };
      }
      const pending = this.#pendingClaims.get(input.commandId);
      if (pending !== undefined) {
        return { disposition: 'wait', result: pending.promise };
      }
      if (claim.run_id !== null) {
        return {
          disposition: 'execute',
          effectId: claim.effect_id,
          runId: claim.run_id,
        };
      }
      throw new Error('command claim is incomplete and owned by another process');
    }
    const effectId = `effect:${input.commandId}`;
    this.#database.prepare(
      'INSERT INTO command_claims(command_id, request_hash, effect_id, run_id, result_json) VALUES (?, ?, ?, NULL, NULL)',
    ).run(input.commandId, input.requestHash, effectId);
    let resolve!: (result: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((accept, decline) => {
      resolve = accept;
      reject = decline;
    });
    void promise.catch(() => undefined);
    this.#pendingClaims.set(input.commandId, { promise, resolve, reject });
    return { disposition: 'execute', effectId };
  }

  async recordCommandRunId(input: {
    readonly commandId: string;
    readonly runId: string;
  }): Promise<void> {
    const update = this.#database.prepare(`
      UPDATE command_claims
      SET run_id = COALESCE(run_id, ?)
      WHERE command_id = ? AND (run_id IS NULL OR run_id = ?)
    `).run(input.runId, input.commandId, input.runId);
    if (update.changes !== 1) throw new Error('command run ownership conflict');
  }

  async completeCommand(input: {
    readonly commandId: string;
    readonly result: unknown;
  }): Promise<void> {
    const update = this.#database.prepare(
      'UPDATE command_claims SET result_json = ? WHERE command_id = ? AND result_json IS NULL',
    ).run(JSON.stringify(input.result), input.commandId);
    if (update.changes !== 1) {
      const prior = this.#database.prepare(
        'SELECT result_json FROM command_claims WHERE command_id = ?',
      ).get(input.commandId) as { result_json: string | null } | undefined;
      if (prior?.result_json !== JSON.stringify(input.result)) {
        throw new Error('command claim completion conflict');
      }
    }
    const pending = this.#pendingClaims.get(input.commandId);
    pending?.resolve(input.result);
    this.#pendingClaims.delete(input.commandId);
  }

  async failCommand(input: { readonly commandId: string }): Promise<void> {
    const { commandId } = input;
    const recovery = this.#database.prepare(`
      SELECT
        (SELECT result_json FROM commands WHERE command_id = ?) AS result_json,
        run_id
      FROM command_claims
      WHERE command_id = ?
    `).get(commandId, commandId) as {
      result_json: string | null;
      run_id: string | null;
    } | undefined;
    if (recovery?.result_json == null && recovery?.run_id == null) {
      this.#database.prepare(
        'DELETE FROM command_claims WHERE command_id = ? AND result_json IS NULL',
      ).run(commandId);
    }
    const pending = this.#pendingClaims.get(commandId);
    pending?.reject(new Error('command claim failed'));
    this.#pendingClaims.delete(commandId);
  }

  async saveSession(input: {
    readonly commandId: string;
    readonly expectedGeneration: number;
    readonly session: {
      readonly runId: string;
      readonly executorId: string;
      readonly generation: number;
    };
  }): Promise<void> {
    if (
      typeof Reflect.get(input.session, 'baseIdentityHash') !== 'string'
      || !/^sha256:[0-9a-f]{64}$/u.test(
        String(Reflect.get(input.session, 'baseIdentityHash')),
      )
    ) {
      throw new Error('session schema requires a stable baseIdentityHash');
    }
    const requestJson = canonicalJson(input, '1');
    const transaction = this.#database.transaction(() => {
      const prior = this.#database.prepare(
        'SELECT request_json FROM commands WHERE command_id = ?',
      ).get(input.commandId) as { request_json: string } | undefined;
      if (prior !== undefined) {
        if (prior.request_json !== requestJson) {
          throw new Error('session idempotency command conflict');
        }
        return;
      }
      const existing = this.#database.prepare(
        'SELECT generation FROM executor_sessions WHERE run_id = ? AND executor_id = ?',
      ).get(input.session.runId, input.session.executorId) as {
        generation: number;
      } | undefined;
      if ((existing?.generation ?? 0) !== input.expectedGeneration) {
        throw new Error('session generation CAS conflict');
      }
      if (
        existing === undefined
          ? input.session.generation !== 1
          : (
              input.session.generation !== input.expectedGeneration
              && input.session.generation !== input.expectedGeneration + 1
            )
      ) {
        throw new Error('session generation must advance continuously');
      }
      const owner = this.#database.prepare(
        'SELECT 1 AS present FROM runs WHERE run_id = ?',
      ).get(input.session.runId) as { present: number } | undefined;
      if (owner === undefined) throw new Error('session requires an owning run foreign key');
      this.#database.prepare(`
        INSERT INTO executor_sessions(run_id, executor_id, generation, session_json)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(run_id, executor_id) DO UPDATE SET
          generation = excluded.generation,
          session_json = excluded.session_json
      `).run(
        input.session.runId,
        input.session.executorId,
        input.session.generation,
        JSON.stringify(input.session),
      );
      this.#database.prepare(
        'INSERT INTO commands(command_id, request_json, result_json) VALUES (?, ?, ?)',
      ).run(input.commandId, requestJson, JSON.stringify(input.session));
    });
    transaction();
  }

  async getSession(runId: string, executorId: string): Promise<unknown> {
    const row = this.#database.prepare(
      'SELECT session_json FROM executor_sessions WHERE run_id = ? AND executor_id = ?',
    ).get(runId, executorId) as { session_json: string } | undefined;
    return row === undefined ? undefined : JSON.parse(row.session_json);
  }

  async acquireRunLease(input: {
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
  }> {
    ensureLeaseWindow(input.acquiredAt, input.expiresAt);
    const transaction = this.#database.transaction(() => {
      const existing = this.#database.prepare(
        'SELECT owner_id, expires_at, lease_token, generation FROM run_leases WHERE run_id = ?',
      ).get(input.runId) as {
        owner_id: string;
        expires_at: string;
        lease_token: string;
        generation: number;
      } | undefined;
      if (
        existing !== undefined
        && existing.expires_at > input.acquiredAt
      ) {
        return {
          acquired: false,
          ownerId: existing.owner_id,
          expiresAt: existing.expires_at,
          leaseToken: existing.lease_token,
          generation: existing.generation,
        };
      }
      const leaseToken = `lease:${randomUUID()}`;
      const generation = (existing?.generation ?? 0) + 1;
      this.#database.prepare(`
        INSERT INTO run_leases(
          run_id,
          owner_id,
          acquired_at,
          expires_at,
          lease_token,
          generation
        )
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          acquired_at = excluded.acquired_at,
          expires_at = excluded.expires_at,
          lease_token = excluded.lease_token,
          generation = excluded.generation
      `).run(
        input.runId,
        input.ownerId,
        input.acquiredAt,
        input.expiresAt,
        leaseToken,
        generation,
      );
      return {
        acquired: true,
        ownerId: input.ownerId,
        expiresAt: input.expiresAt,
        leaseToken,
        generation,
      };
    });
    return transaction();
  }

  async renewRunLease(input: {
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
  }> {
    ensureLeaseWindow(input.renewedAt, input.expiresAt);
    const update = this.#database.prepare(`
      UPDATE run_leases
      SET acquired_at = ?, expires_at = ?
      WHERE run_id = ?
        AND owner_id = ?
        AND expires_at = ?
        AND (? IS NULL OR lease_token = ?)
        AND (? IS NULL OR generation = ?)
    `).run(
      input.renewedAt,
      input.expiresAt,
      input.runId,
      input.ownerId,
      input.expectedExpiresAt,
      input.leaseToken ?? null,
      input.leaseToken ?? null,
      input.generation ?? null,
      input.generation ?? null,
    );
    return {
      renewed: update.changes === 1,
      expiresAt: input.expiresAt,
      ...(input.leaseToken === undefined ? {} : { leaseToken: input.leaseToken }),
      ...(input.generation === undefined ? {} : { generation: input.generation }),
    };
  }

  async releaseRunLease(input: {
    readonly runId: string;
    readonly ownerId: string;
    readonly leaseToken?: string;
    readonly generation?: number;
  }): Promise<{ readonly released: boolean }> {
    const result = this.#database.prepare(`
      DELETE FROM run_leases
      WHERE run_id = ?
        AND owner_id = ?
        AND (? IS NULL OR lease_token = ?)
        AND (? IS NULL OR generation = ?)
    `).run(
      input.runId,
      input.ownerId,
      input.leaseToken ?? null,
      input.leaseToken ?? null,
      input.generation ?? null,
      input.generation ?? null,
    );
    return { released: result.changes === 1 };
  }

  async listRecoverableRuns(input: {
    readonly now: string;
  }): Promise<StoredRun[]> {
    if (!Number.isFinite(Date.parse(input.now))) {
      throw new Error('recovery timestamp must be RFC 3339');
    }
    const rows = this.#database.prepare(
      'SELECT run_id FROM runs ORDER BY run_id',
    ).all() as { run_id: string }[];
    return rows
      .map(({ run_id }) => this.#getRun(run_id))
      .filter((run): run is StoredRun => {
        if (run === undefined || run.runResult !== undefined) return false;
        const state = asRecord(run.state);
        return state.pendingEffect !== null
          || state.status === 'Interrupted'
          || state.status === 'Preparing'
          || state.status === 'Running'
          || state.status === 'Finalizing';
      });
  }

  async setRunOwnership(input: {
    readonly runId: string;
    readonly utilityOwnerId: string;
  }): Promise<void> {
    this.#database.prepare(`
      INSERT INTO run_ownership(run_id, utility_owner_id)
      VALUES (?, ?)
      ON CONFLICT(run_id) DO UPDATE SET utility_owner_id = excluded.utility_owner_id
    `).run(input.runId, input.utilityOwnerId);
  }

  async getRunOwnership(runId: string): Promise<
    { readonly runId: string; readonly utilityOwnerId: string } | undefined
  > {
    const row = this.#database.prepare(
      'SELECT utility_owner_id FROM run_ownership WHERE run_id = ?',
    ).get(runId) as { utility_owner_id: string } | undefined;
    return row === undefined
      ? undefined
      : { runId, utilityOwnerId: row.utility_owner_id };
  }

  integrityCheck(): string {
    const result = this.#database.pragma('integrity_check', { simple: true });
    if (typeof result !== 'string') {
      throw new Error('SQLite integrity check returned an invalid result');
    }
    return result;
  }

  #nextAuditSequence(runId: string): number {
    const row = this.#database.prepare(
      'SELECT COALESCE(MAX(sequence), 0) AS maximum FROM audit_records WHERE run_id = ?',
    ).get(runId) as { maximum: number };
    return row.maximum + 1;
  }

  #getRun(runId: string): StoredRun | undefined {
    const row = this.#database.prepare(
      'SELECT run_id, version, snapshot_json, state_json FROM runs WHERE run_id = ?',
    ).get(runId) as {
      run_id: string;
      version: number;
      snapshot_json: string;
      state_json: string;
    } | undefined;
    if (row === undefined) return undefined;
    const audit = this.#database.prepare(
      'SELECT record_json FROM audit_records WHERE run_id = ? ORDER BY sequence',
    ).all(runId) as { record_json: string }[];
    const effects = this.#database.prepare(`
      SELECT intent_json, result_json
      FROM effect_records
      WHERE run_id = ?
      ORDER BY rowid
    `).all(runId) as {
      intent_json: string;
      result_json: string | null;
    }[];
    const result = this.#database.prepare(
      'SELECT result_json FROM run_results WHERE run_id = ?',
    ).get(runId) as { result_json: string } | undefined;
    const workflowFacts = this.#database.prepare(`
      SELECT activations_json, attempts_json, records_json
      FROM run_workflow_facts
      WHERE run_id = ?
    `).get(runId) as {
      activations_json: string;
      attempts_json: string;
      records_json: string;
    } | undefined;
    const processControl = this.#database.prepare(`
      SELECT
        effect_id,
        process_id,
        process_group_id,
        activation_id,
        attempt_id,
        started_at,
        cancellation_requested
      FROM run_process_control
      WHERE run_id = ?
    `).get(runId) as {
      effect_id: string;
      process_id: string | null;
      process_group_id: number | null;
      activation_id: string | null;
      attempt_id: string | null;
      started_at: string | null;
      cancellation_requested: number;
    } | undefined;
    const workflowRecords = asRecord(
      workflowFacts === undefined ? {} : JSON.parse(workflowFacts.records_json),
    );
    const records = processControl === undefined
      ? workflowRecords
      : {
        ...workflowRecords,
        activeProcess: processControl.process_id === null
          || processControl.process_group_id === null
          ? null
          : {
            effectId: processControl.effect_id,
            processId: processControl.process_id,
            processGroupId: processControl.process_group_id,
            ...(processControl.activation_id === null
              ? {}
              : { activationId: processControl.activation_id }),
            ...(processControl.attempt_id === null
              ? {}
              : { attemptId: processControl.attempt_id }),
            ...(processControl.started_at === null
              ? {}
              : { startedAt: processControl.started_at }),
          },
        cancellationRequested: processControl.cancellation_requested === 1,
      };
    return {
      runId: row.run_id,
      version: row.version,
      snapshot: JSON.parse(row.snapshot_json),
      state: JSON.parse(row.state_json),
      audit: audit.map(({ record_json }) => JSON.parse(record_json)),
      effects: effects.map(({ intent_json, result_json }) => ({
        intent: JSON.parse(intent_json),
        result: result_json === null ? null : JSON.parse(result_json),
      })),
      ...(result === undefined ? {} : { runResult: JSON.parse(result.result_json) }),
      ...(workflowFacts === undefined
        ? {}
        : {
          activations: JSON.parse(workflowFacts.activations_json),
          attempts: JSON.parse(workflowFacts.attempts_json),
          records,
        }),
    };
  }

  close(): void {
    this.#database.close();
  }
}
