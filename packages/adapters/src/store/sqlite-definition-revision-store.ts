import Database from 'better-sqlite3';

import { canonicalHash, canonicalJson } from '@my-workflow/core';

type JsonRecord = Readonly<Record<string, unknown>>;

const MIGRATION_VERSION = 1;
const MIGRATION_SOURCE = `
  CREATE TABLE IF NOT EXISTS definition_revisions (
    revision_id TEXT PRIMARY KEY,
    content_hash TEXT NOT NULL UNIQUE,
    revision_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS definition_revision_commands (
    command_id TEXT PRIMARY KEY,
    request_json TEXT NOT NULL,
    result_json TEXT NOT NULL
  );
`;

function requiredString(
  value: JsonRecord,
  field: string,
): string {
  const candidate = value[field];
  if (typeof candidate !== 'string' || candidate.length === 0) {
    throw new Error(`definition revision ${field} must be a non-empty string`);
  }
  return candidate;
}

export class SqliteDefinitionRevisionStore {
  readonly #database: Database.Database;

  constructor(databasePath: string) {
    this.#database = new Database(databasePath);
  }

  initialize(): {
    readonly migrationVersion: number;
    readonly migrationChecksum: string;
  } {
    this.#database.pragma('journal_mode = WAL');
    this.#database.pragma('foreign_keys = ON');
    const checksum = canonicalHash({
      version: MIGRATION_VERSION,
      source: MIGRATION_SOURCE,
    }, '1');
    const migrate = this.#database.transaction(() => {
      this.#database.exec(`
        CREATE TABLE IF NOT EXISTS definition_revision_schema_metadata (
          version INTEGER PRIMARY KEY,
          checksum TEXT NOT NULL
        );
      `);
      const existing = this.#database.prepare(`
        SELECT version, checksum
        FROM definition_revision_schema_metadata
        ORDER BY version DESC
        LIMIT 1
      `).get() as { version: number; checksum: string } | undefined;
      if (
        existing !== undefined
        && (
          existing.version !== MIGRATION_VERSION
          || existing.checksum !== checksum
        )
      ) {
        throw new Error('definition revision migration checksum mismatch');
      }
      this.#database.exec(MIGRATION_SOURCE);
      this.#database.prepare(`
        INSERT OR IGNORE INTO definition_revision_schema_metadata(version, checksum)
        VALUES (?, ?)
      `).run(MIGRATION_VERSION, checksum);
    });
    migrate();
    return {
      migrationVersion: MIGRATION_VERSION,
      migrationChecksum: checksum,
    };
  }

  async createAtomically(input: {
    readonly idempotencyKey: string;
    readonly revision: JsonRecord;
  }): Promise<JsonRecord> {
    if (input.idempotencyKey.length === 0) {
      throw new Error('definition revision idempotency key is required');
    }
    const requestJson = canonicalJson(input, '1');
    const revisionJson = canonicalJson(input.revision, '1');
    const revisionId = requiredString(input.revision, 'id');
    const contentHash = requiredString(input.revision, 'contentHash');
    const transaction = this.#database.transaction(() => {
      const priorCommand = this.#database.prepare(`
        SELECT request_json, result_json
        FROM definition_revision_commands
        WHERE command_id = ?
      `).get(input.idempotencyKey) as {
        request_json: string;
        result_json: string;
      } | undefined;
      if (priorCommand !== undefined) {
        if (priorCommand.request_json !== requestJson) {
          throw new Error('definition revision idempotency command conflict');
        }
        return JSON.parse(priorCommand.result_json) as JsonRecord;
      }

      const existingById = this.#database.prepare(`
        SELECT revision_id, content_hash, revision_json
        FROM definition_revisions
        WHERE revision_id = ?
      `).get(revisionId) as {
        revision_id: string;
        content_hash: string;
        revision_json: string;
      } | undefined;
      if (
        existingById !== undefined
        && (
          existingById.content_hash !== contentHash
          || existingById.revision_json !== revisionJson
        )
      ) {
        throw new Error('definition revision ID or content hash conflict');
      }
      const existingByHash = this.#database.prepare(`
        SELECT revision_id, content_hash, revision_json
        FROM definition_revisions
        WHERE content_hash = ?
      `).get(contentHash) as {
        revision_id: string;
        content_hash: string;
        revision_json: string;
      } | undefined;
      const resultJson = existingById?.revision_json
        ?? existingByHash?.revision_json
        ?? revisionJson;
      if (existingById === undefined && existingByHash === undefined) {
        this.#database.prepare(`
          INSERT INTO definition_revisions(
            revision_id,
            content_hash,
            revision_json
          )
          VALUES (?, ?, ?)
        `).run(revisionId, contentHash, revisionJson);
      }
      this.#database.prepare(`
        INSERT INTO definition_revision_commands(
          command_id,
          request_json,
          result_json
        )
        VALUES (?, ?, ?)
      `).run(input.idempotencyKey, requestJson, resultJson);
      return JSON.parse(resultJson) as JsonRecord;
    });
    return structuredClone(transaction());
  }

  async getById(id: string): Promise<JsonRecord | undefined> {
    const row = this.#database.prepare(`
      SELECT revision_json
      FROM definition_revisions
      WHERE revision_id = ?
    `).get(id) as { revision_json: string } | undefined;
    return row === undefined
      ? undefined
      : structuredClone(JSON.parse(row.revision_json) as JsonRecord);
  }

  async getByHash(contentHash: string): Promise<JsonRecord | undefined> {
    const row = this.#database.prepare(`
      SELECT revision_json
      FROM definition_revisions
      WHERE content_hash = ?
    `).get(contentHash) as { revision_json: string } | undefined;
    return row === undefined
      ? undefined
      : structuredClone(JSON.parse(row.revision_json) as JsonRecord);
  }

  close(): void {
    this.#database.close();
  }
}
