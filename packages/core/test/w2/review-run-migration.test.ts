import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropSchema, migrate, MIGRATIONS_DIR } from "../../src/db/migrate.ts";
import { createPool, type Db } from "../../src/db/pool.ts";
import { TEST_DATABASE_URL } from "../../src/testing/db.ts";

/** 迁移 1003（审核第 1 轮 F4 / F16）：已有批次按 review_run id 回填；waive 字段新增 */

const dirUpTo = (upto: string) => {
  const d = mkdtempSync(path.join(tmpdir(), "gix3-mig-"));
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith(".sql") && f.slice(0, 4) <= upto) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(d, f));
  return d;
};

let s: string;
let db: Db;
beforeAll(async () => {
  s = `t_mig_1003_${randomUUID().slice(0, 8)}`;
  await migrate(TEST_DATABASE_URL, s, dirUpTo("1002"));
  db = createPool({ connectionString: TEST_DATABASE_URL, schema: s, max: 2 });
});
afterAll(async () => {
  await db.end();
  await dropSchema(TEST_DATABASE_URL, s);
});

describe("迁移 1003", () => {
  it("只把审核进行期间、identity_verified 的同任务同会话批次关联到那次 review_run；迟到 / 自报 / 别的任务不关联", async () => {
    const p = (await db.query("insert into project(key, name, gitlab_path) values ('mig', 'mig', 'x/mig') returning id")).rows[0].id as string;
    const task = async (no: number) => (await db.query("insert into task(project_id, no, code, kind, title, status, created_by) values ($1,$2,$3,'requirement','t','open','human:qingkong') returning id", [p, no, `M-${no}`])).rows[0].id as string;
    const [t1, t2] = [await task(1), await task(2)];
    const run = (
      await db.query(
        "insert into review_run(project_id, task_id, n, reviewer, session_id, commit_sha, prompt, status, requested_by, created_at, finished_at) values ($1,$2,1,'codex','review-aaaa0001','abc','提示词','done','agent:x','2026-11-18T01:00:00Z','2026-11-18T01:30:00Z') returning id",
        [p, t1],
      )
    ).rows[0].id as string;
    const batch = async (taskId: string, session: string, verified: boolean, at: string) =>
      (await db.query("insert into review_batch(task_id, reviewer_session_id, identity_verified, created_by, created_at) values ($1,$2,$3,'agent:x',$4) returning id", [taskId, session, verified, at])).rows[0].id as string;
    const inRun = await batch(t1, "review-aaaa0001", true, "2026-11-18T01:10:00Z");
    const late = await batch(t1, "review-aaaa0001", false, "2026-11-18T02:00:00Z");
    const lateVerified = await batch(t1, "review-aaaa0001", true, "2026-11-18T02:00:00Z");
    const otherTask = await batch(t2, "review-aaaa0001", true, "2026-11-18T01:10:00Z");
    const self = await batch(t1, "self-1", false, "2026-11-18T01:10:00Z");

    const r = await migrate(TEST_DATABASE_URL, s);
    expect(r.applied).toContain("1003_review_run_link_waive.sql");
    const linked = (await db.query("select id, review_run_id from review_batch")).rows.reduce((m, x) => ({ ...m, [x.id]: x.review_run_id }), {} as Record<string, string | null>);
    expect(linked).toEqual({ [inRun]: run, [late]: null, [lateVerified]: null, [otherTask]: null, [self]: null });
    const cols = (await db.query("select column_name from information_schema.columns where table_schema = $1 and table_name = 'review_run' and column_name like 'waive%'", [s])).rows.map((x) => x.column_name).sort();
    expect(cols).toEqual(["waive_reason", "waived_at", "waived_by"]);
  });
});
