import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { call, HUMAN, raw } from "../w1/helpers.ts";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, TEST_REF, hex64, junit, seedCi, sha } from "../w2/seed.ts";

/** 统计六个数；round_report 审核意见落表；项目登记工具；没项目时的提示；check_status 文案；版本级检查走 Remote。 */

let env: TestEnv;
let pid = "";
const SINCE = "2000-01-01T00:00:00Z";
const UNTIL = "2100-01-01T00:00:00Z";

async function task(code: string, stage = "implement") {
  const r = await env.db.query(`insert into task(project_id, no, code, kind, title, stage, created_by) values ($1,$2,$3,'requirement','t',$4,'human:q') returning id`, [pid, Number(code.split("-")[1]), code, stage]);
  return r.rows[0].id as string;
}
async function ev(action: string, payload: Record<string, unknown>, subjectId: string | null = null) {
  await env.db.query(`insert into event(actor, action, project_id, subject_type, subject_id, payload) values ('system:t',$1,$2,'x',$3,$4)`, [action, pid, subjectId, payload]);
}
let cardNo = 100;
async function card(type: string, status: string, waitMs: number) {
  const no = ++cardNo;
  const r = await env.db.query(
    `insert into card(project_id, no, code, type, subject_type, title, status, decided_by, decided_at, via, created_by) values ($1,$2,$3,$4,'plan_version','x',$5,'human:q',now(),'cli','agent:a') returning id`,
    [pid, no, `K-${no}`, type, status],
  );
  await ev("card.decide", { wait_ms: waitMs }, r.rows[0].id);
}

beforeAll(async () => {
  env = await createTestEnv("w3_stats");
});
afterAll(() => env.cleanup());

describe("没登记项目时", () => {
  it("resolveProject 提示先 gix3 project add；project_register 只许人，登记后 project_list 能看到", async () => {
    const e = await raw(env, "lead_list", {});
    expect(e).toMatchObject({ ok: false, code: "no_project", message: "还没有登记项目" });
    expect(e.ok ? "" : e.hint).toContain("gix3 project add");
    expect(await raw(env, "project_register", { key: "h5player", gitlab_path: GL_PATH })).toMatchObject({ ok: false, code: "forbidden" });
    const r = await call(env, "project_register", { key: "h5player", gitlab_path: GL_PATH, local_repo_path: "/repo/h5" }, HUMAN);
    expect(r.data).toMatchObject({ key: "h5player", created: true, local_repo_path: "/repo/h5" });
    const r2 = await call(env, "project_register", { key: "h5player", gitlab_path: GL_PATH, default_branch: "master" }, HUMAN);
    expect(r2.data).toMatchObject({ created: false, default_branch: "master", local_repo_path: "/repo/h5" });
    await call(env, "project_register", { key: "h5player", gitlab_path: GL_PATH, default_branch: "main" }, HUMAN);
    const l = await call(env, "project_list", {});
    expect(l.data.projects).toEqual([expect.objectContaining({ key: "h5player" })]);
    pid = (await env.db.query("select id from project where key = 'h5player'")).rows[0].id;
    await runWrite(env.db, { kind: "system", id: "t" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "other", gitlab_path: "web/other" }));
    expect(await raw(env, "lead_list", {})).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("round_report 的审核意见落表、check_status 文案", () => {
  it("汇报里的意见写进审核意见表（同原文不重复），未结论的挡合入门；有结论的补结论", async () => {
    const id = await task("R-201");
    await env.db.query(`insert into "check"(task_id, code, name, category, criteria) values ($1,'C1','单测','unit',$2)`, [id, JSON.stringify({ text: "x", tests: [TEST_REF] })]);
    await env.db.query(`insert into "check"(task_id, code, name, category, required_level) values ($1,'C2','真机','iphone','sealed')`, [id]);
    await env.db.query(`insert into round(task_id, n, kind, actor, expires_at) values ($1,1,'implement','agent:s1', now() + interval '2 hours')`, [id]);
    // F1-1：合入门要求已锁定的验证设计
    await env.db.query(`insert into verify_design(task_id, version, status, locked_at, locked_by, created_by) values ($1, 1, 'locked', now(), 'human:q', 'agent:s1')`, [id]);
    seedCi(env, { mrIid: 401, head: sha("4"), pipelineId: 7001, jobId: 8001, junit: junit("pass"), testFileSha: hex64("5") });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-201", sessionId: "s1", done: "x", review_findings: [{ text: "a", by_kind: "model", by: "m", conclusion: "fixed" }] }, { kind: "agent", id: "s1" })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "round_report", { project: "h5player", task: "R-201", sessionId: "s1", done: "x", evidence: [{ source: "ci", mr_iid: 401, run_id: "x" }] }, { kind: "agent", id: "s1" })).toMatchObject({ ok: false, code: "bad_input" });
    const r = await call(
      env,
      "round_report",
      {
        project: "h5player", task: "R-201", sessionId: "s1", done: "做完", mr_iid: 401, evidence: [{ source: "ci", mr_iid: 401 }],
        review_findings: [
          { text: "计时器没清", by_kind: "model", by: "gpt", conclusion: "open" },
          { text: "命名不清楚", by_kind: "human", by: "qingkong", conclusion: "wont_fix", detail: "沿用旧名" },
        ],
      },
      { kind: "agent", id: "s1" },
    );
    expect(r.data.review_findings.map((f: { conclusion: string }) => f.conclusion)).toEqual(["open", "wont_fix"]);
    expect(r.data.auto_fetch.fetched).toEqual([expect.objectContaining({ check: "C1", outcome: "pass" })]);
    const st = await call(env, "check_status", { project: "h5player", task: "R-201", mr_iid: 401 });
    expect(st.next.text).toBe("缺证据 1 项：C2");
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 401 });
    expect(g.data.missing.map((m: { kind: string }) => m.kind).sort()).toEqual(["check", "review_finding"]);
    // 下一轮汇报带上结论 → 补结论，不重复记
    await env.db.query(`insert into round(task_id, n, kind, actor, expires_at) values ($1,2,'rework','agent:s2', now() + interval '2 hours')`, [id]);
    await call(env, "round_report", { project: "h5player", task: "R-201", sessionId: "s2", done: "改了", review_findings: [{ text: "计时器没清", by_kind: "model", by: "gpt", conclusion: "fixed", fix_commit: sha("4") }] }, { kind: "agent", id: "s2" });
    const rows = await env.db.query("select text, conclusion, fix_commit from review_finding where task_id = $1 order by created_at", [id]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { text: "计时器没清", conclusion: "fixed", fix_commit: sha("4") },
        { text: "命名不清楚", conclusion: "wont_fix", fix_commit: null },
      ]),
    );
    const g2 = await call(env, "gate_check", { project: "h5player", mr_iid: 401 });
    expect(g2.data.missing.map((m: { kind: string; ref: string }) => `${m.kind}:${m.ref}`)).toEqual(["check:C2"]);
  });
});

