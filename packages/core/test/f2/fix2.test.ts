import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedProject } from "../w1/helpers.ts";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, hex64, seedTask, sha } from "../w2/seed.ts";

/**
 * GIX3 第 2 轮审核探测的回归测试（F2）。
 * A：round_report 抢登别的任务的 MR；C：一个包只由一个提交构建 / runId 不复用 / 运行早于登记。
 * （B 改动卡、D 档位随 K1 去掉了卡与档位，用例删除。）
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("f2_fix2");
  await seedProject(env);
  await env.db.query("update project set gitlab_path = $1 where key = 'h5player'", [GL_PATH]);
});
afterAll(async () => env.cleanup());

const gl = () => env.deps.ports.gitlab;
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
    await seedTask(env, { task: "R-403", mrIid: 703, checks: [], status: "dropped" });
    await seedTask(env, { task: "R-404", checks: [] });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-404", sessionId: "sess-b17", done: "x", mr_iid: 703 }, agent("sess-b17"))).toMatchObject({ ok: true });
    await seedTask(env, { task: "R-405", mrIid: 705, checks: [], status: "done" });
    await env.db.query("update task_mr set state = 'merged' where mr_iid = 705");
    await seedTask(env, { task: "R-406", checks: [] });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-406", sessionId: "sess-b17", done: "x", mr_iid: 705 }, agent("sess-b17"))).toMatchObject({ ok: false, code: "bad_input" });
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
