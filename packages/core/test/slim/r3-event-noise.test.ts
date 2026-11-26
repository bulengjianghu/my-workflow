import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { call, seedProject } from "../w1/helpers.ts";
import { GL_PATH, seedTask, sha } from "../w2/seed.ts";

/**
 * gix#10028（L-74）事件日志降噪：审计日志只记状态变化，不记心跳。
 * - 对账空跑（没开 / 关提醒、没出错）不记 reconcile.run；有变化照记。
 * - 门判没补规则检查项不记 check.rule_added（以前 runWrite 兜底补一条空 payload 的）；补了逐条记、带检查项编号。
 * 改前（main d86b4a1）在同样场景下：reconcile.run 3 条、check.rule_added 3 条（全是空 payload）。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("r3_event_noise");
  await seedProject(env);
  await env.db.query("update project set gitlab_path = $1 where key = 'h5player'", [GL_PATH]);
});
afterAll(async () => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const maxId = async () => Number((await env.db.query("select coalesce(max(id), 0)::bigint as n from event")).rows[0].n);
/** 从 since 之后新增的事件：总数和两类噪音事件的条数 */
async function countSince(since: number) {
  const r = await env.db.query<{ action: string; payload: Record<string, unknown> }>("select action, payload from event where id > $1", [since]);
  const of = (a: string) => r.rows.filter((x) => x.action === a);
  return { total: r.rows.length, reconcile: of("reconcile.run").length, ruleAdded: of("check.rule_added"), };
}
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const manualCheck = (code: string) => ({ code, category: "manual", criteria: { text: `看一眼 ${code}` }, run_when: "pre_merge" });
const reconcile = () => reconcileAll(env.deps, {}, { project: "h5player" });

describe("L-74 事件日志只记状态变化", () => {
  it("空跑 3 次对账、3 次没命中规则的门判：两类事件都是 0", async () => {
    await seedTask(env, { task: "B-901", mrIid: 901, checks: [manualCheck("C1")] });
    gl().seedMr(GL_PATH, { iid: 901, sha: sha("1") });
    await reconcile(); // 第一次可能顺带做绕过核对等一次性的事，不计
    const since = await maxId();
    for (let i = 0; i < 3; i++) {
      const out = await reconcile();
      expect(out[0]!.opened).toEqual([]);
      expect(out[0]!.resolved).toEqual([]);
    }
    for (let i = 0; i < 3; i++) {
      const g = await call(env, "gate_check", { project: "h5player", mr_iid: 901 });
      expect(g.data.rule_added).toEqual([]);
    }
    const c = await countSince(since);
    console.log(`[L-74 改后] 6 次操作新增事件 ${c.total} 条：reconcile.run ${c.reconcile} 条（${pct(c.reconcile, c.total)}）、check.rule_added ${c.ruleAdded.length} 条（${pct(c.ruleAdded.length, c.total)}）；改前同场景 reconcile.run 3、check.rule_added 3`);
    expect(c.reconcile).toBe(0);
    expect(c.ruleAdded).toHaveLength(0);
  });

  it("对账真的关了一条提醒：记 1 条 reconcile.run（带 resolved 数）", async () => {
    const s = await seedTask(env, { task: "B-902", mrIid: 902, checks: [manualCheck("C1")] });
    // 改造前留下的旧种类提醒，下次对账自动关闭
    await env.db.query("insert into reminder(project_id, kind, task_id, dedupe_key, detail, first_seen, last_seen) values ($1,'unpushed',$2,'branch:feat/902','{}',now(),now())", [s.projectId, s.taskId]);
    const since = await maxId();
    const out = await reconcile();
    expect(out[0]!.resolved).toEqual(["unpushed:branch:feat/902"]);
    const r = await env.db.query("select payload from event where id > $1 and action = 'reconcile.run'", [since]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].payload).toMatchObject({ opened: 0, resolved: 1, errors: 0 });
  });

  it("门判真补了一条规则检查项：记 1 条带检查项编号的 check.rule_added；再判不重复记", async () => {
    const s = await seedTask(env, { task: "B-903", mrIid: 903, checks: [manualCheck("C1")] });
    await env.db.query(`insert into rule(project_id, paths, must_have, reason, source_kind, created_by) values ($1, $2, $3, '回前台要真机', 'human', 'human:qingkong')`, [s.projectId, ["src/fhls/foreground*"], JSON.stringify([{ category: "iphone" }])]);
    gl().seedMr(GL_PATH, { iid: 903, sha: sha("3") });
    gl().seedMrChanges(GL_PATH, 903, ["src/fhls/foreground.ts"]);
    const since = await maxId();
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 903 });
    expect(g.data.rule_added).toEqual(["C2"]);
    const again = await call(env, "gate_check", { project: "h5player", mr_iid: 903 });
    expect(again.data.rule_added).toEqual([]);
    const c = await countSince(since);
    expect(c.ruleAdded).toHaveLength(1);
    expect(c.ruleAdded[0]!.payload).toMatchObject({ task: "B-903", check: "C2", category: "iphone" });
  });
});
