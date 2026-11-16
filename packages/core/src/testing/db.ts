import { randomUUID } from "node:crypto";
import { createPool, type Db } from "../db/pool.ts";
import { dropSchema, migrate } from "../db/migrate.ts";

/** 测试库连接（gix3_test，角色 gix3_app）；环境变量 GIX3_TEST_DATABASE_URL 可覆盖。 */
export const TEST_DATABASE_URL = process.env.GIX3_TEST_DATABASE_URL ?? "postgres://gix3_app:gix3_app_dev@127.0.0.1:5432/gix3_test";

export interface TestDb {
  schema: string;
  db: Db;
  url: string;
  cleanup(): Promise<void>;
}

/**
 * 每个测试文件一个独立 schema：建 schema → 跑全部迁移 → 连接池 search_path 指向它。
 * cleanup 关池并删 schema（GIX3_TEST_KEEP=1 时保留，便于排查）。
 */
export async function createTestDb(name: string): Promise<TestDb> {
  const schema = `t_${name}_${randomUUID().slice(0, 8)}`.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  await migrate(TEST_DATABASE_URL, schema);
  const db = createPool({ connectionString: TEST_DATABASE_URL, schema, max: 8 });
  return {
    schema,
    db,
    url: TEST_DATABASE_URL,
    async cleanup() {
      await db.end();
      if (process.env.GIX3_TEST_KEEP !== "1") await dropSchema(TEST_DATABASE_URL, schema);
    },
  };
}
