import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import type { GlJob, GlPipeline } from "../../src/ports/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { GL_PATH, junit, seedTask, sha, TEST_FILE, TEST_REF } from "../w2/seed.ts";

/**
 * Codex 审核第 5 轮（任务视图 / 审核 / 发问卡）：
 * I4 task_get.next 按最近有效门判缺项的 who 决定等谁（与 gate_check 的 next 同口径）；
 * J3 review_run 显式给的 mr_iid 必须登记在本任务名下；
 * J4 task_get 的合入前检查项小结与门判同一 CI 证据匹配规则（所选流水线的受测 SHA + 流水线 id）；
 * J5 发问卡选项 id 必须唯一（新建 / 替换都校验）。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r5_task_review_card");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());
afterEach(() => env.deps.ports.gitlab.failures.clear());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

/** 建任务 + 一条检查项 + MR 登记（round_report 结束执行段：之后没有在途轮次） */
async function setup(iid: number, head: string, o: { unit?: boolean; tick?: boolean } = {}) {
  const S = `sess-r5-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  const checks = o.unit
    ? [{ name: "回前台继续播", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] } }]
    : [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }];
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks }, agent(S));
  gl().seedMr(GL, { iid, sha: head });
  gl().seedMrChanges(GL, iid, ["src/a.ts"]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: iid, head_sha: head }, agent(S));
  if (o.unit) gl().seedFile(GL, head, TEST_FILE, "f".repeat(64));
  else if (o.tick) await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  return S;
}

const plOf = (id: number, at: string, status: string, o: { source?: string; ref?: string } = {}): GlPipeline => ({
  id, sha: at, ref: o.ref ?? "feat", status, web_url: `https://gitlab.fake/p/${id}`, created_at: "2026-11-18T00:00:00Z", source: o.source ?? "push",
});
const job = (id: number, pipelineId: number, at: string, name: string, status: string): GlJob => ({ id, name, stage: "test", status, pipeline_id: pipelineId, sha: at, web_url: "", finished_at: null, failure_reason: null });
const greenPl = (id: number, at: string) => gl().seedPipeline(GL, plOf(id, at, "success"), [job(id * 100, id, at, "unit", "success")]);

describe("I4：task_get.next 按有效门判缺项的 who 决定等谁", () => {
  it("只缺人工检查项（human）、没有在途轮次 → task_get.next 等人，与 gate_check 的 next 一致；提示人勾选；人勾后门绿等人合入", async () => {
    const head = sha("51");
    await setup(751, head);
    greenPl(7511, head);
    expect((await env.db.query(`select count(*)::int as n from round r join task t on t.id = r.task_id where t.issue_iid = 751 and r.ended_at is null`)).rows[0].n).toBe(0);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 751, auto_fetch: false });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "missing", who: "human" })]);
    expect(g.next.waiting_on).toBe("human");
    const sum = (await call(env, "task_get", { task: `${P}#751` })).data;
    expect(sum.next.waiting_on).toBe(g.next.waiting_on);
    expect(sum.next.text).toContain("C1");
    expect(sum.next.text).toMatch(/勾选|人/);
    expect(sum.next.command).toBeUndefined();
    const full = (await call(env, "task_get", { task: `${P}#751`, detail: "full" })).data;
    expect(full.next.waiting_on).toBe("human");

    await call(env, "evidence_fetch", { project: P, task: "#751", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    tick();
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 751, auto_fetch: false });
    expect(g2.data.result).toBe("pass");
    expect((await call(env, "task_get", { task: `${P}#751` })).data.next).toMatchObject({ waiting_on: "human", text: expect.stringContaining("门已通过") });
  });

  it("人工项缺 + 智能体能补的缺项 → 两边都等智能体", async () => {
    const head = sha("52");
    await setup(752, head);
    gl().seedPipeline(GL, plOf(7521, head, "failed"), [job(752100, 7521, head, "unit", "failed")]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 752, auto_fetch: false });
    expect(new Set(g.data.missing.map((m: { who: string }) => m.who))).toEqual(new Set(["human", "agent"]));
    expect(g.next.waiting_on).toBe("agent");
    const sum = (await call(env, "task_get", { task: `${P}#752` })).data;
    expect(sum.next.waiting_on).toBe("agent");
  });

  it("只剩 gix（流水线读不到 env_error）→ 两边都是 evidence", async () => {
    const head = sha("53");
    await setup(753, head, { tick: true });
    for (const m of ["listPipelines", "listMrPipelines"]) gl().failures.set(m, "GET …/pipelines → 503");
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 753, auto_fetch: false });
    expect(g.data.missing.length).toBeGreaterThan(0);
    expect(g.data.missing.every((m: { who: string }) => m.who === "gix")).toBe(true);
    expect(g.next.waiting_on).toBe("evidence");
    gl().failures.clear();
    const sum = (await call(env, "task_get", { task: `${P}#753` })).data;
    expect(sum.next.waiting_on).toBe("evidence");
  });

  it("门判后又推了新提交（门判不是现在的头）→ 等智能体重跑 gate_check，不按旧缺项归人", async () => {
    const head = sha("54");
    await setup(754, head);
    greenPl(7541, head);
    tick();
    expect((await call(env, "gate_check", { project: P, mr_iid: 754, auto_fetch: false })).next.waiting_on).toBe("human");
    await env.db.query(`update task_mr set head_sha = $1 where mr_iid = 754`, [sha("55")]);
    const sum = (await call(env, "task_get", { task: `${P}#754` })).data;
    expect(sum.next.waiting_on).toBe("agent");
    expect(sum.next.text).toContain("gate_check");
  });
});

