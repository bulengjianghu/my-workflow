import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedProject } from "../w1/helpers.ts";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, hex64, seedTask, sha } from "../w2/seed.ts";

/**
 * GIX3 第 2 轮审核探测 A–D 的回归测试（F2）。
 * A：round_report 抢登别的任务的 MR；B：改动卡「要改」后再交被自动锁定；
 * C：一个包只由一个提交构建 / runId 不复用 / 运行早于登记；D：合入门按 MR 改动算规则档位。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("f2_fix2");
  await seedProject(env);
  await env.db.query("update project set gitlab_path = $1 where key = 'h5player'", [GL_PATH]);
});
afterAll(async () => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const stageOf = async (code: string) => (await env.db.query("select stage from task where code = $1", [code])).rows[0].stage as string;
const kinds = (g: { data: { missing: Array<{ kind: string; ref: string }> } }) => g.data.missing.map((m) => `${m.kind}:${m.ref}`);
const plans = async (task: string) =>
  (await env.db.query("select version, status from plan_version pv join task t on t.id = pv.task_id where t.code = $1 order by version", [task])).rows;

/** 夹具 Remote 报告换一套 runId（同一 runId 不许挂两个登记，每个用例用自己的） */
const REPORT0 = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
function putRuns(prefix: string): string[] {
  const ids = [1, 2, 3, 4, 5].map((i) => `${prefix}-${i}`);
  const report = { ...REPORT0, runs: (REPORT0.runs as Array<Record<string, unknown>>).map((r, k) => ({ ...r, runId: ids[k] })) };
  ids.forEach((id, k) => {
    const run = JSON.parse(readFileSync(path.join(REMOTE_DIR, "runs", `run-b17-${k + 1}.json`), "utf8"));
    env.deps.ports.remote.put(id, { ...run, runId: id }, { report, packageFingerprint: null });
  });
  return ids;
}
const iphoneCheck = { code: "C2", category: "iphone", criteria: { expect: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, required_level: "sealed" };

/** 走工具立项到某档位（规则定档） */
async function newTask(glob: string, tier: string, title: string) {
  await rule(env, [glob], [{ category: "manual" }], tier);
  const l = (await call(env, "lead_record", { kind: "requirement", text: title, source_type: "conversation" })).data.code;
  const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title, leads: [l], paths: [glob.replace("**", "a.ts")] });
  if (d.data.card) await call(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN); // 极小档立项免确认
  return d.data.task as string;
}
const verifyOnce = (task: string) => call(env, "verify_submit", { task, checks: [{ name: "看", category: "manual", criteria: { text: "看" } }] });
const cardOf = async (code: string) => (await call(env, "card_get", { card: code })).data;

