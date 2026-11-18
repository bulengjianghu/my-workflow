import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { evidenceFetch, verifyRegister } from "../../src/modules/evidence/index.ts";
import { checkStatus } from "../../src/modules/verdict/index.ts";
import { gateBypassScan, gateCheckTool, gateEnforce } from "../../src/modules/gate/index.ts";
import { reviewBatchFinalize, reviewBatchGet, reviewFindingAdd, reviewFindingConclude } from "../../src/modules/review/index.ts";
import { resetW2Hooks } from "../../src/modules/evidence/hooks.ts";
import { fetchAfterReport, parseEvidenceRef } from "../../src/modules/evidence/service.ts";
import type { Actor } from "../../src/domain/actor.ts";
import { GL_PATH, L3_BUILD_HASH, L3_FILE, REMOTE_DIR, REMOTE_REG, TEST_FILE, hex64, seedCi, seedTask, sha, junit, putRemoteRunsAs } from "./seed.ts";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w2_flow");
});
afterAll(async () => env.cleanup());
afterEach(() => resetW2Hooks());

const human: Actor = { kind: "human", id: "qingkong" };
const sys: Actor = { kind: "system", id: "cron" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (def: any, input: unknown, actor?: Actor): Promise<any> => {
  const r = await invokeTool(def, env.ctx(actor), input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
const callRaw = (def: Parameters<typeof invokeTool>[0], input: unknown, actor?: Actor) => invokeTool(def, env.ctx(actor), input);
const putRemoteRuns = (fp?: string) => {
  const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
  for (let i = 1; i <= 5; i++) {
    const run = readFileSync(path.join(REMOTE_DIR, "runs", `run-b17-${i}.json`), "utf8");
    env.deps.ports.remote.put(`run-b17-${i}`, run, { report, packageFingerprint: fp ?? null });
  }
};

/** 审核者经 MCP 调用：MCP 兜底身份 agent:anonymous，入参带 sessionId → 记账身份 agent:<sessionId>（10003） */
const mcpAgent: Actor = { kind: "agent", id: "anonymous" };
const asReviewer = (sessionId: string, input: Record<string, unknown>) => ({ ...input, sessionId });

describe("G5 测试指纹", () => {
  it("编译错不算改前红；之后红在断言上才锁定", async () => {
    const s = await seedTask(env, { task: "B-101", mrIid: 401 });
    seedCi(env, { mrIid: 401, head: sha("1"), pipelineId: 1001, jobId: 2001, junit: junit("compile"), testFileSha: hex64("a") });
    const r1 = await call(evidenceFetch, { project: "h5player", task: "B-101", source: "ci", mr_iid: 401 });
    expect(r1.data.fetched[0]).toMatchObject({ check: "C1", outcome: "incomplete" });
    expect(r1.data.locked).toEqual([]);
    let c = await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1]);
    expect(c.rows[0].test_fingerprint).toBeNull();

    seedCi(env, { mrIid: 401, head: sha("2"), pipelineId: 1002, jobId: 2002, junit: junit("runtime"), testFileSha: hex64("a") });
    const r2 = await call(evidenceFetch, { project: "h5player", task: "B-101", source: "ci", mr_iid: 401 });
    expect(r2.data.fetched[0]).toMatchObject({ outcome: "fail" });
    expect(r2.data.locked).toEqual([]);

    seedCi(env, { mrIid: 401, head: sha("3"), pipelineId: 1003, jobId: 2003, junit: junit("assertion"), testFileSha: hex64("a") });
    const r3 = await call(evidenceFetch, { project: "h5player", task: "B-101", source: "ci", mr_iid: 401 });
    expect(r3.data.locked).toHaveLength(1);
    c = await env.db.query(`select test_fingerprint, fingerprint_locked_at from "check" where id = $1`, [s.checks.C1]);
    expect(c.rows[0].test_fingerprint).toBe(r3.data.locked[0].fingerprint);
    const ev = await env.db.query(`select payload from event where action = 'evidence.test_locked' and subject_id = $1`, [s.checks.C1]);
    expect(ev.rows).toHaveLength(1);
  });

  it("锁定后测试文件改了 → 只记 evidence.test_changed（同一新指纹只一次），不判冲突、不挡门（K1，X11）", async () => {
    const s = await seedTask(env, { task: "B-102", mrIid: 402, checks: [{ code: "C1", category: "unit", criteria: { tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] }, needs_red_first: true }] });
    seedCi(env, { mrIid: 402, head: sha("4"), pipelineId: 1004, jobId: 2004, junit: junit("assertion"), testFileSha: hex64("b") });
    await call(evidenceFetch, { project: "h5player", task: "B-102", source: "ci" });
    // 修复 + 改了测试：CI 绿了，测试文件哈希变了
    seedCi(env, { mrIid: 402, head: sha("5"), pipelineId: 1005, jobId: 2005, junit: junit("pass"), testFileSha: hex64("c") });
    const f = await call(evidenceFetch, { project: "h5player", task: "B-102", source: "ci" });
    expect(f.data.test_changed).toHaveLength(1);
    expect(f.data.fetched[0].verdict.state).toBe("pass");
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 402 });
    expect(g.data.result).toBe("pass");
    const ev = await env.db.query(`select payload from event where action = 'evidence.test_changed' and subject_id = $1`, [s.checks.C1]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].payload).toMatchObject({ check: "C1", commit: sha("5") });
  });

  it("要求改前红但没有红过 → 证据不完整", async () => {
    await seedTask(env, { task: "B-103", mrIid: 403, checks: [{ code: "C1", category: "unit", criteria: { tests: [`${TEST_FILE} › 切后台 20 秒回来画面继续走`] }, needs_red_first: true }] });
    seedCi(env, { mrIid: 403, head: sha("6"), pipelineId: 1006, jobId: 2006, junit: junit("pass"), testFileSha: hex64("d") });
    const f = await call(evidenceFetch, { project: "h5player", task: "B-103", source: "ci" });
    expect(f.data.fetched[0]).toMatchObject({ outcome: "pass", verdict: { state: "incomplete" } });
    expect(f.data.fetched[0].verdict.reason).toContain("缺改前红");
  });

  it("job 环境失败 → 环境异常；还在跑 → 证据不完整", async () => {
    await seedTask(env, { task: "B-104", mrIid: 404 });
    seedCi(env, { mrIid: 404, head: sha("7"), pipelineId: 1007, jobId: 2007, junit: null, testFileSha: hex64("e"), failureReason: "runner_system_failure" });
    expect((await call(evidenceFetch, { project: "h5player", task: "B-104", source: "ci" })).data.fetched[0].outcome).toBe("env_error");
    seedCi(env, { mrIid: 404, head: sha("8"), pipelineId: 1008, jobId: 2008, junit: null, testFileSha: hex64("e"), status: "running", failureReason: null });
    expect((await call(evidenceFetch, { project: "h5player", task: "B-104", source: "ci" })).data.fetched[0].outcome).toBe("incomplete");
  });
});

