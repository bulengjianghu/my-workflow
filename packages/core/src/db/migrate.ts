import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

/** 迁移目录：packages/core/migrations/NNNN_<说明>.sql */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));

const FILE_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

/**
 * 按文件名顺序执行未跑过的迁移，每个文件一个事务，已跑版本记在 <schema>.schema_migrations。
 * 用 advisory lock 防多进程同时迁移；schema 不存在先建（测试用独立 schema）。可重复执行。
 */
export async function migrate(connectionString: string, schema = "public", dir = MIGRATIONS_DIR): Promise<MigrateResult> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`schema 名不合法：${schema}`);
  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  const skipped: string[] = [];
  try {
    await client.query("select pg_advisory_lock(hashtext('gix3:migrate'))");
    await client.query(`create schema if not exists "${schema}"`);
    await client.query(`set search_path to "${schema}"`);
    await client.query(
      "create table if not exists schema_migrations (version text primary key, name text not null, applied_at timestamptz not null default now())",
    );
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) if (!FILE_RE.test(f)) throw new Error(`迁移文件名不合规（应为 NNNN_小写说明.sql）：${f}`);
    const versions = files.map((f) => f.slice(0, 4));
    if (new Set(versions).size !== versions.length) throw new Error(`迁移编号重复：${versions.join(",")}`);
    const done = new Set((await client.query<{ version: string }>("select version from schema_migrations")).rows.map((r) => r.version));
    for (const file of files) {
      const version = file.slice(0, 4);
      if (done.has(version)) {
        skipped.push(file);
        continue;
      }
      const text = await readFile(path.join(dir, file), "utf8");
      await client.query("begin");
      try {
        await client.query(text);
        await client.query("insert into schema_migrations(version, name) values ($1, $2)", [version, file]);
        await client.query("commit");
      } catch (e) {
        await client.query("rollback");
        throw new Error(`迁移 ${file} 失败：${(e as Error).message}`, { cause: e });
      }
      applied.push(file);
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('gix3:migrate'))").catch(() => {});
    await client.end();
  }
  return { applied, skipped };
}

/** 删掉一个测试 schema（不删 public）。 */
export async function dropSchema(connectionString: string, schema: string): Promise<void> {
  if (schema === "public") throw new Error("不删 public");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`drop schema if exists "${schema}" cascade`);
  } finally {
    await client.end();
  }
}
