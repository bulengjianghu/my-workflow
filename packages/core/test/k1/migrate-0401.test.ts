import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, type Db } from "../../src/db/pool.ts";
import { dropSchema, migrate, MIGRATIONS_DIR } from "../../src/db/migrate.ts";
import { TEST_DATABASE_URL } from "../../src/testing/db.ts";

/**
 * 迁移 0401（K1）在旧数据上的映射：先只跑 0401 之前的迁移、按旧表结构灌数据，再跑 0401。
 * 只用 gix3_test 的独立 schema，不碰正式库。
 */

const schema = `t_k1mig_${randomUUID().slice(0, 8)}`;
let db: Db;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const old = mkdtempSync(path.join(tmpdir(), "gix3-mig-old-"));
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith(".sql") && f < "0401") copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(old, f));
  await migrate(TEST_DATABASE_URL, schema, old);
  db = createPool({ connectionString: TEST_DATABASE_URL, schema, max: 2 });
  const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
  ids.p = (await q("insert into project(key, name, gitlab_path) values ('h5player','h5player','web/h5player') returning id")).id;
  const task = async (code: string, kind: string, stage: string, tier = "medium") =>
    (ids[code] = (await q(`insert into task(project_id, no, code, kind, title, stage, tier, created_by) values ($1,$2,$3,$4,$5,$6,$7,'human:q') returning id`, [ids.p, Number(code.slice(2)), code, kind, `${code} 标题`, stage, tier])).id);
  await task("B-17", "defect", "review_verify", "large");
  await task("R-41", "requirement", "accept");
  await task("R-43", "requirement", "plan", "small");
  await task("R-44", "requirement", "dropped");
  await task("R-45", "requirement", "implement"); // 与 R-41 关联同一个主 issue
  await db.query("insert into task_issue(task_id, role, issue_iid, issue_url) values ($1,'main',501,'u501'), ($2,'main',505,'u505'), ($3,'main',505,'u505'), ($4,'related',777,null)", [ids["B-17"], ids["R-41"], ids["R-45"], ids["B-17"]]);
  // 方案 / 验证设计各版本
  await db.query(`insert into plan_version(task_id, version, body, impact_paths, status, locked_at, locked_by, created_by, created_at) values
    ($1,1,'方案 v1','{src/fhls/**}','void',null,null,'agent:a', now() - interval '3 hour'),
    ($1,2,'方案 v2','{src/fhls/foreground*}','locked',now(),'human:q','agent:a', now() - interval '2 hour')`, [ids["B-17"]]);
  ids.vd = (await q(`insert into verify_design(task_id, version, checks, status, locked_at, locked_by, created_by, created_at) values ($1,1,'[{"code":"C1"},{"code":"C2"}]','locked',now(),'human:q','agent:a', now() - interval '1 hour') returning id`, [ids["B-17"]])).id;
  ids.rule = (await q(`insert into rule(project_id, paths, must_have, tier, reason, source_kind, created_by) values ($1,'{src/fhls/**}','[{"category":"iphone"}]','large','真机','human','human:q') returning id`, [ids.p])).id;
  await db.query(`insert into "check"(task_id, verify_design_id, code, name, category, from_rule_id) values ($1,$2,'C1','单测','unit',null), ($1,$2,'C2','真机','iphone',$3)`, [ids["B-17"], ids.vd, ids.rule]);
  await db.query(`insert into defect_step(task_id, step, body, created_by) values ($1,'reproduce','{"result":"10 次 7 次"}','agent:a'), ($1,'root_cause','{"summary":"只看播放状态"}','agent:a')`, [ids["B-17"]]);
  await db.query(`insert into card(project_id, task_id, no, code, type, subject_type, reason, title, questions, status, decided_by, decided_at, via, created_by) values
    ($1,$2,1,'K-1','intake','intake','first','立项','[{"id":"q1","text":"?","options":[{"id":"a","label":"A"}]},{"id":"tier","text":"档位","options":[{"id":"large","label":"大档"}],"preselected":"large"}]','confirmed','human:q',now(),'chat','agent:a'),
    ($1,$2,2,'K-2','plan_verify','plan_and_verify','first','方案与验证','[]','confirmed','human:q',now(),'cli','agent:a'),
    ($1,$2,3,'K-3','verify','verify_design','test_changed','测试有改动','[]','pending',null,null,null,'agent:a'),
    ($1,null,4,'K-4','attribution','attribution','other','归因','[]','confirmed','human:q',now(),'cli','agent:a')`, [ids.p, ids["B-17"]]);
  await db.query(`insert into round(task_id, n, kind, actor, expires_at, ended_at, end_kind) values ($1,1,'plan','agent:a',now(),now(),'report'), ($1,2,'fix','agent:b',now(),now(),'report')`, [ids["B-17"]]);
  ids.round2 = (await q("select id from round where task_id = $1 and n = 2", [ids["B-17"]])).id;
  await db.query(`insert into review_finding(task_id, round_id, text, by_kind, by) values ($1,$2,'a','model','m'), ($1,$2,'b','model','m'), ($1,null,'c','human','q')`, [ids["B-17"], ids.round2]);
  await db.query(`insert into task_issue_pending(task_id, plan, body) values ($1,'{"mode":"create"}','x')`, [ids["R-43"]]);

  const r = await migrate(TEST_DATABASE_URL, schema);
  expect(r.applied[0]).toBe("0401_k1_fact_state.sql"); // 之后的迁移（K2 05xx / K3 06xx）也会一并跑
});
afterAll(async () => {
  await db.end();
  if (process.env.GIX3_TEST_KEEP !== "1") await dropSchema(TEST_DATABASE_URL, schema);
});