describe("Remote / 本机冒烟取证", () => {
  it("包指纹不符 → 证据不完整", async () => {
    await seedTask(env, { task: "B-105", mrIid: 405 });
    putRemoteRuns();
    const reg = await call(verifyRegister, { project: "h5player", task: "B-105", check: "C2", package_fingerprint: hex64("9"), commit: sha("1"), min_runs: 5 });
    const f = await call(evidenceFetch, { project: "h5player", task: "B-105", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`) });
    expect(f.data.fetched[0]).toMatchObject({ level: "sealed", outcome: "incomplete", verdict: { state: "incomplete" } });
    expect(f.data.fetched[0].reason).toContain("包指纹核不上");
  });

  it("登记后断言被改写 → 冲突；原始记录归档带 sha256", async () => {
    await seedTask(env, { task: "B-106", mrIid: 406 });
    const [run1] = putRemoteRunsAs(env, "run-b106"); // F2-3：runId 不跨登记复用
    const extra = [...REMOTE_REG.assertions, { kind: "log", absent: "decoder reset" }];
    const reg = await call(verifyRegister, { project: "h5player", task: "B-106", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("1"), assertions: extra, min_runs: 5 });
    const f = await call(evidenceFetch, { project: "h5player", task: "B-106", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: [run1] });
    expect(f.data.fetched[0]).toMatchObject({ verdict: { state: "conflict" } });
    const ev = await env.db.query(`select raw_ref, raw_sha256 from evidence where id = $1`, [f.data.fetched[0].evidence_id]);
    expect(ev.rows[0].raw_sha256).toMatch(/^[0-9a-f]{64}$/);
    const bundle = JSON.parse(readFileSync(path.join(env.deps.config.dataDir, ev.rows[0].raw_ref), "utf8"));
    expect(bundle.runs[0]).toMatchObject({ runId: run1 });
  });

  it("L3 冒烟：按判据用例通过、包指纹相符 → 通过；同一包同判据另一检查项复用（G6）", async () => {
    const crit = { tests: ["config.auto-init.live-flv.mse", "config.auto-init.vod-mp4.mse"] };
    const s = await seedTask(env, { task: "B-107", mrIid: 407, checks: [{ code: "C1", category: "local_smoke", criteria: crit }] });
    env.deps.ports.localSmoke.put(L3_FILE, readFileSync(L3_FILE, "utf8"));
    const f = await call(evidenceFetch, { project: "h5player", task: "B-107", source: "local_smoke", check: "C1", path: L3_FILE, package_fingerprint: L3_BUILD_HASH });
    expect(f.data.fetched[0]).toMatchObject({ level: "sealed", outcome: "pass", verdict: { state: "pass", subject_ref: L3_BUILD_HASH } });
    // 另一任务的同类同判据检查项，没取证也复用到通过
    await seedTask(env, { task: "B-108", mrIid: 408, checks: [{ code: "C1", category: "local_smoke", criteria: crit }] });
    const sdkCommit = "a14e01dfa93713f039603f2e33ad74fa93ea1e42";
    const st = await call(checkStatus, { project: "h5player", task: "B-108", package_fingerprint: L3_BUILD_HASH, head_sha: sdkCommit });
    expect(st.data.checks[0]).toMatchObject({ state: "pass", reused: true, evidence_ids: [f.data.fetched[0].evidence_id] });
    // 包是从别的提交构建的 → 不算这一版
    const other = await call(checkStatus, { project: "h5player", task: "B-108", package_fingerprint: L3_BUILD_HASH, head_sha: sha("0") });
    expect(other.data.checks[0].state).toBe("incomplete");
    expect(other.data.checks[0].reason).toContain("不是 MR 头提交");
    expect(s.checks.C1).toBeTruthy();
  });

  it("非 L3 冒烟报告只算自述 → 缺证据", async () => {
    await seedTask(env, { task: "B-109", mrIid: 409, checks: [{ code: "C1", category: "local_smoke", criteria: { tests: ["x"] } }] });
    env.deps.ports.localSmoke.put("/tmp/guard-log.json", { layer: "L2", passed: 30, failed: 0 });
    const f = await call(evidenceFetch, { project: "h5player", task: "B-109", source: "local_smoke", check: "C1", path: "/tmp/guard-log.json" });
    expect(f.data.fetched[0]).toMatchObject({ level: "self_report" });
    const st = await call(checkStatus, { project: "h5player", task: "B-109", package_fingerprint: hex64("1") });
    expect(st.data.checks[0].state).toBe("missing");
  });

  it("人工勾选：智能体不带人的原话被拒；人勾选算独立证据", async () => {
    await seedTask(env, { task: "B-110", mrIid: 410, checks: [{ code: "C1", category: "manual", criteria: { text: "看一眼进度条" } }] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 410, sha: sha("b") });
    const bad = await callRaw(evidenceFetch, { project: "h5player", task: "B-110", source: "manual", check: "C1", outcome: "pass" });
    expect(bad).toMatchObject({ ok: false, code: "forbidden" });
    const ok = await call(evidenceFetch, { project: "h5player", task: "B-110", source: "manual", check: "C1", outcome: "pass", note: "看过了" }, human);
    expect(ok.data.fetched[0]).toMatchObject({ level: "independent", verdict: { state: "pass", subject_ref: sha("b") } });
  });
});

describe("合入门其他拦截项", () => {
  it("未结论审核意见挡门；范围外结论自动录线索", async () => {
    await seedTask(env, { task: "B-111", mrIid: 411, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 411, sha: sha("c") });
    const f = await call(reviewFindingAdd, asReviewer("reviewer-b111", { project: "h5player", task: "B-111", text: "foreground.ts 里 20 秒是写死的", by_kind: "model", by: "gpt-5", reviewer_executor: "codex", prompt: "审核变更", raw_output: "发现一条意见" }), mcpAgent);
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 411 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing[0]).toMatchObject({ kind: "review_finding" });
    const bad = await callRaw(reviewFindingConclude, { project: "h5player", finding: f.data.finding, conclusion: "fixed" });
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
    const c = await call(reviewFindingConclude, { project: "h5player", finding: f.data.finding.slice(0, 8), conclusion: "out_of_scope", detail: "另起需求" });
    expect(c.data.lead_code).toMatch(/^L-\d+$/);
    const lead = await env.db.query(`select source_type, text from lead where code = $1`, [c.data.lead_code]);
    expect(lead.rows[0]).toMatchObject({ source_type: "mr_review" });
    const g2 = await call(gateCheckTool, { project: "h5player", mr_iid: 411 });
    expect(g2.data).toMatchObject({ result: "pass", version: sha("c").slice(0, 8) });
  });

  it("审核者会话取调用方身份（sessionId → agent:<id>），保留提示词与原始输出；和执行段同会话会标注", async () => {
    const s = await seedTask(env, { task: "B-114", checks: [] });
    await env.db.query("update round set actor = 'agent:writer', session_id = 'writer' where task_id = $1 and n = 1", [s.taskId]);
    const first = await call(reviewFindingAdd, asReviewer("writer", {
      project: "h5player", task: "B-114", text: "字段缺少边界说明", by_kind: "model", by: "codex",
      reviewer_executor: "codex", prompt: "审核这次变更",
    }), mcpAgent);
    await call(reviewFindingAdd, asReviewer("writer", { project: "h5player", task: "B-114", text: "还要补测试", by_kind: "model", by: "codex", batch: first.data.batch }), mcpAgent);
    await call(reviewBatchFinalize, asReviewer("writer", { project: "h5player", task: "B-114", batch: first.data.batch, raw_output: "发现一条意见" }), mcpAgent);
    const batch = await env.db.query("select reviewer_session_id, reviewer_executor, prompt, raw_output, same_as_executor, identity_verified, finalized_by, created_by from review_batch where id = $1", [first.data.batch]);
    expect(batch.rows[0]).toMatchObject({
      reviewer_session_id: "writer", reviewer_executor: "codex", prompt: "审核这次变更", raw_output: "发现一条意见",
      same_as_executor: true, identity_verified: false, finalized_by: "agent:writer", created_by: "agent:writer",
    });
    await expect(callRaw(reviewFindingAdd, asReviewer("writer", { project: "h5player", task: "B-114", text: "重复写上下文", by_kind: "model", batch: first.data.batch, prompt: "不该重复" }), mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input" });
  });

  it("模型审核：没带 sessionId（匿名）或缺执行端 / 提示词 → 拒；不同会话 same_as_executor = false；入参自报的 reviewer_session_id 不再生效", async () => {
    const s = await seedTask(env, { task: "B-118", checks: [] });
    await env.db.query("update round set session_id = 'old-writer' where task_id = $1 and n = 1", [s.taskId]);
    const base = { project: "h5player", task: "B-118", by_kind: "model", reviewer_executor: "codex", prompt: "审核" };
    await expect(callRaw(reviewFindingAdd, { ...base, text: "匿名" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("会话号") });
    await expect(callRaw(reviewFindingAdd, asReviewer("r-118", { project: "h5player", task: "B-118", text: "缺提示词", by_kind: "model", reviewer_executor: "codex" }), mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input" });
    // 旧入参 reviewer_session_id 被忽略：身份仍取调用方
    const f = await call(reviewFindingAdd, asReviewer("r-118", { ...base, text: "不同会话", reviewer_session_id: "old-writer" }), mcpAgent);
    expect((await env.db.query("select reviewer_session_id, same_as_executor from review_batch where id = $1", [f.data.batch])).rows[0]).toEqual({ reviewer_session_id: "r-118", same_as_executor: false });
    const same = await call(reviewFindingAdd, asReviewer("old-writer", { ...base, text: "历史执行会话" }), mcpAgent);
    expect((await env.db.query("select same_as_executor from review_batch where id = $1", [same.data.batch])).rows[0]).toMatchObject({ same_as_executor: true });
  });

  it("同一次 round_report 的多条新意见属于一个审核轮次", async () => {
    const s = await seedTask(env, { task: "B-117", checks: [] });
    const round = (await env.db.query("select id from round where task_id = $1", [s.taskId])).rows[0]!.id;
    const { recordReportFindings } = await import("../../src/modules/review/service.ts");
    const w = { tx: env.db, actor: human, emit: () => undefined } as never;
    await recordReportFindings(w, { id: s.taskId, project_id: s.projectId, code: "B-117" }, round, [
      { text: "第一条", by_kind: "human", by: "qingkong", conclusion: "open" },
      { text: "第二条", by_kind: "human", by: "qingkong", conclusion: "open" },
    ], new Date());
    const rows = await env.db.query("select distinct batch from review_finding where task_id = $1", [s.taskId]);
    expect(rows.rows).toHaveLength(1);
  });

  it("round_report：新的模型意见拒收；已有模型意见可在汇报里补结论", async () => {
    const s = await seedTask(env, { task: "B-120", checks: [] });
    const round = (await env.db.query("select id from round where task_id = $1", [s.taskId])).rows[0]!.id;
    const f = await call(reviewFindingAdd, asReviewer("r-120", { project: "h5player", task: "B-120", text: "已有模型意见", by_kind: "model", by: "codex", reviewer_executor: "codex", prompt: "审核", raw_output: "原文" }), mcpAgent);
    const { recordReportFindings } = await import("../../src/modules/review/service.ts");
    const w = { tx: env.db, actor: human, emit: () => undefined } as never;
    await expect(recordReportFindings(w, { id: s.taskId, project_id: s.projectId, code: "B-120" }, round, [{ text: "新模型意见", by_kind: "model", by: "codex", conclusion: "open" }], new Date())).rejects.toMatchObject({ code: "bad_input" });
    const out = await recordReportFindings(w, { id: s.taskId, project_id: s.projectId, code: "B-120" }, round, [{ text: "已有模型意见", by_kind: "model", by: "codex", conclusion: "wont_fix", detail: "测试" }], new Date());
    expect(out[0]).toMatchObject({ id: f.data.finding, conclusion: "wont_fix", existed: true });
  });

  it("模型审核批次没收尾不挡门（精简改造 B2：原始输出有就存、没有不拦）；补原始输出记收尾人、不能覆盖；任务视图带审核者信息", async () => {
    await seedTask(env, { task: "B-119", mrIid: 419, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 419, sha: sha("z") });
    const f = await call(reviewFindingAdd, asReviewer("reviewer-b119", { project: "h5player", task: "B-119", text: "待收尾", by_kind: "model", by: "codex", reviewer_executor: "codex", prompt: "审核" }), mcpAgent);
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 419 });
    expect(g.data.missing.map((m: { kind: string; who: string }) => [m.kind, m.who])).toEqual([["review_finding", "agent"]]);
    // 补原始输出（经 CLI / HTTP；另一个会话）
    await call(reviewBatchFinalize, asReviewer("executor-b119", { project: "h5player", task: "B-119", batch: f.data.batch, raw_output: "完整原始输出" }), mcpAgent);
    await expect(callRaw(reviewBatchFinalize, { project: "h5player", task: "B-119", batch: f.data.batch, raw_output: "再补一次" })).resolves.toMatchObject({ ok: false, code: "conflict" });
    const b = await call(reviewBatchGet, { project: "h5player", task: "B-119", batch: f.data.batch });
    expect(b.data).toMatchObject({ prompt: "审核", raw_output: "完整原始输出", identity_verified: false, finalized_by: "agent:executor-b119", reviewer_session_id: "reviewer-b119" });
    const { taskGet } = await import("../../src/modules/task/index.ts");
    const tg = await call(taskGet, { project: "h5player", task: "B-119", detail: "full" });
    expect(tg.data.process.review_rounds.at(-1).reviewer).toMatchObject({ session_id: "reviewer-b119", executor: "codex", has_prompt: true, raw_output_length: "完整原始输出".length, same_as_executor: false, identity: "已登记（审核者自报会话号）", finalized_by: "agent:executor-b119" });
    await call(reviewFindingConclude, { project: "h5player", finding: f.data.finding, conclusion: "wont_fix", detail: "测试结论" });
    expect((await call(gateCheckTool, { project: "h5player", mr_iid: 419 })).data.result).toBe("pass");
  });

  it("规则要求自动补成检查项、依赖未合入挡门", async () => {
    const s = await seedTask(env, { task: "B-112", mrIid: 412, impactPaths: ["src/fhls/foreground.ts"], checks: [] });
    await env.db.query(`insert into rule(project_id, paths, must_have, reason, source_kind, created_by) values ($1, $3, $2, '回前台改动要真机', 'human', 'human:qingkong')`, [
      s.projectId,
      JSON.stringify([{ category: "iphone" }]),
      ["src/fhls/{background,foreground}*"],
    ]);
    const dep = await seedTask(env, { task: "R-5", checks: [] });
    await env.db.query(`insert into task_dependency(task_id, depends_on) values ($1, $2)`, [s.taskId, dep.taskId]);
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 412, sha: sha("d") });
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 412 });
    expect(g.data.missing.map((m: { kind: string; ref: string }) => `${m.kind}:${m.ref}`)).toEqual(["check:C1", "dependency:R-5"]);
    await env.db.query(`update rule set status = 'retired' where project_id = $1`, [s.projectId]);
    await env.db.query(`update "check" set status = 'void' where task_id = $1`, [s.taskId]);
    // F1-6：依赖「已合入」只认 task_mr.state = 'merged'（只改事实不算）
    await env.db.query(`update task set status = 'done' where id = $1`, [dep.taskId]);
    expect((await call(gateCheckTool, { project: "h5player", mr_iid: 412 })).data.missing.map((m: { kind: string; ref: string }) => `${m.kind}:${m.ref}`)).toEqual(["dependency:R-5"]);
    await env.db.query(`insert into task_mr(project_id, mr_iid, task_id, state) values ($1, 499, $2, 'merged')`, [s.projectId, dep.taskId]);
    expect((await call(gateCheckTool, { project: "h5player", mr_iid: 412 })).data.result).toBe("pass");
  });
});

describe("绕过核对", () => {
  it("没设门已强制不扫；设了只扫之后合入、关联 GIX 任务的 MR → 合成一张绕过卡（只出一次）；没关联任务的记未纳管合入；通过后又推提交也算绕过", async () => {
    const s = await seedTask(env, { task: "B-113", mrIid: 413, checks: [] });
    const s2 = await seedTask(env, { task: "B-131", mrIid: 431, checks: [] });
    const gl = env.deps.ports.gitlab;
    gl.seedMr(GL_PATH, { iid: 413, sha: sha("e") });
    expect((await call(gateCheckTool, { project: "h5player", mr_iid: 413 })).data.result).toBe("pass");
    // 门判通过后又推了一个提交才合入；merge_commit_sha 不参与匹配
    // 门判在测试时钟 09:00，合入要在它之后（F9：只认合入前的门判）
    gl.seedMr(GL_PATH, { iid: 413, sha: sha("f"), state: "merged", merged_at: "2026-11-16T10:00:00.000Z", merge_commit_sha: sha("e") });
    gl.seedMr(GL_PATH, { iid: 431, sha: sha("8"), state: "merged", merged_at: "2026-11-16T09:00:00.000Z" });
    gl.seedMr(GL_PATH, { iid: 414, sha: sha("9"), state: "merged", merged_at: "2026-11-15T08:00:00.000Z" }); // 没关联任务
    gl.seedMr(GL_PATH, { iid: 416, sha: sha("7"), state: "merged", merged_at: "2026-11-01T08:00:00.000Z" }); // 门强制之前
    const bad = await callRaw(gateBypassScan, { project: "h5player" });
    expect(bad).toMatchObject({ ok: false, code: "forbidden" });
    const off = await call(gateBypassScan, { project: "h5player" }, sys);
    expect(off.data).toMatchObject({ skipped: "not_enforced", scanned: 0, bypassed: [], card: null });
    // 只有人能设门已强制
    expect(await callRaw(gateEnforce, { project: "h5player", at: "2026-11-10T00:00:00.000Z" })).toMatchObject({ ok: false, code: "forbidden" });
    await call(gateEnforce, { project: "h5player", at: "2026-11-10T00:00:00.000Z" }, human);
    const r = await call(gateBypassScan, { project: "h5player", since: "2026-10-01T00:00:00.000Z" }, sys);
    expect(r.data.since).toBe("2026-11-10T00:00:00.000Z");
    expect(r.data.bypassed.map((b: { mr_iid: number }) => b.mr_iid).sort()).toEqual([413, 431]);
    expect(r.data.unmanaged).toBeGreaterThanOrEqual(1);
    const card = await env.db.query(`select type, subject_type, subject_id, task_id, reason_text, title, status from card where code = $1`, [r.data.card]);
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]).toMatchObject({ type: "bypass", subject_type: "merge_request", task_id: null, status: "pending", title: "2 个合入请求没过合入门就合入了" });
    expect(card.rows[0].reason_text).toContain("通过后又推了提交");
    expect(card.rows[0].reason_text).toContain("B-131");
    const um = await env.db.query(`select subject_id from event where action = 'gate.unmanaged_merge'`);
    expect(um.rows.map((x) => x.subject_id)).toContain(`!414@${sha("9")}`);
    expect(um.rows.map((x) => x.subject_id)).not.toContain(`!416@${sha("7")}`);
    const again = await call(gateBypassScan, { project: "h5player", since: "2026-10-01T00:00:00.000Z" }, human);
    expect(again.data).toMatchObject({ bypassed: [], card: null });
    expect((await env.db.query(`select count(*)::int as n from event where action = 'gate.unmanaged_merge' and subject_id = $1`, [`!414@${sha("9")}`])).rows[0].n).toBe(1);
    void s;
    void s2;
  });

  it("Codex 审核 F9：按 MR+头提交取合入前最近一次门判，只有它是 pass 才算过（先过后红、合入后才过都算绕过）", async () => {
    const gl = env.deps.ports.gitlab;
    await call(gateEnforce, { project: "h5player", at: "2026-11-10T00:00:00.000Z" }, human);
    const H = (c: string) => c.repeat(40);
    const gate = async (t: { projectId: string; taskId: string }, mr: number, head: string, result: "pass" | "fail", at: string) =>
      env.db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, created_by, created_at) values ($1,$2,$3,$4,$5,'test',$6)`, [t.projectId, t.taskId, mr, head, result, at]);
    const a = await seedTask(env, { task: "B-141", mrIid: 441, checks: [] });
    const b = await seedTask(env, { task: "B-142", mrIid: 442, checks: [] });
    const c = await seedTask(env, { task: "B-143", mrIid: 443, checks: [] });
    // 441：同一头提交先过、后重判不过，再被人合入 → 绕过
    await gate(a, 441, H("1"), "pass", "2026-11-17T01:00:00.000Z");
    await gate(a, 441, H("1"), "fail", "2026-11-17T02:00:00.000Z");
    gl.seedMr(GL_PATH, { iid: 441, sha: H("1"), state: "merged", merged_at: "2026-11-17T03:00:00.000Z" });
    // 442：合入前不过，合入之后才判过 → 绕过
    await gate(b, 442, H("2"), "fail", "2026-11-17T01:00:00.000Z");
    await gate(b, 442, H("2"), "pass", "2026-11-17T05:00:00.000Z");
    gl.seedMr(GL_PATH, { iid: 442, sha: H("2"), state: "merged", merged_at: "2026-11-17T03:00:00.000Z" });
    // 443：合入前最后一次就是过 → 不出卡
    await gate(c, 443, H("3"), "fail", "2026-11-17T01:00:00.000Z");
    await gate(c, 443, H("3"), "pass", "2026-11-17T02:00:00.000Z");
    gl.seedMr(GL_PATH, { iid: 443, sha: H("3"), state: "merged", merged_at: "2026-11-17T03:00:00.000Z" });
    const r = await call(gateBypassScan, { project: "h5player", since: "2026-11-17T00:00:00.000Z" }, sys);
    expect(r.data.bypassed.map((x: { mr_iid: number }) => x.mr_iid).sort()).toEqual([441, 442]);
    expect(r.data.passed).toBe(1);
    const why = Object.fromEntries(r.data.bypassed.map((x: { mr_iid: number; why: string }) => [x.mr_iid, x.why]));
    expect(why[441]).toContain("合入前最后一次门判是不通过");
    expect(why[442]).toContain("合入前最后一次门判是不通过");
  });

  it("Codex 审核 F10：定时扫描与人工扫描并发 → 只出一张绕过卡、每个 MR 只记一条 gate.bypass", async () => {
    const gl = env.deps.ports.gitlab;
    await seedTask(env, { task: "B-144", mrIid: 444, checks: [] });
    gl.seedMr(GL_PATH, { iid: 444, sha: "4".repeat(40), state: "merged", merged_at: "2026-11-17T06:00:00.000Z" });
    const [x, y] = await Promise.all([
      call(gateBypassScan, { project: "h5player", since: "2026-11-17T04:00:00.000Z" }, sys),
      call(gateBypassScan, { project: "h5player", since: "2026-11-17T04:00:00.000Z" }, human),
    ]);
    expect([x.data.card, y.data.card].filter(Boolean)).toHaveLength(1);
    expect([...x.data.bypassed, ...y.data.bypassed].map((b: { mr_iid: number }) => b.mr_iid)).toEqual([444]);
    expect(x.data.already_carded + y.data.already_carded).toBe(1);
    const subject = `!444@${"4".repeat(40)}`;
    expect((await env.db.query(`select count(*)::int as n from event where action = 'gate.bypass' and subject_id = $1`, [subject])).rows[0].n).toBe(1);
    expect((await env.db.query(`select count(*)::int as n from card where type = 'bypass' and title like '!444 %'`)).rows[0].n).toBe(1);
  });
});

describe("轮次汇报里的证据位置", () => {
  it("解析字符串与对象写法；认不出的原样报回", () => {
    expect(parseEvidenceRef("ci:mr/307")).toEqual({ source: "ci", mr_iid: 307 });
    expect(parseEvidenceRef("remote:V-1a2b3c4d:dbg-b17:run-1,run-2")).toEqual({ source: "remote", registration: "V-1a2b3c4d", debug_id: "dbg-b17", run_ids: ["run-1", "run-2"] });
    expect(parseEvidenceRef("smoke:C3:/a/b.json")).toEqual({ source: "local_smoke", check: "C3", path: "/a/b.json" });
    expect(parseEvidenceRef("已在 iPhone 验证通过")).toBeNull();
  });

  it("fetchAfterReport 取汇报里的位置，已取过的跳过", async () => {
    const s = await seedTask(env, { task: "B-115", mrIid: 415 });
    // F2-3：同一包只由一个提交构建（本文件里夹具包登记为 sha("1")），runId 不跨登记复用
    const runs = putRemoteRunsAs(env, "run-b115").join(",");
    const reg = await call(verifyRegister, { project: "h5player", task: "B-115", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, min_runs: 5, commit: sha("1") });
    await env.db.query(`update round set report = $2 where task_id = $1`, [s.taskId, JSON.stringify({ evidence_refs: [`remote:${reg.data.registration}:dbg-b17:${runs}`, "已在 iPhone 验证通过（自述）"] })]);
    const r = await fetchAfterReport(env.ctx(), "h5player", "B-115");
    expect(r.fetched).toHaveLength(1);
    expect(r.fetched[0]).toMatchObject({ check: "C2", outcome: "pass" });
    expect(r.unrecognized).toEqual(["已在 iPhone 验证通过（自述）"]);
    const again = await fetchAfterReport(env.ctx(), "h5player", "B-115");
    expect(again.fetched).toHaveLength(0);
    expect(again.skipped).toHaveLength(1);
  });
});
