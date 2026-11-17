import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropSchema, migrate, MIGRATIONS_DIR } from "../src/db/migrate.ts";
import { createPool, type Db } from "../src/db/pool.ts";
import { ENUM_COLUMNS } from "../src/domain/enums.ts";
import { createTestDb, TEST_DATABASE_URL, type TestDb } from "../src/testing/db.ts";

const TABLES = [
  "project", "counter", "lead", "task", "task_issue", "task_dependency", "task_lead", "task_mr", "milestone",
  "plan_doc", "check", "card", "round", "rule", "regression_scenario",
  "verify_registration", "evidence", "verdict", "review_batch", "review_finding", "gate_decision",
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

describe("审核批次迁移在已有数据上（gix#10006）", () => {
  /** 只放编号 ≤ upto 的迁移文件，模拟线上库停在某个版本 */
  const dirUpTo = (upto: string) => {
    const d = mkdtempSync(path.join(tmpdir(), "gix3-mig-"));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith(".sql") && f.slice(0, 4) <= upto) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(d, f));
    return d;
  };
  let s: string;
  let db: Db;
  beforeAll(async () => {
    s = `t_mig_rb_${randomUUID().slice(0, 8)}`;
    await migrate(TEST_DATABASE_URL, s, dirUpTo("0801"));
    db = createPool({ connectionString: TEST_DATABASE_URL, schema: s, max: 2 });
  });
  afterAll(async () => {
    await db.end();
    await dropSchema(TEST_DATABASE_URL, s);
  });

  const seed = async () => {
    const p = await db.query("insert into project(key, name, gitlab_path) values ('mig', 'mig', 'x/mig') on conflict (key) do update set name = excluded.name returning id");
    const no = Math.floor(Math.random() * 1e6);
    const t = await db.query("insert into task(project_id, no, code, kind, title, status, created_by) values ($1,$2,$3,'requirement','t','open','human:qingkong') returning id", [p.rows[0].id, no, `M-${no}`]);
    const r = await db.query("insert into round(task_id, n, actor, expires_at) values ($1, 1, 'agent:x', now()) returning id", [t.rows[0].id]);
    return { task: t.rows[0].id as string, round: r.rows[0].id as string };
  };
  const finding = (x: { task: string; round: string }, batch: string, text: string, at: string) =>
    db.query("insert into review_finding(task_id, round_id, batch, text, by_kind, by, created_at) values ($1,$2,$3,$4,'model','codex',$5)", [x.task, x.round, batch, text, at]);

  it("0901 给已有意见按 batch 回填一行（取最早一条的时间）；0904 补回退期间新增、没有批次行的意见，并把旧协议批次退出收尾门", async () => {
    const a = await seed();
    const old = randomUUID();
    await finding(a, old, "旧意见 1", "2026-11-01T00:00:00Z");
    await finding(a, old, "旧意见 2", "2026-11-02T00:00:00Z");
    await migrate(TEST_DATABASE_URL, s, dirUpTo("0903"));
    expect((await db.query("select task_id, round_id, created_by, created_at, audit_protocol, identity_verified from review_batch where id = $1", [old])).rows).toEqual([
      { task_id: a.task, round_id: a.round, created_by: "system:migration-0901", created_at: "2026-11-01T00:00:00.000Z", audit_protocol: false, identity_verified: false },
    ]);
    // 运行中的 GIX 曾装过旧协议代码：建了一个 audit_protocol 批次（身份没核验、没收尾）
    const proto = randomUUID();
    await db.query("insert into review_batch(id, task_id, round_id, reviewer_session_id, reviewer_executor, prompt, audit_protocol, created_by) values ($1,$2,$3,'rev','codex','审核',true,'agent:rev')", [proto, a.task, a.round]);
    await finding(a, proto, "旧协议意见", "2026-11-17T08:25:00Z");
    // 之后退回不认 review_batch 的代码：新意见没有批次行
    const orphan = randomUUID();
    await finding(a, orphan, "回退期间 1", "2026-11-17T08:40:00Z");
    await finding(a, orphan, "回退期间 2", "2026-11-17T08:41:00Z");
    expect((await db.query("select 1 from review_batch where id = $1", [orphan])).rows).toHaveLength(0);

    const r = await migrate(TEST_DATABASE_URL, s);
    expect(r.applied).toContain("0904_review_batch_caller_identity.sql");
    expect((await db.query("select created_by, created_at, audit_protocol from review_batch where id = $1", [orphan])).rows).toEqual([
      { created_by: "system:migration-0904", created_at: "2026-11-17T08:40:00.000Z", audit_protocol: false },
    ]);
    const p = (await db.query("select reviewer_session_id, prompt, audit_protocol, identity_verified, protocol_note from review_batch where id = $1", [proto])).rows[0];
    expect(p).toMatchObject({ reviewer_session_id: "rev", prompt: "审核", audit_protocol: false, identity_verified: false });
    expect(p.protocol_note).toContain("旧协议");
    // 每条意见都有批次行
    expect((await db.query("select count(*)::int as n from review_finding f where not exists (select 1 from review_batch b where b.id = f.batch)")).rows[0].n).toBe(0);
  });
});