describe("A round_report 不能把 MR 改挂到别的未关闭任务", () => {
  it("A1 极小档任务抢登别人的 MR → bad_input，hint 说属于哪个任务；登记不动", async () => {
    await seedTask(env, { task: "R-401", mrIid: 701, checks: [{ code: "C1", category: "manual", criteria: { text: "看" } }] });
    await seedTask(env, { task: "R-402", checks: [] });
    gl().seedMr(GL_PATH, { iid: 701, sha: sha("7") });
    const rep = await raw(env, "round_report", { project: "h5player", task: "R-402", sessionId: "sess-b17", done: "x", mr_iid: 701 }, agent("sess-b17"));
    expect(rep).toMatchObject({ ok: false, code: "bad_input" });
    expect((rep as { hint: string }).hint).toContain("R-401");
    expect((rep as { hint: string }).hint).toContain("mr_reassign");
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 701 });
    expect(g.data.task).toBe("R-401");
    expect(g.data.result).toBe("fail");
    // 汇报被整笔回滚：R-402 的轮次仍在途
    expect((await env.db.query("select 1 from round where task_id = (select id from task where code = 'R-402') and ended_at is null")).rows).toHaveLength(1);
  });

  it("A2 mr_reassign 只许人：智能体 forbidden；人改挂后门判按新任务，记事件", async () => {
    expect(await raw(env, "mr_reassign", { project: "h5player", mr_iid: 701, task: "R-402", reason: "挂错了" }, agent("sess-b17"))).toMatchObject({ ok: false, code: "forbidden" });
    const r = await call(env, "mr_reassign", { project: "h5player", mr_iid: 701, task: "R-402", reason: "挂错了" }, HUMAN);
    expect(r.data).toMatchObject({ mr_iid: 701, from: "R-401", to: "R-402" });
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 701 })).data.task).toBe("R-402");
    const ev = await env.db.query("select payload from event where action = 'task_mr.reassign'");
    expect(ev.rows[0].payload).toMatchObject({ mr_iid: 701, from: "R-401", to: "R-402", reason: "挂错了" });
  });

  it("A3 原任务已 done / dropped（MR 没合）→ 可以重新登记；已合入的 MR 不许智能体改挂", async () => {
    await seedTask(env, { task: "R-403", mrIid: 703, checks: [], stage: "dropped" });
    await seedTask(env, { task: "R-404", checks: [] });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-404", sessionId: "sess-b17", done: "x", mr_iid: 703 }, agent("sess-b17"))).toMatchObject({ ok: true });
    await seedTask(env, { task: "R-405", mrIid: 705, checks: [], stage: "done" });
    await env.db.query("update task_mr set state = 'merged' where mr_iid = 705");
    await seedTask(env, { task: "R-406", checks: [] });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-406", sessionId: "sess-b17", done: "x", mr_iid: 705 }, agent("sess-b17"))).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("B 改动卡「要改」后再交新版本：仍出改动卡、回原阶段", () => {
  async function startedTask(glob: string, tier: string) {
    const task = await newTask(glob, tier, `${tier} 改动`);
    await call(env, "plan_submit", { task, body: "v1", impact_paths: [glob] });
    if (tier === "large") await call(env, "card_decide", { card: (await env.db.query("select code from card where task_id = (select id from task where code = $1) and status = 'pending'", [task])).rows[0].code, decision: "confirm", via: "cli" }, HUMAN);
    const v = await verifyOnce(task);
    if (v.data.card) await call(env, "card_decide", { card: v.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await stageOf(task)).toBe("implement");
    return task;
  }

  for (const tier of ["small", "tiny"]) {
    it(`B-${tier} 开工后改方案 → 要改 → 再交：出改动卡、return_stage=implement、不自动锁；确认回 implement`, async () => {
      const task = await startedTask(`src/f2${tier}/**`, tier);
      const p2 = await call(env, "plan_submit", { task, body: "v2", impact_paths: [`src/f2${tier}/**`, "docs/**"] });
      expect(p2.data.card).toBeTruthy();
      await call(env, "card_decide", { card: p2.data.card, decision: "revise", reason: "写清楚", via: "cli" }, HUMAN);
      const p3 = await call(env, "plan_submit", { task, body: "v3 未经人看", impact_paths: [`src/f2${tier}/**`, "docs/**"] });
      expect(p3.data.card).toBeTruthy();
      expect(await cardOf(p3.data.card)).toMatchObject({ type: "plan", reason: "plan_changed", payload: expect.objectContaining({ return_stage: "implement" }) });
      expect(await plans(task)).toEqual([{ version: 1, status: "locked" }, { version: 2, status: "void" }, { version: 3, status: "pending" }]);
      const c = await call(env, "card_decide", { card: p3.data.card, decision: "confirm", via: "cli" }, HUMAN);
      expect(c.data.stage).toBe("implement");
    });
  }

  it("B-small 要改两次后驳回 → 回 implement，原锁定版本照旧", async () => {
    const task = await startedTask("src/f2small2/**", "small");
    let card = (await call(env, "plan_submit", { task, body: "v2", impact_paths: ["docs/**"] })).data.card;
    for (const n of [3, 4]) {
      await call(env, "card_decide", { card, decision: "revise", reason: "再改", via: "cli" }, HUMAN);
      card = (await call(env, "plan_submit", { task, body: `v${n}`, impact_paths: ["docs/**"] })).data.card;
      expect(card).toBeTruthy();
    }
    expect(await cardOf(card)).toMatchObject({ payload: expect.objectContaining({ return_stage: "implement" }) });
    await call(env, "card_decide", { card, decision: "reject", reason: "不改", via: "cli" }, HUMAN);
    expect(await stageOf(task)).toBe("implement");
    expect((await plans(task)).filter((p) => p.status === "locked").map((p) => p.version)).toEqual([1]);
  });

  it("B-medium 方案与验证卡要改后再交方案：return_stage=implement，驳回回 implement", async () => {
    const task = await newTask("src/f2med/**", "medium", "中档改动");
    await call(env, "plan_submit", { task, body: "v1", impact_paths: ["src/f2med/**"] });
    const v = await verifyOnce(task);
    await call(env, "card_decide", { card: v.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await stageOf(task)).toBe("implement");
    const p2 = await call(env, "plan_submit", { task, body: "v2", impact_paths: ["src/f2med/**"] });
    await call(env, "card_decide", { card: p2.data.card, decision: "revise", reason: "写清楚", via: "cli" }, HUMAN);
    const p3 = await call(env, "plan_submit", { task, body: "v3", impact_paths: ["src/f2med/**"] });
    expect(await cardOf(p3.data.card)).toMatchObject({ type: "plan_verify", reason: "plan_changed", payload: expect.objectContaining({ return_stage: "implement" }) });
    const r = await call(env, "card_decide", { card: p3.data.card, decision: "reject", reason: "不改", via: "cli" }, HUMAN);
    expect(r.data.stage).toBe("implement");
  });

  it("B-large 方案改动卡要改后再交：return_stage=implement，确认回 implement", async () => {
    const task = await startedTask("src/f2large/**", "large");
    const p2 = await call(env, "plan_submit", { task, body: "v2", impact_paths: ["src/f2large/**"] });
    await call(env, "card_decide", { card: p2.data.card, decision: "revise", reason: "写清楚", via: "cli" }, HUMAN);
    const p3 = await call(env, "plan_submit", { task, body: "v3", impact_paths: ["src/f2large/**"] });
    expect(await cardOf(p3.data.card)).toMatchObject({ type: "plan", reason: "plan_changed", payload: expect.objectContaining({ return_stage: "implement" }) });
    expect((await call(env, "card_decide", { card: p3.data.card, decision: "confirm", via: "cli" }, HUMAN)).data.stage).toBe("implement");
  });
});

describe("C 一个包只由一个提交构建；runId 只挂一个登记；运行早于登记不算", () => {
  it("C1 同一包指纹换提交登记 → bad_input；同提交（短 / 全）可以", async () => {
    await seedTask(env, { task: "B-411", mrIid: 711, checks: [iphoneCheck] });
    await seedTask(env, { task: "B-412", mrIid: 712, checks: [iphoneCheck] });
    const fp = hex64("4");
    await call(env, "verify_register", { project: "h5player", task: "B-411", check: "C2", package_fingerprint: fp, commit: sha("1") });
    const bad = await raw(env, "verify_register", { project: "h5player", task: "B-412", check: "C2", package_fingerprint: fp, commit: sha("2") });
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
    expect((bad as { hint: string }).hint).toContain(sha("1").slice(0, 8));
    expect(await raw(env, "verify_register", { project: "h5player", task: "B-412", check: "C2", package_fingerprint: fp, commit: sha("1").slice(0, 8) })).toMatchObject({ ok: true });
  });

  it("C2 同一批 runId 挂到第二个登记 → evidence_fetch 拒", async () => {
    await seedTask(env, { task: "B-413", mrIid: 713, checks: [iphoneCheck] });
    await seedTask(env, { task: "B-414", mrIid: 714, checks: [iphoneCheck] });
    const runs = putRuns("run-c2");
    const base = { project: "h5player", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("c") };
    const r1 = await call(env, "verify_register", { ...base, task: "B-413" });
    const r2 = await call(env, "verify_register", { ...base, task: "B-414" });
    const f1 = await call(env, "evidence_fetch", { project: "h5player", task: "B-413", source: "remote", registration: r1.data.registration, debug_id: "dbg-b17", run_ids: runs });
    expect(f1.data.fetched[0].verdict.state).toBe("pass");
    // 同一登记重取可以
    expect(await raw(env, "evidence_fetch", { project: "h5player", task: "B-413", source: "remote", registration: r1.data.registration, debug_id: "dbg-b17", run_ids: runs })).toMatchObject({ ok: true });
    const f2 = await raw(env, "evidence_fetch", { project: "h5player", task: "B-414", source: "remote", registration: r2.data.registration, debug_id: "dbg-b17", run_ids: [runs[0], ...putRuns("run-c2b").slice(1)] });
    expect(f2).toMatchObject({ ok: false, code: "bad_input" });
    expect((f2 as { message: string }).message).toContain(runs[0]);
  });

  it("C3 Remote 运行开始时间早于登记时间 → 证据不完整", async () => {
    await seedTask(env, { task: "B-415", mrIid: 715, checks: [iphoneCheck] });
    const runs = putRuns("run-c3");
    const saved = env.clock.now;
    env.clock.now = new Date("2026-11-16T13:00:00.000Z"); // 夹具运行 createdAt = 12:01
    try {
      const reg = await call(env, "verify_register", { project: "h5player", task: "B-415", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("c") });
      const f = await call(env, "evidence_fetch", { project: "h5player", task: "B-415", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: runs });
      expect(f.data.fetched[0].verdict.state).toBe("incomplete");
      expect(f.data.fetched[0].verdict.reason).toContain("登记");
    } finally {
      env.clock.now = saved;
    }
  });
});

describe("D 合入门按 MR 实际改动算规则档位", () => {
  it("D1 极小档任务 MR 改到小档规则路径 → 缺 tier；plan_submit 带改动路径升档出卡，验证设计要人重确认后才过", async () => {
    const task = await newTask("src/f2tiny-d/**", "tiny", "极小改动");
    await rule(env, ["src/f2hot/**"], [{ category: "manual" }], "small");
    await call(env, "plan_submit", { task, body: "v1", impact_paths: ["src/f2tiny-d/**"] });
    await verifyOnce(task); // 极小档：自动锁
    expect(await stageOf(task)).toBe("implement");
    const A = agent("sess-d1");
    await call(env, "task_claim", { project: "h5player", task, sessionId: "sess-d1" }, A);
    gl().seedMr(GL_PATH, { iid: 721, sha: sha("d1") });
    gl().seedMrChanges(GL_PATH, 721, ["src/f2tiny-d/a.ts", "src/f2hot/x.ts"]);
    await call(env, "round_report", { project: "h5player", task, sessionId: "sess-d1", done: "实现", mr_iid: 721 }, A);
    const C1 = (await env.db.query(`select code from "check" where task_id = (select id from task where code = $1) and status = 'active'`, [task])).rows[0].code;
    await call(env, "evidence_fetch", { project: "h5player", task, source: "manual", check: C1, outcome: "pass", mr_iid: 721 }, HUMAN);
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 721 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toContainEqual(expect.objectContaining({ kind: "tier", ref: task, hint: expect.stringContaining("plan_submit") }));

    // 智能体经 plan_submit 带改动路径 → 自动升到小档并出方案有改动卡（不再自动锁定）
    await call(env, "task_claim", { project: "h5player", task, sessionId: "sess-d1" }, A);
    const p2 = await call(env, "plan_submit", { task, body: "v2 扩到 hot", impact_paths: ["src/f2tiny-d/**", "src/f2hot/**"] });
    expect(p2.data.tier).toBe("small");
    expect(await cardOf(p2.data.card)).toMatchObject({ type: "plan", reason: "plan_changed" });
    await call(env, "card_decide", { card: p2.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await stageOf(task)).toBe("implement");
    // 验证设计是极小档时自动锁的 → 小档要人确认
    const g2 = await call(env, "gate_check", { project: "h5player", mr_iid: 721 });
    expect(kinds(g2)).not.toContain(`tier:${task}`);
    expect(kinds(g2)).toContain(`verify_design:${task}`);
    const v2 = await call(env, "verify_submit", { task, checks: [{ code: C1, name: "看", category: "manual", criteria: { text: "看" } }] });
    expect(v2.data.card).toBeTruthy();
    await call(env, "card_decide", { card: v2.data.card, decision: "confirm", via: "cli" }, HUMAN);
    await call(env, "evidence_fetch", { project: "h5player", task, source: "manual", check: C1, outcome: "pass", mr_iid: 721 }, HUMAN);
    const g3 = await call(env, "gate_check", { project: "h5player", mr_iid: 721 });
    expect(g3.data.missing).toEqual([]);
    expect(g3.data.result).toBe("pass");
  });

  it("D2 极小档 verify_submit 时 MR 改动命中更高档规则 → 升档出验证卡，不自动锁", async () => {
    const task = await newTask("src/f2tiny-e/**", "tiny", "极小改动二");
    await rule(env, ["src/f2hot2/**"], [{ category: "manual" }], "small");
    await call(env, "plan_submit", { task, body: "v1", impact_paths: ["src/f2tiny-e/**"] });
    await verifyOnce(task);
    const A = agent("sess-d2");
    await call(env, "task_claim", { project: "h5player", task, sessionId: "sess-d2" }, A);
    gl().seedMr(GL_PATH, { iid: 722, sha: sha("d2") });
    gl().seedMrChanges(GL_PATH, 722, ["src/f2hot2/x.ts"]);
    await call(env, "round_report", { project: "h5player", task, sessionId: "sess-d2", done: "实现", mr_iid: 722 }, A);
    const v2 = await call(env, "verify_submit", { task, checks: [{ name: "看", category: "manual", criteria: { text: "看两眼" } }] });
    expect(v2.data.tier).toBe("small");
    expect(v2.data.card).toBeTruthy();
    expect(v2.data.verify_status).toBe("pending");
  });
});
