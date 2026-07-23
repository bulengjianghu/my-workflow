import Database from 'better-sqlite3';
import { canonicalHash, canonicalJson } from '@my-workflow/core';

interface StoredRun {
  readonly runId: string;
  readonly version: number;
  readonly snapshot: unknown;
  readonly state: unknown;
  readonly audit: readonly unknown[];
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
      const result: StoredRun = {
        runId: input.runId,
        version: 0,
        snapshot: input.snapshot,
        state: input.state,
        audit: [input.audit],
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

  async getRun(runId: string): Promise<StoredRun | undefined> {
    return this.#getRun(runId);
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
    return {
      runId: row.run_id,
      version: row.version,
      snapshot: JSON.parse(row.snapshot_json),
      state: JSON.parse(row.state_json),
      audit: audit.map(({ record_json }) => JSON.parse(record_json)),
    };
  }

  close(): void {
    this.#database.close();
  }
}
