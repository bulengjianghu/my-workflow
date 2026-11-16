import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.ts";
import { ENUM_COLUMNS } from "../src/domain/enums.ts";
import { createTestDb, type TestDb } from "../src/testing/db.ts";

const TABLES = [
  "project", "counter", "lead", "task", "task_issue", "task_dependency", "task_lead", "task_mr", "defect_step",
  "plan_version", "verify_design", "check", "card", "round", "rule", "regression_scenario",
  "verify_registration", "evidence", "verdict", "review_finding", "gate_decision",
  "release", "release_task", "release_waiver", "reminder", "trace", "event", "schema_migrations",
];

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb("migrate");
});
afterAll(async () => t.cleanup());

describe("迁移", () => {
  it("空 schema 上跑通，第 2 节全部表都在", async () => {
    const r = await t.db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = current_schema()");
    const have = new Set(r.rows.map((x) => x.table_name));
    expect(TABLES.filter((x) => !have.has(x))).toEqual([]);
    const v = await t.db.query("select version, name from schema_migrations order by version");
    expect(v.rows[0]).toMatchObject({ version: "0001", name: "0001_init.sql" });
  });

  it("重复执行不重跑", async () => {
    const r = await migrate(t.url, t.schema);
    expect(r.applied).toEqual([]);
    expect(r.skipped).toContain("0001_init.sql");
  });

  it("zod 枚举与库里 check 约束一致", async () => {
    const r = await t.db.query<{ table: string; def: string }>(
      `select c.conrelid::regclass::text as table, pg_get_constraintdef(c.oid) as def
       from pg_constraint c join pg_namespace n on n.oid = c.connamespace
       where n.nspname = current_schema() and c.contype = 'c'`,
    );
    const tableOf = (x: string) => x.replace(/"/g, "").replace(/^.*\./, "");
    for (const [key, en] of Object.entries(ENUM_COLUMNS)) {
      const [table, col] = key.split(".") as [string, string];
      const re = new RegExp(`\\(${col} = ANY \\(ARRAY\\[([^\\]]*)\\]`);
      const m = r.rows.filter((x) => tableOf(x.table) === table).map((x) => re.exec(x.def)).find(Boolean);
      expect(m, `${key} 没有 check 约束`).toBeTruthy();
      const vals = [...m![1]!.matchAll(/'([^']+)'::text/g)].map((x) => x[1]).sort();
      expect(vals, key).toEqual([...en.options].sort());
    }
  });
});