describe("J4：task_get 检查项小结与门判同一 CI 证据匹配规则", () => {
  it("合并结果 M1 → M2（M2 跳过测试作业）后 auto_fetch:false 重判：门缺 C1，task_get 的 C1 与合入前小结也不再是 pass", async () => {
    const A = sha("5a");
    const M1 = sha("5b");
    const M2 = sha("5c");
    const ref = "refs/merge-requests/761/merge";
    await setup(761, A, { unit: true });
    gl().seedPipeline(GL, plOf(7610, M1, "success", { source: "merge_request_event", ref }), [{ ...job(761001, 7610, M1, "test", "success"), finished_at: "2026-11-18T00:05:00Z" }]);
    gl().seedArtifact(GL, 761001, "reports/junit.xml", junit("pass"));
    gl().seedCommit(GL, { id: M1, parent_ids: [sha("e"), A] });
    gl().seedMr(GL, { iid: 761, sha: A, head_pipeline: plOf(7610, M1, "success", { source: "merge_request_event", ref }) });
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 761 });
    expect(g.data.result).toBe("pass");
    let sum = (await call(env, "task_get", { task: `${P}#761` })).data;
    expect(sum.checks.find((c: { code: string }) => c.code === "C1").state).toBe("pass");
    expect(sum.gate.checks).toMatchObject({ state: "pass", passed: 1, total: 1 });

    gl().seedPipeline(GL, plOf(7611, M2, "success", { source: "merge_request_event", ref }), [job(761101, 7611, M2, "test", "skipped"), job(761102, 7611, M2, "lint", "success")]);
    gl().seedCommit(GL, { id: M2, parent_ids: [sha("f"), A] });
    gl().seedMr(GL, { iid: 761, sha: A, head_pipeline: plOf(7611, M2, "success", { source: "merge_request_event", ref }) });
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 761, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "missing" })]);

    sum = (await call(env, "task_get", { task: `${P}#761` })).data;
    const c1 = sum.checks.find((c: { code: string }) => c.code === "C1");
    expect(c1.state).toBe(g.data.missing[0].state);
    expect(c1.state).not.toBe("pass");
    expect(sum.gate.checks).toMatchObject({ passed: 0, total: 1 });
    expect(sum.gate.checks.state).not.toBe("pass");
    const full = (await call(env, "task_get", { task: `${P}#761`, detail: "full" })).data;
    expect([...full.checks.rule, ...full.checks.agent].find((c: { code: string }) => c.code === "C1").state).toBe("missing");
    expect(full.gate.checks).toMatchObject({ state: "missing", passed: 0, not_passed: [expect.objectContaining({ code: "C1", state: "missing" })] });
  });
});