const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;

describe("迁移 0401：旧数据按事实映射", () => {
  it("阶段 → 事实；有主 issue 的任务号改成 #iid；同 issue 的后一个任务保留旧编号；档位丢弃", async () => {
    const rows = await one("select id, code, no, status, issue_iid, issue_url from task order by created_at, id");
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[ids["B-17"]!]).toMatchObject({ code: "#501", no: 501, status: "open", issue_iid: 501, issue_url: "u501" });
    expect(by[ids["R-41"]!]).toMatchObject({ code: "#505", status: "merged", issue_iid: 505 });
    expect(by[ids["R-45"]!]).toMatchObject({ code: "R-45", status: "open", issue_iid: null });
    expect(by[ids["R-43"]!]).toMatchObject({ code: "R-43", status: "open", issue_iid: null });
    expect(by[ids["R-44"]!]).toMatchObject({ status: "dropped" });
    const cols = (await one("select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'task'")).map((r) => r.column_name);
    for (const c of ["stage", "tier", "tier_source", "tier_reason", "rule_tier", "sub_status", "intake_skipped_reason"]) expect(cols).not.toContain(c);
    expect((await one("select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'rule' and column_name = 'tier'")).length).toBe(0);
  });

  it("方案 / 验证设计 → 方案档案（按时间追加，作废的不迁）；检查项来源；缺陷子步骤 → 节点", async () => {
    const docs = await one("select version, body, impact_paths, legacy from plan_doc where task_id = $1 order by version", [ids["B-17"]]);
    expect(docs.map((d) => [d.version, d.legacy.from, d.legacy.version])).toEqual([[1, "plan_version", 2], [2, "verify_design", 1]]);
    expect(docs[1]!.body).toContain("C1、C2");
    expect(docs[1]!.impact_paths).toEqual(["src/fhls/foreground*"]);
    await expect(db.query("delete from plan_doc")).rejects.toThrow(/只追加/);
    expect(await one(`select code, source from "check" order by code`)).toEqual([{ code: "C1", source: "agent" }, { code: "C2", source: "rule" }]);
    expect((await one("select name, note from milestone where task_id = $1 order by created_at, name", [ids["B-17"]])).map((m) => m.name).sort()).toEqual(["复现", "根因"]);
    for (const t of ["defect_step", "plan_version", "verify_design", "task_issue_pending"])
      expect((await one("select 1 from information_schema.tables where table_schema = current_schema() and table_name = $1", [t])).length).toBe(0);
  });

  it("卡：方案 / 验证卡 → 发问（已拍板的留作过程，待确认的作废）；归因卡 → 审批卡；立项卡去掉档位题", async () => {
    const cards = Object.fromEntries((await one("select code, type, subject_type, status, reason, questions, payload from card")).map((c) => [c.code, c]));
    expect(cards["K-1"].questions.map((q: { id: string }) => q.id)).toEqual(["q1"]);
    expect(cards["K-2"]).toMatchObject({ type: "ask", subject_type: "ask", status: "confirmed", payload: expect.objectContaining({ legacy_type: "plan_verify", mode: "blocking" }) });
    expect(cards["K-3"]).toMatchObject({ type: "ask", status: "void", reason: "other" });
    expect(cards["K-4"]).toMatchObject({ type: "approval", subject_type: "rule_change", payload: expect.objectContaining({ legacy_type: "attribution" }) });
  });

  it("执行段不分种类；审核意见按原轮次分批", async () => {
    expect((await one("select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'round' and column_name = 'kind'")).length).toBe(0);
    const f = await one("select text, batch from review_finding order by text");
    expect(f[0]!.batch).toBe(f[1]!.batch);
    expect(f[0]!.batch).toBe(ids.round2);
    expect(f[2]!.batch).not.toBe(f[0]!.batch);
  });
});