describe("版本级检查走 Remote（绑候选包指纹）、豁免驳回、版本级轮次续期与释放", () => {
  it("回归场景按场景定义里的断言判；候选包指纹相符 5/5 通过", async () => {
    await call(env, "scenario_upsert", { project: "h5player", code: "B-17", name: "切后台 20 秒回前台", remote_scenario: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, HUMAN);
    const r202 = await task("R-202", "merge");
    // F1-6：「已合入」只认 task_mr.state = 'merged'
    await env.db.query(`insert into task_mr(project_id, mr_iid, task_id, state, head_sha) values ($1, 402, $2, 'merged', $3)`, [pid, r202, sha("7")]);
    const c = await call(env, "release_create", { project: "h5player", version: "5.3.0", candidate_fingerprint: REMOTE_REG.fingerprint, tasks: ["R-202"] });
    expect(c.data.version_checks.map((v: { code: string; name: string }) => `${v.code} ${v.name}`)).toEqual(["V1 ↺B-17 切后台 20 秒回前台", "V2 发版冒烟"]);
    const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
    const runs = [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`);
    for (const id of runs) env.deps.ports.remote.put(id, readFileSync(path.join(REMOTE_DIR, "runs", `${id}.json`), "utf8"), { report });
    // F1-4 / F1-9：版本级检查真机先登记（断言来自回归场景定义），再按登记号取
    const reg = await call(env, "verify_register", { project: "h5player", release: "5.3.0", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7") });
    expect(reg.data).toMatchObject({ release: "5.3.0", check: "V1", min_runs: 5 });
    const f = await call(env, "release_check_fetch", { project: "h5player", version: "5.3.0", check: "V1", source: "remote", registration: reg.data.registration, run_ids: runs, debug_id: "dbg-b17" });
    expect(f.data).toMatchObject({ source: "remote", level: "sealed", outcome: "pass", verdict: { state: "pass", subject_ref: REMOTE_REG.fingerprint } });
    // 豁免整个任务被驳回 → 不算豁免、待批阻塞消失
    const w = await call(env, "release_waiver_request", { project: "h5player", version: "5.3.0", task: "R-202", reason: "试" });
    await call(env, "card_decide", { card: w.data.card, decision: "reject", reason: "不批", via: "cli" }, HUMAN);
    const st = await call(env, "release_status", { project: "h5player", version: "5.3.0" });
    expect(st.data.waivers).toEqual([expect.objectContaining({ status: "rejected" })]);
    expect(st.data.blockers.map((b: { kind: string; ref: string }) => `${b.kind}:${b.ref}`)).toEqual(["version_check:V2"]);
    // 版本级检查轮次：领取 / 续期 / 释放
    const a = { kind: "agent" as const, id: "sv" };
    await call(env, "task_claim", { project: "h5player", task: "5.3.0 版本级检查", sessionId: "sv" }, a);
    const rn = await call(env, "task_renew", { project: "h5player", task: "5.3.0", sessionId: "sv" }, a);
    expect(rn.data.n).toBe(1);
    expect(await raw(env, "task_renew", { project: "h5player", task: "5.3.0", sessionId: "other" }, { kind: "agent", id: "other" })).toMatchObject({ ok: false, code: "not_your_round" });
    const rl = await call(env, "task_release", { project: "h5player", task: "5.3.0", sessionId: "sv", reason: "换人" }, a);
    expect(rl.data.end_kind).toBe("release");
  });
});

describe("统计六个数", () => {
  it("只从事件、轮次、卡、证据、判定、门判算", async () => {
    const env2 = env;
    const a = await task("R-301");
    const b = await task("R-302");
    const ts = (h: number) => new Date(Date.now() - h * 3600000).toISOString();
    // ① 首轮：R-301 第 1 个实现轮后直接过门；R-302 第 1 轮后门不过、返工后才过
    await env2.db.query(`insert into round(task_id, n, kind, actor, claimed_at, expires_at, ended_at, end_kind) values ($1,1,'implement','agent:x',$2,$2,$3,'report')`, [a, ts(10), ts(9)]);
    await env2.db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, created_by, created_at) values ($1,$2,501,'h501','pass','agent:x',$3)`, [pid, a, ts(8)]);
    await env2.db.query(`insert into round(task_id, n, kind, actor, claimed_at, expires_at, ended_at, end_kind) values ($1,1,'implement','agent:x',$2,$2,$3,'report')`, [b, ts(10), ts(9)]);
    await env2.db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at) values ($1,$2,502,'h502a','fail',$3,'agent:x',$4)`, [pid, b, JSON.stringify([{ kind: "check", state: "fail" }]), ts(8)]);
    await env2.db.query(`insert into round(task_id, n, kind, actor, claimed_at, expires_at, ended_at, end_kind) values ($1,2,'rework','agent:x',$2,$2,$3,'report')`, [b, ts(7), ts(6)]);
    await env2.db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, created_by, created_at) values ($1,$2,502,'h502b','pass','agent:x',$3)`, [pid, b, ts(5)]);
    // ② 人关：立项 1 张确认（等 2 小时）；方案与验证 1 张要改 + 1 张确认
    await card("intake", "confirmed", 2 * 3600000);
    await card("plan_verify", "revise", 3600000);
    await card("plan_verify", "confirmed", 3 * 3600000);
    // ④⑥ 合入：!501 带最终版本证据；!502 合入的是 h502c（门判后又推了）；!503 绕过
    await ev("mr.merged", { mr_iid: 501, head_sha: "h501" });
    await ev("mr.merged", { mr_iid: 502, head_sha: "h502c" });
    await ev("gate.bypass", { mr_iid: 503, sha: "h503" });

    const s = await call(env, "stats", { project: "h5player", since: SINCE, until: UNTIL });
    const d = s.data;
    // R-201（上面那条）第 1 轮后门判不过、开了返工轮 → 也不算首轮通过
    expect(d.first_round_pass).toMatchObject({ rate: 33.3, passed: 1, total: 3, failed_tasks: ["R-201", "R-302"] });
    expect(d.gates.intake).toMatchObject({ decided: 1, vetoed: 0, avg_wait_hours: 2 });
    expect(d.gates.plan_verify).toMatchObject({ decided: 2, vetoed: 1, veto_rate: 50, caught_real: 1, avg_wait_hours: 2 });
    expect(d.gates.pre_merge.decided).toBeGreaterThanOrEqual(4);
    expect(d.gates.pre_merge.caught_real).toBeGreaterThanOrEqual(2); // R-302 的 fail + R-201 的审核意见
    expect(d.verify_cost).toMatchObject({ device_runs: 5, tasks: 1, reruns: 0 });
    expect(d.merged_with_final_evidence).toMatchObject({ merged: 3, with_evidence: 1, without: [502, 503] });
    expect(d.bypass).toMatchObject({ count: 1, merged: 3, mrs: [503] });
    expect(d.escapes.total).toBe(0);
  });
});
