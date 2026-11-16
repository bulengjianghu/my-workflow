import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedProject } from "../w1/helpers.ts";
import { GL_PATH, L3_BUILD_HASH, L3_FILE, REMOTE_DIR, REMOTE_REG, TEST_FILE, hex64, junit, putRemoteRunsAs, seedCi, seedTask, sha } from "../w2/seed.ts";

/**
 * GIX3 独立审核阻塞项 1–10 的回归测试（F1）。审核探测 P1–P5 改写在对应条目里。
 * 夹具：W2 的 seedTask（SQL 直插任务 / 检查项 / 已锁验证设计）+ W1 的工具流。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("f1_blocking");
  await seedProject(env);
  // seedTask 的项目 gitlab_path 用 GL_PATH
  await env.db.query("update project set gitlab_path = $1 where key = 'h5player'", [GL_PATH]);
});
afterAll(async () => env.cleanup());

const A = agent("sess-f1");
const RUNS = [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`);
const putRemoteRuns = () => {
  const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
  for (const id of RUNS) env.deps.ports.remote.put(id, readFileSync(path.join(REMOTE_DIR, "runs", `${id}.json`), "utf8"), { report, packageFingerprint: null });
};
const gl = () => env.deps.ports.gitlab;
const kinds = (g: { data: { missing: Array<{ kind: string; ref: string }> } }) => g.data.missing.map((m) => `${m.kind}:${m.ref}`);
const stageOf = async (code: string) => (await env.db.query("select stage from task where code = $1", [code])).rows[0].stage as string;
const manualCheck = (code: string, run_when = "pre_merge") => ({ code, category: "manual", criteria: { text: `看一眼 ${code}` }, run_when });

describe("1 合入门看阶段、待确认卡、已锁验证设计、零检查项", () => {
  it("P3 任务还在方案格 → 不过（stage）", async () => {
    await seedTask(env, { task: "R-301", mrIid: 601, checks: [], stage: "plan" });
    gl().seedMr(GL_PATH, { iid: 601, sha: sha("1") });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 601 });
    expect(g.data.result).toBe("fail");
    expect(kinds(g)).toContain("stage:R-301");
  });

  it("有待确认的方案与验证卡 → 不过，说明等哪张卡", async () => {
    const s = await seedTask(env, { task: "R-302", mrIid: 602, checks: [manualCheck("C1")] });
    await env.db.query(`insert into card(project_id, task_id, no, code, type, subject_type, title, created_by) values ($1,$2,9302,'K-9302','plan_verify','plan_and_verify','x','agent:x')`, [s.projectId, s.taskId]);
    gl().seedMr(GL_PATH, { iid: 602, sha: sha("2") });
    await call(env, "evidence_fetch", { project: "h5player", task: "R-302", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 602 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toContainEqual(expect.objectContaining({ kind: "card", ref: "K-9302", hint: expect.stringContaining("K-9302") }));
  });

  it("没有已锁定的验证设计 → 不过", async () => {
    await seedTask(env, { task: "R-303", mrIid: 603, checks: [manualCheck("C1")], verifyLocked: false });
    gl().seedMr(GL_PATH, { iid: 603, sha: sha("3") });
    await call(env, "evidence_fetch", { project: "h5player", task: "R-303", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 603 });
    expect(g.data.result).toBe("fail");
    expect(kinds(g)).toContain("verify_design:R-303");
  });

  it("零个合入前检查项：非极小档不过，极小档过", async () => {
    await seedTask(env, { task: "R-304", mrIid: 604, checks: [manualCheck("C1", "post_merge")], tier: "medium" });
    gl().seedMr(GL_PATH, { iid: 604, sha: sha("4") });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 604 });
    expect(g.data.result).toBe("fail");
    expect(kinds(g)).toContain("no_checks:R-304");
    await env.db.query("update task set tier = 'tiny' where code = 'R-304'");
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 604 })).data.result).toBe("pass");
  });
});

describe("2 gate_check 的任务号", () => {
  it("P4 MR 已登记到别的任务 → 拒；未登记 → 要先 round_report；dropped / done 任务 → 拒", async () => {
    await seedTask(env, { task: "B-305", mrIid: 605, checks: [] });
    await seedTask(env, { task: "R-306", checks: [] });
    gl().seedMr(GL_PATH, { iid: 605, sha: sha("5") });
    expect(await raw(env, "gate_check", { project: "h5player", mr_iid: 605, task: "R-306" })).toMatchObject({ ok: false, code: "bad_input" });
    gl().seedMr(GL_PATH, { iid: 606, sha: sha("6") });
    const nr = await raw(env, "gate_check", { project: "h5player", mr_iid: 606, task: "R-306" });
    expect(nr).toMatchObject({ ok: false, code: "mr_not_reported" });
    expect((nr as { hint: string }).hint).toContain("round_report");
    expect((await env.db.query("select 1 from task_mr where mr_iid = 606")).rows).toHaveLength(0);
    await env.db.query("update task set stage = 'dropped' where code = 'B-305'");
    expect(await raw(env, "gate_check", { project: "h5player", mr_iid: 605 })).toMatchObject({ ok: false, code: "bad_stage" });
  });
});

describe("3 包类证据绑头提交", () => {
  it("verify_register 必须给 commit", async () => {
    await seedTask(env, { task: "B-307", mrIid: 607 });
    expect(await raw(env, "verify_register", { project: "h5player", task: "B-307", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, min_runs: 5 })).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("P1 登记的 commit 是旧头提交，门判时头提交换了 → C2 证据不完整", async () => {
    await seedTask(env, { task: "B-308", mrIid: 608, checks: [{ code: "C2", category: "iphone", criteria: { expect: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, required_level: "sealed" }] });
    gl().seedMr(GL_PATH, { iid: 608, sha: sha("7") });
    putRemoteRuns();
    const reg = await call(env, "verify_register", { project: "h5player", task: "B-308", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7"), min_runs: 5 });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-308", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: RUNS });
    gl().seedMr(GL_PATH, { iid: 608, sha: sha("8") });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 608 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toContainEqual(expect.objectContaining({ kind: "check", ref: "C2" }));
    // 调用方给的包指纹与登记里绑头提交的不一致 → 拒
    expect(await raw(env, "gate_check", { project: "h5player", mr_iid: 608, package_fingerprint: hex64("e") })).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("L3 报告没有 sdkCommit → 证据不完整", async () => {
    await seedTask(env, { task: "B-309", mrIid: 609, checks: [{ code: "C1", category: "local_smoke", criteria: { tests: ["config.auto-init.live-flv.mse"] } }] });
    const j = JSON.parse(readFileSync(L3_FILE, "utf8"));
    delete j.sdk.sdkCommit;
    env.deps.ports.localSmoke.put("/tmp/f1-l3-nocommit.json", JSON.stringify(j));
    const f = await call(env, "evidence_fetch", { project: "h5player", task: "B-309", source: "local_smoke", check: "C1", path: "/tmp/f1-l3-nocommit.json", package_fingerprint: L3_BUILD_HASH });
    expect(f.data.fetched[0].verdict.state).toBe("incomplete");
  });
});

describe("4 登记不能改写判据", () => {
  it("P2 登记少断言 / 降次数 → 拒", async () => {
    await seedTask(env, { task: "B-310", mrIid: 610, checks: [{ code: "C2", category: "iphone", criteria: { expect: { assertions: [...REMOTE_REG.assertions, { kind: "log", contains: "never-present-xyz" }], min_runs: 5 } }, required_level: "sealed" }] });
    const base = { project: "h5player", task: "B-310", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7") }; // F2-3：夹具包已登记为 sha("7") 构建
    expect(await raw(env, "verify_register", { ...base, assertions: REMOTE_REG.assertions.slice(0, 1) })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "verify_register", { ...base, min_runs: 1 })).toMatchObject({ ok: false, code: "bad_input" });
    // 只加不减可以
    expect(await raw(env, "verify_register", { ...base, assertions: [...REMOTE_REG.assertions, { kind: "log", contains: "never-present-xyz" }, { kind: "log", absent: "x" }], min_runs: 6 })).toMatchObject({ ok: true });
  });

  it("判据变了：旧证据不算数；门判对 CI 重取", async () => {
    const s = await seedTask(env, { task: "B-311", mrIid: 611, checks: [{ code: "C1", category: "unit", criteria: { text: "旧", tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] } }] });
    seedCi(env, { mrIid: 611, head: sha("a"), pipelineId: 7001, jobId: 8001, junit: junit("pass"), testFileSha: hex64("a") });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-311", source: "ci", mr_iid: 611 });
    expect((await call(env, "check_status", { project: "h5player", task: "B-311", mr_iid: 611 })).data.checks[0].state).toBe("pass");
    await env.db.query(`update "check" set criteria = $2 where id = $1`, [s.checks.C1, JSON.stringify({ text: "新", tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] })]);
    expect((await call(env, "check_status", { project: "h5player", task: "B-311", mr_iid: 611 })).data.checks[0].state).toBe("missing");
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 611 });
    expect(g.data.result).toBe("pass");
    const n = await env.db.query("select count(*)::int as n from evidence where check_id = $1", [s.checks.C1]);
    expect(n.rows[0].n).toBe(2);
  });
});

describe("5 规则缺项看 MR 实际改动；小档开工后改方案出卡", () => {
  it("影响范围没写、MR 实际改了规则路径 → 规则缺项；取不到改动 → 环境异常不放行", async () => {
    const s = await seedTask(env, { task: "B-312", mrIid: 612, checks: [manualCheck("C1")] });
    await env.db.query(`insert into rule(project_id, paths, must_have, reason, source_kind, created_by) values ($1, $2, $3, '回前台要真机', 'human', 'human:qingkong')`, [s.projectId, ["src/fhls/foreground*"], JSON.stringify([{ category: "iphone" }])]);
    gl().seedMr(GL_PATH, { iid: 612, sha: sha("b") });
    gl().seedMrChanges(GL_PATH, 612, ["src/fhls/foreground.ts"]);
    await call(env, "evidence_fetch", { project: "h5player", task: "B-312", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 612 });
    expect(kinds(g)).toContain("rule:iphone");
    gl().failMrChanges(GL_PATH, 612, "Cloudflare 403");
    const g2 = await call(env, "gate_check", { project: "h5player", mr_iid: 612 });
    expect(g2.data.result).toBe("fail");
    expect(g2.data.missing).toContainEqual(expect.objectContaining({ kind: "env", state: "env_error" }));
    await env.db.query("delete from rule where project_id = $1", [s.projectId]);
  });

  it("小档开工后再 plan_submit → 出方案有改动卡，不自动锁定", async () => {
    await rule(env, ["src/f1small/**"], [{ category: "manual" }], "small");
    const l = (await call(env, "lead_record", { kind: "requirement", text: "小改动", source_type: "conversation" })).data.code;
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "小改动", leads: [l], paths: ["src/f1small/a.ts"] });
    await call(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const task = d.data.task;
    await call(env, "plan_submit", { task, body: "v1", impact_paths: ["src/f1small/**"] });
    const v = await call(env, "verify_submit", { task, checks: [{ name: "看", category: "manual", criteria: { text: "看" } }] });
    await call(env, "card_decide", { card: v.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await stageOf(task)).toBe("implement");
    const p2 = await call(env, "plan_submit", { task, body: "v2 改范围", impact_paths: ["docs/**"] });
    expect(p2.data.card).toBeTruthy();
    const k = await call(env, "card_get", { card: p2.data.card });
    expect(k.data).toMatchObject({ type: "plan", reason: "plan_changed" });
    const locked = await env.db.query("select version from plan_version pv join task t on t.id = pv.task_id where t.code = $1 and pv.status = 'locked'", [task]);
    expect(locked.rows.map((r) => r.version)).toEqual([1]);
  });
});

describe("6 已合入以 task_mr.state='merged' 为准；门判过不推 merge", () => {
  it("P5 门判过、MR 没合（关了）→ 发版里算未合入；任务阶段不动", async () => {
    await seedTask(env, { task: "R-313", mrIid: 613, checks: [], stage: "review_verify" });
    gl().seedMr(GL_PATH, { iid: 613, sha: sha("c") });
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 613 })).data.result).toBe("pass");
    expect(await stageOf("R-313")).toBe("review_verify");
    gl().seedMr(GL_PATH, { iid: 613, sha: sha("c"), state: "closed" });
    await env.db.query("update task set stage = 'merge' where code = 'R-313'"); // 旧数据：门判过就进了 merge
    const r = await call(env, "release_create", { project: "h5player", version: "9.9.1", candidate_fingerprint: hex64("a"), tasks: ["R-313"] });
    expect(r.data.tasks[0]).toMatchObject({ code: "R-313", merged: false });
    expect(r.data.blockers.map((b: { kind: string }) => b.kind)).toContain("task_unmerged");
  });

  it("依赖任务阶段是 done 但没有已合入的 MR → 依赖未合入", async () => {
    const s = await seedTask(env, { task: "R-314", mrIid: 614, checks: [] });
    const dep = await seedTask(env, { task: "R-315", checks: [], stage: "done" });
    await env.db.query("insert into task_dependency(task_id, depends_on) values ($1,$2)", [s.taskId, dep.taskId]);
    gl().seedMr(GL_PATH, { iid: 614, sha: sha("d") });
    expect(kinds(await call(env, "gate_check", { project: "h5player", mr_iid: 614 }))).toContain("dependency:R-315");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, state) values ($1, 615, $2, 'merged')", [s.projectId, dep.taskId]);
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 614 })).data.result).toBe("pass");
  });
});

describe("7 改动卡驳回 = 驳回改动", () => {
  it("方案有改动卡 reject：保持原锁定版本、回原阶段；shelve 不允许", async () => {
    await rule(env, ["src/f1med/**"], [{ category: "manual" }], "medium");
    const l = (await call(env, "lead_record", { kind: "requirement", text: "中改动", source_type: "conversation" })).data.code;
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "中改动", leads: [l], paths: ["src/f1med/a.ts"] });
    await call(env, "card_decide", { card: d.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const task = d.data.task;
    await call(env, "plan_submit", { task, body: "v1", impact_paths: ["src/f1med/**"] });
    const v = await call(env, "verify_submit", { task, checks: [{ name: "看", category: "manual", criteria: { text: "看" } }] });
    await call(env, "card_decide", { card: v.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const p2 = await call(env, "plan_submit", { task, body: "v2", impact_paths: ["src/f1med/**"] });
    expect(await stageOf(task)).toBe("plan");
    expect(await raw(env, "card_decide", { card: p2.data.card, decision: "shelve", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    const r = await call(env, "card_decide", { card: p2.data.card, decision: "reject", reason: "不改方案", via: "cli" }, HUMAN);
    expect(r.data.stage).toBe("implement");
    expect(await stageOf(task)).toBe("implement");
    const pv = await env.db.query("select version, status from plan_version pv join task t on t.id = pv.task_id where t.code = $1 order by version", [task]);
    expect(pv.rows).toEqual([{ version: 1, status: "locked" }, { version: 2, status: "void" }]);
  });

  it("测试有改动卡 reject：冲突保留、指纹不改、任务回原阶段", async () => {
    const s = await seedTask(env, { task: "B-316", mrIid: 616, checks: [{ code: "C1", category: "unit", criteria: { tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] }, needs_red_first: true }] });
    seedCi(env, { mrIid: 616, head: sha("e"), pipelineId: 7101, jobId: 8101, junit: junit("assertion"), testFileSha: hex64("b") });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-316", source: "ci" });
    const locked = (await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1])).rows[0].test_fingerprint;
    seedCi(env, { mrIid: 616, head: sha("f"), pipelineId: 7102, jobId: 8102, junit: junit("pass"), testFileSha: hex64("c") });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-316", source: "ci" });
    expect(await stageOf("B-316")).toBe("verify_design");
    const card = (await env.db.query("select code from card where task_id = $1 and reason = 'test_changed' and status = 'pending'", [s.taskId])).rows[0].code;
    await call(env, "card_decide", { card, decision: "reject", reason: "测试不许改", via: "cli" }, HUMAN);
    expect(await stageOf("B-316")).toBe("implement");
    expect((await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1])).rows[0].test_fingerprint).toBe(locked);
    expect((await call(env, "check_status", { project: "h5player", task: "B-316", mr_iid: 616 })).data.checks[0].state).toBe("conflict");
  });
});

describe("8 阶段推进", () => {
  it("对账同步到 MR 已合入 → merge；合入后项通过 → accept → done", async () => {
    await seedTask(env, { task: "R-317", mrIid: 617, checks: [manualCheck("C1"), manualCheck("C2", "post_merge")], stage: "review_verify" });
    gl().seedMr(GL_PATH, { iid: 617, sha: sha("1a") });
    await call(env, "evidence_fetch", { project: "h5player", task: "R-317", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 617 })).data.result).toBe("pass");
    gl().seedMr(GL_PATH, { iid: 617, sha: sha("1a"), state: "merged", merged_at: "2026-11-16T09:30:00.000Z" });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    expect(await stageOf("R-317")).toBe("merge");
    await call(env, "evidence_fetch", { project: "h5player", task: "R-317", source: "manual", check: "C2", outcome: "pass" }, HUMAN);
    expect(await stageOf("R-317")).toBe("done");
    const ev = await env.db.query(`select payload->>'to' as to from event e join task t on t.id::text = e.subject_id where t.code = 'R-317' and e.action = 'task.stage' order by e.id`);
    expect(ev.rows.map((r) => r.to)).toEqual(["merge", "accept", "done"]);
  });

  it("merge 阶段但 MR 没合 → 可领返工轮", async () => {
    await seedTask(env, { task: "R-318", mrIid: 618, checks: [], stage: "merge" });
    await env.db.query("update round set ended_at = now(), end_kind = 'report' where task_id = (select id from task where code = 'R-318')");
    const c = await call(env, "task_claim", { project: "h5player", task: "R-318", sessionId: "sess-r318" }, agent("sess-r318"));
    expect(c.data.handoff.round.kind).toBe("rework");
    expect(await stageOf("R-318")).toBe("implement");
  });
});

describe("9 版本级检查真机走登记", () => {
  it("verify_register(release, check V1) → release_check_fetch 只认登记", async () => {
    await call(env, "scenario_upsert", { project: "h5player", code: "B-17", name: "切后台 20 秒回前台", remote_scenario: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, HUMAN);
    await call(env, "release_create", { project: "h5player", version: "9.9.2", candidate_fingerprint: REMOTE_REG.fingerprint, tasks: [] });
    const RUNS = putRemoteRunsAs(env, "run-v1"); // F2-3：runId 不跨登记复用
    expect(await raw(env, "release_check_fetch", { project: "h5player", version: "9.9.2", check: "V1", source: "remote", run_ids: RUNS, debug_id: "dbg-b17" })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: hex64("3"), commit: sha("7") })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7"), min_runs: 1 })).toMatchObject({ ok: false, code: "bad_input" });
    const reg = await call(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7") });
    const f = await call(env, "release_check_fetch", { project: "h5player", version: "9.9.2", check: "V1", source: "remote", registration: reg.data.registration, run_ids: RUNS, debug_id: "dbg-b17" });
    expect(f.data).toMatchObject({ outcome: "pass", verdict: { state: "pass" } });
  });
});

describe("10 回归场景：智能体出审批卡，人直接生效留历史", () => {
  it("scenario_upsert / scenario_retire", async () => {
    const a = await call(env, "scenario_upsert", { project: "h5player", code: "B-90", name: "智能体想加的场景" }, A);
    expect(a.data).toMatchObject({ applied: false, card: expect.stringMatching(/^K-\d+$/) });
    expect((await env.db.query("select 1 from regression_scenario where code = 'B-90'")).rows).toHaveLength(0);
    await call(env, "card_decide", { card: a.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect((await env.db.query("select status from regression_scenario where code = 'B-90'")).rows[0].status).toBe("active");
    const h = await call(env, "scenario_upsert", { project: "h5player", code: "B-90", name: "人改名" }, HUMAN);
    expect(h.data).toMatchObject({ applied: true });
    const r = await call(env, "scenario_retire", { project: "h5player", code: "B-90", reason: "不用了" }, A);
    expect(r.data).toMatchObject({ applied: false });
    expect((await env.db.query("select status from regression_scenario where code = 'B-90'")).rows[0].status).toBe("active");
    const hist = (await env.db.query("select history from regression_scenario where code = 'B-90'")).rows[0].history;
    expect(hist.map((x: { op: string }) => x.op)).toEqual(["create", "update"]);
  });
});