describe("J3：review_run 显式 mr_iid 必须属于当前任务", () => {
  async function seedReviewTask(code: string, mrIid: number) {
    const s = await seedTask(env, { task: code, mrIid, checks: [] });
    gl().seedMr(GL_PATH, { iid: mrIid, sha: sha(String(mrIid % 10)) });
    await env.db.query("update project set local_repo_path = '/repo/h5player' where id = $1", [s.projectId]);
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,$3,'claude_code','claude-opus-5-5','hook','agent:x')", [
      s.projectId, s.taskId, `exec-${code}`,
    ]);
    return s;
  }
  const runs = async (taskId: string) => (await env.db.query(`select mr_iid from review_run where task_id = $1`, [taskId])).rows;

  it("别的任务的 MR → bad_input（class input，带 hint），不起审；没登记的 MR 同样拒；本任务的 MR 照常起审", async () => {
    const a = await seedReviewTask("B-571", 571);
    await seedReviewTask("B-572", 572);
    const before = env.deps.ports.reviewer.calls.length;

    const other = await raw(env, "review_run", { project: "h5player", task: "B-571", mr_iid: 572, sessionId: "exec-B-571" }, agent("exec-B-571"));
    expect(other).toMatchObject({ ok: false, code: "bad_input", class: "input" });
    if (other.ok) throw new Error("unreachable");
    expect(other.message).toContain("B-572");
    expect(other.hint).toBeTruthy();

    const unknown = await raw(env, "review_run", { project: "h5player", task: "B-571", mr_iid: 579, sessionId: "exec-B-571" }, agent("exec-B-571"));
    expect(unknown).toMatchObject({ ok: false, code: "bad_input", class: "input" });

    expect(await runs(a.taskId)).toEqual([]);
    expect(env.deps.ports.reviewer.calls.length).toBe(before);

    env.deps.ports.reviewer.script(async () => ({ output: "没意见" }));
    const own = await call(env, "review_run", { project: "h5player", task: "B-571", mr_iid: 571, sessionId: "exec-B-571", wait_seconds: 5 }, agent("exec-B-571"));
    expect(own.data.mr_iid ?? 571).toBe(571);
    expect(await runs(a.taskId)).toEqual([{ mr_iid: 571 }]);
  });
});

describe("J5：发问卡选项 id 必须唯一", () => {
  const A = agent("s781");
  const base = { task: `${P}#781`, sessionId: "s781", why_human: "产品取舍", mode: "blocking" as const, context: "用户想看错过的直播片段。", reversible: { can: true } };
  const opt = (id: string, label: string) => ({ id, label, effect: `${label}的效果`, change_cost: `${label}的代价` });

  it("新建 / 替换时重复 id → bad_input，不出卡；大小写不同算不同 id；点第二项回读仍是第二项", async () => {
    seedIssue(env, 781, { title: "回看入口", path: GL });
    await call(env, "task_claim", { task: `${P}#781`, sessionId: "s781" }, A);
    const cards = async () => (await env.db.query(`select count(*)::int as n from card c join task t on t.id = c.task_id where t.issue_iid = 781 and c.type = 'ask'`)).rows[0].n;

    const dup = await raw(env, "ask_human", { ...base, question: "入口放哪？", options: [opt("a", "播放器"), opt("a", "节目单")] }, A);
    expect(dup).toMatchObject({ ok: false, code: "bad_input", class: "input" });
    if (dup.ok) throw new Error("unreachable");
    expect(dup.message).toContain('"a"');
    expect(await cards()).toBe(0);

    const first = await call(env, "ask_human", { ...base, question: "入口放哪？", options: [opt("a", "播放器"), opt("A", "节目单")] }, A);
    const rep = await raw(env, "ask_human", { ...base, question: "入口放哪？", options: [opt("x", "播放器"), opt("y", "节目单"), opt("x", "首页")], replaces: first.data.card }, A);
    expect(rep).toMatchObject({ ok: false, code: "bad_input" });
    expect((await env.db.query(`select status from card where code = $1`, [first.data.card])).rows[0].status).toBe("pending");
    expect(await cards()).toBe(1);

    await call(env, "card_decide", { project: P, card: first.data.card, decision: "confirm", answers: { q: "A" }, via: "ui" }, HUMAN);
    const got = (await call(env, "card_get", { card: first.data.card, project: P }, HUMAN)).data;
    expect(got.decided.answer_label).toBe("节目单");
    expect(got.ask.options.map((o: { id: string; effect: string }) => [o.id, o.effect])).toEqual([["a", "播放器的效果"], ["A", "节目单的效果"]]);
  });
});
