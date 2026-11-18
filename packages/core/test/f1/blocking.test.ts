import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { agent, call, HUMAN, raw, seedProject } from "../w1/helpers.ts";
import { GL_PATH, L3_BUILD_HASH, L3_FILE, REMOTE_DIR, REMOTE_REG, TEST_FILE, hex64, junit, putRemoteRunsAs, seedCi, seedTask, sha } from "../w2/seed.ts";

/**
 * GIX3 独立审核阻塞项 1–10 的回归测试（F1）。审核探测 P1–P5 改写在对应条目里。
 * K1：第 1 条改成「门不看阶段 / 卡 / 档位」，第 7 条改成「测试改动只提示不阻断」，阶段推进改成事实（merged / done）。
 * 夹具：W2 的 seedTask（SQL 直插任务 / 检查项）+ 工具流。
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
const statusOf = async (code: string) => (await env.db.query("select status from task where code = $1", [code])).rows[0].status as string;
const manualCheck = (code: string, run_when = "pre_merge") => ({ code, category: "manual", criteria: { text: `看一眼 ${code}` }, run_when });

describe("1 合入门只问证据：不看阶段、卡、档位、验证设计", () => {
  it("零个合入前检查项、没有任何方案 / 验证设计 → 只要没缺项就过", async () => {
    await seedTask(env, { task: "R-304", mrIid: 604, checks: [manualCheck("C1", "post_merge")] });
    gl().seedMr(GL_PATH, { iid: 604, sha: sha("4") });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 604 });
    expect(g.data.result).toBe("pass");
  });

  it("有没答的发问卡（停着等）也不挡门：门只看证据", async () => {
    const s = await seedTask(env, { task: "R-302", mrIid: 602, checks: [manualCheck("C1")] });
    await env.db.query(`insert into card(project_id, task_id, no, code, type, subject_type, title, payload, created_by) values ($1,$2,9302,'K-9302','ask','ask','要不要加日志？','{"mode":"blocking"}','agent:x')`, [s.projectId, s.taskId]);
    gl().seedMr(GL_PATH, { iid: 602, sha: sha("2") });
    expect(kinds(await call(env, "gate_check", { project: "h5player", mr_iid: 602 }))).toEqual(["check:C1"]);
    await call(env, "evidence_fetch", { project: "h5player", task: "R-302", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 602 })).data.result).toBe("pass");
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
    await env.db.query("update task set status = 'dropped' where code = 'B-305'");
    expect(await raw(env, "gate_check", { project: "h5player", mr_iid: 605 })).toMatchObject({ ok: false, code: "task_closed" });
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

describe("5 规则下限看 MR 实际改动", () => {
  it("影响范围没写、MR 实际改了规则路径 → GIX 自动补「规则要求」检查项、缺证据不过；取不到改动 → 环境异常不放行", async () => {
    const s = await seedTask(env, { task: "B-312", mrIid: 612, checks: [manualCheck("C1")] });
    await env.db.query(`insert into rule(project_id, paths, must_have, reason, source_kind, created_by) values ($1, $2, $3, '回前台要真机', 'human', 'human:qingkong')`, [s.projectId, ["src/fhls/foreground*"], JSON.stringify([{ category: "iphone" }])]);
    gl().seedMr(GL_PATH, { iid: 612, sha: sha("b") });
    gl().seedMrChanges(GL_PATH, 612, ["src/fhls/foreground.ts"]);
    await call(env, "evidence_fetch", { project: "h5player", task: "B-312", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 612 });
    expect(g.data.rule_added).toEqual(["C2"]);
    expect(g.data.missing).toContainEqual(expect.objectContaining({ kind: "check", ref: "C2", state: "missing" }));
    const c2 = (await env.db.query(`select source, category, from_rule_id from "check" where task_id = $1 and code = 'C2'`, [s.taskId])).rows[0];
    expect(c2).toMatchObject({ source: "rule", category: "iphone" });
    expect(c2.from_rule_id).toBeTruthy();
    gl().failMrChanges(GL_PATH, 612, "Cloudflare 403");
    const g2 = await call(env, "gate_check", { project: "h5player", mr_iid: 612 });
    expect(g2.data.result).toBe("fail");
    expect(g2.data.missing).toContainEqual(expect.objectContaining({ kind: "env", state: "env_error" }));
    await env.db.query("delete from \"check\" where task_id = $1 and code = 'C2'", [s.taskId]);
    await env.db.query("delete from rule where project_id = $1", [s.projectId]);
  });
});

describe("6 已合入以 task_mr.state='merged' 为准；门判过不改任务事实", () => {
  it("P5 门判过、MR 没合（关了）→ 发版里算未合入；任务事实不动", async () => {
    await seedTask(env, { task: "R-313", mrIid: 613, checks: [] });
    gl().seedMr(GL_PATH, { iid: 613, sha: sha("c") });
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 613 })).data.result).toBe("pass");
    expect(await statusOf("R-313")).toBe("open");
    gl().seedMr(GL_PATH, { iid: 613, sha: sha("c"), state: "closed" });
    const r = await call(env, "release_create", { project: "h5player", version: "9.9.1", candidate_fingerprint: hex64("a"), tasks: ["R-313"] });
    expect(r.data.tasks[0]).toMatchObject({ code: "R-313", merged: false });
    expect(r.data.blockers.map((b: { kind: string }) => b.kind)).toContain("task_unmerged");
  });

  it("依赖任务事实是 done 但没有已合入的 MR → 依赖未合入", async () => {
    const s = await seedTask(env, { task: "R-314", mrIid: 614, checks: [] });
    const dep = await seedTask(env, { task: "R-315", checks: [], status: "done" });
    await env.db.query("insert into task_dependency(task_id, depends_on) values ($1,$2)", [s.taskId, dep.taskId]);
    gl().seedMr(GL_PATH, { iid: 614, sha: sha("d") });
    expect(kinds(await call(env, "gate_check", { project: "h5player", mr_iid: 614 }))).toContain("dependency:R-315");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, state) values ($1, 615, $2, 'merged')", [s.projectId, dep.taskId]);
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 614 })).data.result).toBe("pass");
  });
});

describe("7 测试在首次失败后被改：只提示，不出卡、不阻断（X11）", () => {
  it("指纹变了 → 记 evidence.test_changed、不出卡、不判冲突；审阅页「要你留意」里有这条", async () => {
    const s = await seedTask(env, { task: "B-316", mrIid: 616, checks: [{ code: "C1", category: "unit", criteria: { tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] }, needs_red_first: true }] });
    seedCi(env, { mrIid: 616, head: sha("e"), pipelineId: 7101, jobId: 8101, junit: junit("assertion"), testFileSha: hex64("b") });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-316", source: "ci" });
    const locked = (await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1])).rows[0].test_fingerprint;
    seedCi(env, { mrIid: 616, head: sha("f"), pipelineId: 7102, jobId: 8102, junit: junit("pass"), testFileSha: hex64("c") });
    await call(env, "evidence_fetch", { project: "h5player", task: "B-316", source: "ci" });
    expect((await env.db.query("select count(*)::int as n from card where task_id = $1", [s.taskId])).rows[0].n).toBe(0);
    expect((await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1])).rows[0].test_fingerprint).toBe(locked);
    expect((await call(env, "check_status", { project: "h5player", task: "B-316", mr_iid: 616 })).data.checks[0].state).toBe("pass");
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 616 })).data.result).toBe("pass");
    const v = await call(env, "task_get", { project: "h5player", task: "B-316", detail: "full" });
    expect(v.data.attention).toContainEqual(expect.objectContaining({ kind: "test_changed", check: "C1", files: [TEST_FILE], commit: sha("f") }));
    expect(v.data.checks.agent[0].test_changed).toMatchObject({ commit: sha("f") });
  });
});

describe("8 合入后的事实", () => {
  it("对账同步到 MR 已合入 → merged；合入后项通过 → done", async () => {
    await seedTask(env, { task: "R-317", mrIid: 617, checks: [manualCheck("C1"), manualCheck("C2", "post_merge")] });
    gl().seedMr(GL_PATH, { iid: 617, sha: sha("1a") });
    await call(env, "evidence_fetch", { project: "h5player", task: "R-317", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 617 })).data.result).toBe("pass");
    gl().seedMr(GL_PATH, { iid: 617, sha: sha("1a"), state: "merged", merged_at: "2026-11-16T09:30:00.000Z" });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    expect(await statusOf("R-317")).toBe("merged");
    await call(env, "evidence_fetch", { project: "h5player", task: "R-317", source: "manual", check: "C2", outcome: "pass" }, HUMAN);
    expect(await statusOf("R-317")).toBe("done");
    const ev = await env.db.query(`select payload->>'to' as to from event e join task t on t.id::text = e.subject_id where t.code = 'R-317' and e.action = 'task.status' order by e.id`);
    expect(ev.rows.map((r) => r.to)).toEqual(["merged", "done"]);
  });
});

describe("9 版本级检查真机走登记", () => {
  it("verify_register(release, check V1) → release_check_fetch 只认登记", async () => {
    await call(env, "scenario_upsert", { project: "h5player", code: "B-17", name: "切后台 20 秒回前台", remote_scenario: { assertions: REMOTE_REG.assertions, min_runs: 5 } }, HUMAN);
    await call(env, "release_create", { project: "h5player", version: "9.9.2", candidate_fingerprint: REMOTE_REG.fingerprint, tasks: [] });
    const RUNS = putRemoteRunsAs(env, "run-v1"); // F2-3：runId 不跨登记复用
    expect(await raw(env, "release_check_fetch", { project: "h5player", version: "9.9.2", check: "V1", source: "remote", run_ids: RUNS, debug_id: "dbg-b17" })).toMatchObject({ ok: false, code: "bad_input" });
    // r2 G11：发版冻结，智能体版本级登记一律 frozen（class unsupported）；人（CLI / HTTP）不受限
    const frozen = await raw(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7") });
    expect(frozen).toMatchObject({ ok: false, code: "frozen", class: "unsupported" });
    expect(JSON.stringify(frozen)).not.toContain("release_check_fetch");
    expect(await raw(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: hex64("3"), commit: sha("7") }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7"), min_runs: 1 }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    const reg = await call(env, "verify_register", { project: "h5player", release: "9.9.2", check: "V1", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("7") }, HUMAN);
    expect(reg.next.text).not.toContain("release_check_fetch");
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
