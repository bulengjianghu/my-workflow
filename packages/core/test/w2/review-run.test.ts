import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { resetW2Hooks } from "../../src/modules/evidence/hooks.ts";
import { gateCheckTool } from "../../src/modules/gate/index.ts";
import { reviewAllow, reviewConfig, reviewDone, reviewFindingAdd, reviewFindingConclude, reviewRun, reviewRunStatus, reviewWaive } from "../../src/modules/review/index.ts";
import { buildPrompt, clientExecutor, familyOf } from "../../src/modules/review/run.ts";
import { planSubmit } from "../../src/modules/plan/index.ts";
import { roundReport, taskClaim } from "../../src/modules/round/index.ts";
import { taskGet } from "../../src/modules/task/index.ts";
import type { Project, Task } from "../../src/domain/entities.ts";
import type { Actor } from "../../src/domain/actor.ts";
import type { ToolCtx } from "../../src/context.ts";
import type { ReviewerRequest } from "../../src/ports/reviewer.ts";
import { GL_PATH, seedTask, sha } from "./seed.ts";

/** gix#10006 / L-25：GIX 拉起交叉审核（假审核者：带 GIX 下发的审核会话号经工具自己记意见、交回执，模拟审核者经 MCP 落账；精简改造 B2 起没有专用令牌） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w2_review_run");
});
afterAll(async () => env.cleanup());
afterEach(() => resetW2Hooks());

const mcpAgent: Actor = { kind: "agent", id: "anonymous" };
const human: Actor = { kind: "human", id: "qingkong" };
type Def = Parameters<typeof invokeTool>[0];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (def: Def, input: unknown, ctx: ToolCtx): Promise<any> => {
  const r = await invokeTool(def, ctx, input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
const call = (def: Def, input: unknown, actor?: Actor) => ok(def, input, env.ctx(actor));
const callRaw = (def: Def, input: unknown, actor?: Actor) => invokeTool(def, env.ctx(actor), input);

/** 审核者那边：带提示词里的审核会话号调（同 /mcp 上入参 sessionId → actor agent:<会话号>） */
async function reviewerCtx(req: ReviewerRequest): Promise<ToolCtx> {
  return { deps: env.deps, actor: { kind: "agent", id: req.sessionId }, requestId: null };
}

async function setup(code: string, mrIid: number, executor: { session: string; executor: string; model: string } | null) {
  const s = await seedTask(env, { task: code, mrIid, checks: [] });
  env.deps.ports.gitlab.seedMr(GL_PATH, { iid: mrIid, sha: sha(String(mrIid % 10)) });
  await env.db.query("update project set local_repo_path = '/repo/h5player' where id = $1", [s.projectId]);
  if (executor)
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,$3,$4,$5,'hook','agent:x')", [
      s.projectId, s.taskId, executor.session, executor.executor, executor.model,
    ]);
  return s;
}

/** gix#10023：GIX 拉起的审核意见要带标签；按正文开头的「[高]」等取严重度（没写按高） */
const SEV: Record<string, string> = { 严重: "critical", 高: "high", 中: "medium", 低: "low" };
const tagsOf = (text: string) => ({ severity: SEV[/^\[(严重|高|中|低)/.exec(text)?.[1] ?? "高"], category: "正确性", file: `src/${text.replace(/^\[[^\]]*\]\s*/, "")}.ts` });

/** 假审核者：逐条记意见，再交回执（receipt 可改：null = 不交，数字 = 报的条数） */
const reviewer = (code: string, texts: string[], o: { output?: string; receipt?: number | null } = {}) => async (req: ReviewerRequest) => {
  const ctx = await reviewerCtx(req);
  let batch: string | undefined;
  for (const text of texts) {
    const r = await ok(reviewFindingAdd, { project: "h5player", task: code, text, by_kind: "model", by: "gpt-5.5", ...tagsOf(text), ...(batch ? { batch } : { raw_output: "审核者中途给的不算收尾" }) }, ctx);
    batch = r.data.batch;
  }
  const receipt = o.receipt === undefined ? texts.length : o.receipt;
  if (receipt !== null) await ok(reviewDone, { project: "h5player", task: code, findings: receipt, summary: `${texts.length} 条` }, ctx);
  return { output: o.output ?? "原始回复" };
};

/** 测试时钟默认停住：每次起审前拨一分钟，「最近一次」才分得出先后 */
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));
const run = (code: string, session: string, extra: Record<string, unknown> = {}) => (tick(), call)(reviewRun, { project: "h5player", task: code, wait_seconds: 5, sessionId: session, ...extra }, mcpAgent);

describe("交叉审核拉起（review_run）", () => {
  it("模型种类：执行端 + 模型名", () => {
    expect(familyOf("claude_code", "claude-opus-5-5")).toBe("claude");
    expect(familyOf("claude_code", "glm-4.6")).toBe("glm");
    expect(familyOf("codex", "gpt-5.5")).toBe("codex");
    expect(familyOf("other", null)).toBe(null);
  });

  it("Claude 执行 → 默认拉起 Codex；审核者带审核会话号记意见、交回执，意见归到这次审核；结束后 GIX 补原话", async () => {
    const s = await setup("B-301", 301, { session: "exec-301", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-301", ["[高] 少判一个空值", "[中] 测试没覆盖超时"], { output: "两条阻塞问题：…" }));
    const r = await run("B-301", "exec-301");
    expect(r.data).toMatchObject({ status: "done", n: 1, reviewer: "codex", executor_family: "claude", findings: 2, open: 2, card: null, commit: sha("1") });
    const req = env.deps.ports.reviewer.calls.at(-1)!;
    expect(req).toMatchObject({ reviewer: "codex", commit: sha("1"), repoPath: "/repo/h5player", sessionId: r.data.session_id });
    expect(req).not.toHaveProperty("token");
    expect(req.prompt).toContain("review_done");
    const b = (await env.db.query("select reviewer_session_id, reviewer_executor, prompt, raw_output, identity_verified, finalized_by from review_batch where task_id = $1 and reviewer_session_id = $2", [s.taskId, r.data.session_id])).rows;
    expect(b).toEqual([{ reviewer_session_id: r.data.session_id, reviewer_executor: "codex", prompt: req.prompt, raw_output: "两条阻塞问题：…", identity_verified: true, finalized_by: "system:review-run" }]);
  });

  it("审完后再拿那个会话号迟到写入 → 拒（review_session_closed），带齐 reviewer_executor / prompt 也不退回自报；轮次视图与下一轮提示词不算它", async () => {
    await setup("B-306", 306, { session: "exec-306", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-306", ["[高] 正式意见"]));
    const r = await run("B-306", "exec-306");
    expect(r.data).toMatchObject({ status: "done", findings: 1 });
    const late = await callRaw(reviewFindingAdd, { project: "h5player", task: "B-306", text: "迟到", by_kind: "model", reviewer_executor: "codex", prompt: "自己写的提示词", sessionId: r.data.session_id }, mcpAgent);
    expect(late).toMatchObject({ ok: false, code: "review_session_closed", class: "input" });
    expect((late as { hint: string }).hint).toContain("review_run");
    // 追加到原批次同样拒（审核者本人、批次没收尾也不行——GIX 收尾时已补原话，这里先被会话结束拦下）
    await expect(callRaw(reviewFindingAdd, { project: "h5player", task: "B-306", batch: r.data.batches[0], text: "迟到追加", by_kind: "model", sessionId: r.data.session_id }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "review_session_closed" });
    await expect(callRaw(reviewDone, { project: "h5player", task: "B-306", findings: 2, summary: "迟到回执", sessionId: r.data.session_id }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "review_session_closed" });
    // 迟到写入没落账：只有一个批次一条意见，且批次明确关联这次 review_run
    const rows = (await env.db.query("select b.review_run_id, count(f.id)::int as n from review_batch b join review_finding f on f.batch = b.id join task t on t.id = b.task_id where t.code = 'B-306' group by b.review_run_id")).rows;
    expect(rows).toEqual([{ review_run_id: r.data.run_id, n: 1 }]);
    const v = (await call(reviewRunStatus, { project: "h5player", task: "B-306", run: r.data.run })).data.runs[0];
    expect(v).toMatchObject({ findings: 1, open: 1, batches: r.data.batches });
    // 别的会话号（自报）记的模型意见不归到这次审核：视图和下一轮提示词都不带它
    await call(reviewFindingAdd, { project: "h5player", task: "B-306", text: "[中] 自报审核者的意见", by_kind: "model", reviewer_executor: "codex", prompt: "审", sessionId: "self-306" }, mcpAgent);
    expect((await call(reviewRunStatus, { project: "h5player", task: "B-306", run: r.data.run })).data.runs[0]).toMatchObject({ open: 1, batches: r.data.batches });
    env.deps.ports.reviewer.script(reviewer("B-306", []));
    await run("B-306", "exec-306");
    const p2 = env.deps.ports.reviewer.calls.at(-1)!.prompt;
    expect(p2).toContain("[高] 正式意见");
    expect(p2).not.toContain("自报审核者的意见");
    expect(p2).not.toContain("迟到");
  });

  it("审核会话号跨任务写入 → 拒（review_session_mismatch），带齐 reviewer_executor / prompt 也不退回自报；不能冒充人工意见；回执只认正在审的会话号", async () => {
    await setup("B-307", 307, { session: "exec-307", executor: "claude_code", model: "claude-opus-5-5" });
    await setup("B-308", 308, null);
    let probes: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req) => {
      const ctx = await reviewerCtx(req);
      probes = {
        other_tool: (await invokeTool(reviewConfig, ctx, { project: "h5player", defaults: {} })).ok,
        other_task: await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: "B-308", text: "串任务", by_kind: "model" }),
        other_task_full: await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: "B-308", text: "串任务（带齐自报字段）", by_kind: "model", by: "gpt-5.5", reviewer_executor: "codex", prompt: "自己写的提示词" }),
        other_task_done: await invokeTool(reviewDone, ctx, { project: "h5player", task: "B-308", findings: 0, summary: "串任务回执" }),
        human_kind: await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: "B-307", text: "冒充人", by_kind: "human" }),
      };
      await ok(reviewDone, { project: "h5player", task: "B-307", findings: 0, summary: "没有阻塞问题" }, ctx);
      return { output: "没有阻塞问题" };
    });
    const r = await run("B-307", "exec-307");
    expect(r.data.status).toBe("done");
    expect(probes).toMatchObject({
      other_tool: false,
      other_task: { ok: false, code: "review_session_mismatch" },
      other_task_full: { ok: false, code: "review_session_mismatch" },
      other_task_done: { ok: false, code: "review_session_mismatch" },
      human_kind: { ok: false, code: "bad_input" },
    });
    // B-308 一条意见都没被写进去
    expect((await env.db.query("select count(*)::int as n from review_finding f join task t on t.id = f.task_id where t.code = 'B-308'")).rows[0].n).toBe(0);
    await expect(callRaw(reviewDone, { project: "h5player", task: "B-307", findings: 0, summary: "x" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "forbidden" });
  });

  it("没交回执、回执条数对不上、退出码非 0 → 都不算审完（failed，不算一轮）", async () => {
    await setup("B-309", 309, { session: "exec-309", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-309", [], { receipt: null }));
    const a = await run("B-309", "exec-309");
    expect(a.data).toMatchObject({ status: "failed", error: expect.stringContaining("没交完成回执") });
    env.deps.ports.reviewer.script(reviewer("B-309", ["[高] 一条"], { receipt: 2 }));
    const b = await run("B-309", "exec-309");
    expect(b.data).toMatchObject({ status: "failed", error: expect.stringContaining("实际记下 1 条") });
    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stderr: "model not available" }));
    const c = await run("B-309", "exec-309");
    expect(c.data).toMatchObject({ status: "failed", error: expect.stringContaining("model not available") });
    env.deps.ports.reviewer.script(reviewer("B-309", []));
    const d = await run("B-309", "exec-309");
    expect(d.data).toMatchObject({ status: "done", n: 1, findings: 0 });
    expect(d.next.text).toContain("不必再审"); // gix#10023：没有意见 = 收敛
  });

  it("追加意见：已收尾的不能追加；模型批次只许同一审核者追加；人工批次不收模型意见", async () => {
    await setup("B-310", 310, null);
    const own = await call(reviewFindingAdd, { project: "h5player", task: "B-310", text: "第一条", by_kind: "model", reviewer_executor: "codex", prompt: "审", sessionId: "rev-a" }, mcpAgent);
    const base = { project: "h5player", task: "B-310", batch: own.data.batch };
    await expect(callRaw(reviewFindingAdd, { ...base, text: "匿名追加", by_kind: "model" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input" });
    await expect(callRaw(reviewFindingAdd, { ...base, text: "别人追加", by_kind: "model", sessionId: "rev-b" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "forbidden" });
    await expect(callRaw(reviewFindingAdd, { ...base, text: "人追加到模型批次", by_kind: "human" }, human)).resolves.toMatchObject({ ok: false, code: "forbidden" });
    await call(reviewFindingAdd, { ...base, text: "本人追加", by_kind: "model", sessionId: "rev-a" }, mcpAgent);
    const { reviewBatchFinalize } = await import("../../src/modules/review/index.ts");
    await call(reviewBatchFinalize, { project: "h5player", task: "B-310", batch: own.data.batch, raw_output: "原话", sessionId: "exec" }, mcpAgent);
    await expect(callRaw(reviewFindingAdd, { ...base, text: "收尾后追加", by_kind: "model", sessionId: "rev-a" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "conflict" });
    const hb = await call(reviewFindingAdd, { project: "h5player", task: "B-310", text: "人工意见", by_kind: "human", by: "qingkong" }, human);
    await expect(callRaw(reviewFindingAdd, { project: "h5player", task: "B-310", batch: hb.data.batch, text: "模型混进人工批次", by_kind: "model", sessionId: "rev-a" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "forbidden" });
  });

  it("并发调用：同一任务同时只起一次（其余 review_busy）", async () => {
    await setup("B-311", 311, { session: "exec-311", executor: "claude_code", model: "claude-opus-5-5" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    env.deps.ports.reviewer.script(async (req) => {
      await gate;
      return reviewer("B-311", [])(req);
    });
    const tries = await Promise.all([1, 2, 3].map(() => callRaw(reviewRun, { project: "h5player", task: "B-311", sessionId: "exec-311" }, mcpAgent)));
    expect(tries.filter((t) => t.ok)).toHaveLength(1);
    expect(tries.filter((t) => !t.ok).map((t) => (t as { code: string }).code)).toEqual(["review_busy", "review_busy"]);
    release();
    const started = tries.find((t) => t.ok) as { data: { run: string } };
    const done = await call(reviewRunStatus, { project: "h5player", task: "B-311", run: started.data.run, wait_seconds: 5 });
    expect(done.data.runs[0]).toMatchObject({ status: "done", n: 1 });
  });

  it("合入门：在审 → 缺 review_run（agent）；最近一次没审成 → 缺 review_run（human，人可 review_waive）；改过之后没再审只提示", async () => {
    await setup("B-312", 312, { session: "exec-312", executor: "claude_code", model: "claude-opus-5-5" });
    const gate = async () => (await call(gateCheckTool, { project: "h5player", mr_iid: 312 })).data;
    const rr = (d: { missing: Array<{ kind: string; who: string }> }) => d.missing.filter((m) => m.kind === "review_run");
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    env.deps.ports.reviewer.script(async (req) => {
      await hold;
      return reviewer("B-312", ["[高] 一条"])(req);
    });
    tick();
    const r1 = await callRaw(reviewRun, { project: "h5player", task: "B-312", sessionId: "exec-312" }, mcpAgent);
    expect(rr(await gate())).toMatchObject([{ state: "running", who: "agent" }]); // 在审
    release();
    const v1 = await call(reviewRunStatus, { project: "h5player", task: "B-312", run: (r1 as { data: { run: string } }).data.run, wait_seconds: 5 });
    expect(v1.data.runs[0].status).toBe("done");
    const g1 = await gate();
    expect(g1.missing.map((m: { kind: string; who: string }) => [m.kind, m.who])).toContainEqual(["review_finding", "agent"]); // 意见没结论
    const f = (await env.db.query("select f.id from review_finding f join task t on t.id = f.task_id where t.code = 'B-312'")).rows[0]!.id;
    env.deps.ports.gitlab.seedCommit(GL_PATH, { id: "abc1234" }, [312, 304]); // 第二轮 R4（L-90）：fix_commit 要在合入请求上
    await call(reviewFindingConclude, { project: "h5player", finding: f, conclusion: "fixed", fix_commit: "abc1234" });
    expect(rr(await gate())).toEqual([]);
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 312, sha: sha("9") }); // 推了修复
    const g2 = await gate();
    expect(rr(g2)).toEqual([]); // 改过之后没再审：只提示
    expect(g2.attention).toContainEqual(expect.objectContaining({ kind: "review_run" }));
    expect(g2.result).toBe("pass");
    env.deps.ports.reviewer.script(() => ({ exit_code: 1 }));
    await run("B-312", "exec-312");
    expect(rr(await gate())).toMatchObject([{ state: "failed", who: "human" }]); // 最近一次没审成 → 人定
    // 人决定这次不审（智能体不能）
    expect((await callRaw(reviewWaive, { project: "h5player", task: "B-312", reason: "x" }, mcpAgent)).ok).toBe(false);
    await call(reviewWaive, { project: "h5player", task: "B-312", reason: "审核环境坏了，这次不审" }, human);
    expect(rr(await gate())).toEqual([]);
    await expect(callRaw(reviewWaive, { project: "h5player", task: "B-312", reason: "再来" }, human)).resolves.toMatchObject({ ok: false, code: "bad_input" });
    // 审核者原始输出没补也不挡门：人工批次之外的模型批次没收尾
    await call(reviewFindingAdd, { project: "h5player", task: "B-312", text: "自报审核", by_kind: "model", reviewer_executor: "codex", prompt: "审", sessionId: "rev-x" }, mcpAgent);
    const g3 = await gate();
    expect(g3.missing.map((m: { kind: string }) => m.kind)).toEqual(["review_finding"]);
  });

  it("第 2 轮带上一轮意见与结论；到建议轮数还有没结论的 → 不出卡、不转等人，只提示（G12）；第 3 次照常拉起（超出建议轮数只提示）", async () => {
    await setup("B-304", 304, { session: "exec-304", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-304", ["[高] 第一轮问题"]));
    const r1 = await run("B-304", "exec-304");
    const f1 = (await env.db.query("select id from review_finding where batch = $1", [r1.data.batches[0]])).rows[0]!.id;
    env.deps.ports.gitlab.seedCommit(GL_PATH, { id: "abc1234" }, [312, 304]);
    await call(reviewFindingConclude, { project: "h5player", finding: f1, conclusion: "fixed", fix_commit: "abc1234" });

    env.deps.ports.reviewer.script(reviewer("B-304", ["[高] 修复引入的新问题"]));
    const r2 = await run("B-304", "exec-304");
    const req2 = env.deps.ports.reviewer.calls.at(-1)!;
    expect(req2.prompt).toContain("[高] 第一轮问题");
    expect(req2.prompt).toContain("执行者结论：fixed（提交 abc1234）");
    expect(r2.data).toMatchObject({ status: "done", n: 2, open: 1, over_limit: false });
    expect(r2.data.card).toBeNull();
    expect(r2.next).toMatchObject({ waiting_on: "agent", text: expect.stringContaining("已到建议的 2 轮，只是提示") });
    const s304 = (await env.db.query("select id from task where code = 'B-304'")).rows[0]!.id;
    expect((await env.db.query("select count(*)::int as n from card where task_id = $1 and type = 'ask'", [s304])).rows[0].n).toBe(0);
    const tg = await call(taskGet, { project: "h5player", task: "B-304" });
    expect(tg.next.waiting_on).not.toBe("human");

    env.deps.ports.reviewer.script(reviewer("B-304", ["[中] 第三轮"]));
    const r3 = await run("B-304", "exec-304");
    expect(r3.data).toMatchObject({ status: "done", n: 3, limit: 2, over_limit: true, card: null });
    // gix#10023：第三轮只剩一条中 → 收敛、自动录成线索；超出建议轮数仍不拦
    expect(r3.data).toMatchObject({ converged: true, open: 0 });
    expect(r3.next.text).toContain("不必再审");
  });

  it("人放行（gix#10010 / L-35）：只给人、必填原因、留痕；建议轮数 +1", async () => {
    await setup("B-319", 319, { session: "exec-319", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-319", []));
    await run("B-319", "exec-319");
    await run("B-319", "exec-319");
    expect((await callRaw(reviewAllow, { project: "h5player", task: "B-319", reason: "x" }, mcpAgent)).ok).toBe(false);
    expect((await callRaw(reviewAllow, { project: "h5player", task: "B-319", reason: "" }, human)).ok).toBe(false);
    const a = await call(reviewAllow, { project: "h5player", task: "B-319", reason: "方向改了，新代码没审过" }, human);
    expect(a.data).toMatchObject({ limit: 3, rounds_done: 2, allowances: 1 });
    const ev = await env.db.query("select actor, payload from event where action = 'review.allow' order by id desc limit 1");
    expect(ev.rows[0]).toMatchObject({ actor: "human:qingkong", payload: { reason: "方向改了，新代码没审过", limit: 3, rounds_done: 2 } });
    env.deps.ports.reviewer.script(reviewer("B-319", ["[高] 新代码的问题"]));
    const r = await run("B-319", "exec-319");
    expect(r.data).toMatchObject({ status: "done", n: 3, limit: 3, open: 1, over_limit: false });
    expect(r.data.card).toBeNull(); // G12：到建议轮数只提示，不出等你卡
    expect(r.next.waiting_on).toBe("agent");
    expect(env.deps.ports.reviewer.calls.at(-1)!.prompt).toContain("第 3 轮，建议 3 轮内收敛");
  });

  it("审核者与执行者同一种 → 拒；认不出执行者又没指定 → 拒；项目可改默认审核者（只给人）", async () => {
    await setup("B-302", 302, { session: "exec-302", executor: "codex", model: "gpt-5.5" });
    await expect(callRaw(reviewRun, { project: "h5player", task: "B-302", reviewer: "codex", sessionId: "exec-302" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("同一种模型") });
    await setup("B-303", 303, null);
    await expect(callRaw(reviewRun, { project: "h5player", task: "B-303" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("认不出") });

    await setup("B-305", 305, { session: "exec-305", executor: "claude_code", model: "glm-4.6" });
    await expect(callRaw(reviewConfig, { project: "h5player", defaults: { glm: "claude" } }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "forbidden" });
    await expect(callRaw(reviewConfig, { project: "h5player", defaults: { glm: "glm" } }, human)).resolves.toMatchObject({ ok: false, code: "bad_input" });
    await call(reviewConfig, { project: "h5player", defaults: { glm: "claude" } }, human);
    env.deps.ports.reviewer.script(reviewer("B-305", []));
    const r = await run("B-305", "exec-305");
    expect(r.data).toMatchObject({ reviewer: "claude", executor_family: "glm" });
    await call(reviewConfig, { project: "h5player", defaults: { glm: "codex" } }, human);
  });
});

describe("审核第 1 轮（Codex）F5 / F6 / F16", () => {
  it("F5：会话号属于某次 review_run 的调用方只能调只读工具与 review_finding_add / review_done；审完之后也一样", async () => {
    await setup("B-320", 320, { session: "exec-320", executor: "claude_code", model: "claude-opus-5-5" });
    let probes: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req) => {
      const ctx = await reviewerCtx(req);
      const add = await ok(reviewFindingAdd, { project: "h5player", task: "B-320", text: "[高] 一条", by_kind: "model", by: "gpt-5.5", ...tagsOf("[高] 一条") }, ctx);
      // 经 MCP 时 actor 是 anonymous、会话号在入参里：schema 自己声明了 sessionId 的工具（round_report）也要认出来
      const viaArg = (def: Def, input: Record<string, unknown>) => invokeTool(def, env.ctx(mcpAgent), { ...input, sessionId: req.sessionId });
      probes = {
        task_get: (await invokeTool(taskGet, ctx, { project: "h5player", task: "B-320" })).ok,
        conclude: await invokeTool(reviewFindingConclude, ctx, { project: "h5player", finding: add.data.finding, conclusion: "wont_fix", detail: "审核者自己关掉" }),
        conclude_arg: await viaArg(reviewFindingConclude, { project: "h5player", finding: add.data.finding, conclusion: "wont_fix", detail: "审核者自己关掉" }),
        round_report_arg: await viaArg(roundReport, { project: "h5player", task: "B-320", summary: "x" }),
        plan_submit: await invokeTool(planSubmit, ctx, { project: "h5player", task: "B-320" }),
        review_run: await invokeTool(reviewRun, ctx, { project: "h5player", task: "B-320" }),
      };
      await ok(reviewDone, { project: "h5player", task: "B-320", findings: 1, summary: "一条" }, ctx);
      return { output: "一条" };
    });
    const r = await run("B-320", "exec-320");
    expect(r.data).toMatchObject({ status: "done", findings: 1, open: 1 });
    const denied = { ok: false, code: "forbidden", class: "unsupported" };
    expect(probes).toMatchObject({ task_get: true, conclude: denied, conclude_arg: denied, round_report_arg: denied, plan_submit: denied, review_run: denied });
    expect((probes.conclude as { message: string }).message).toContain("review_finding_conclude");
    // 意见仍未结论：审核者没能自己关掉挡门意见
    expect((await env.db.query("select conclusion from review_finding where batch = $1", [r.data.batches[0]])).rows).toEqual([{ conclusion: "open" }]);
    // 审完后那个会话号仍然受限
    const after = await invokeTool(reviewFindingConclude, env.ctx(mcpAgent), { project: "h5player", finding: "00000000", conclusion: "wont_fix", detail: "x", sessionId: r.data.session_id });
    expect(after).toMatchObject(denied);
    // 普通执行者会话不受影响（找不到意见是业务错，不是 forbidden）
    expect(await invokeTool(reviewFindingConclude, env.ctx(mcpAgent), { project: "h5player", finding: "00000000", conclusion: "wont_fix", detail: "x", sessionId: "exec-320" })).toMatchObject({ ok: false, code: "not_found" });
  });

  it("F6：提示词里每个 gix3 工具调用示例都带审核会话号 sessionId", async () => {
    const sessionId = "review-1a2b3c4d";
    const project = { key: "h5player", default_branch: "main" } as Project;
    const task = { code: "B-1", title: "t" } as Task;
    for (const previous of ["", "1. [高] 旧问题\n   执行者结论：fixed"]) {
      const prompt = buildPrompt({ project, task, n: previous ? 2 : 1, sessionId, mrIid: 1, commit: sha("1"), previous });
      const examples = [...prompt.matchAll(/gix3 的 ([a-z_]+) (\{[^\n]*?\})/g)].map((m) => ({ tool: m[1]!, body: m[2]! }));
      expect(examples.map((e) => e.tool).sort()).toEqual(["review_done", "review_finding_add", "task_get"]);
      for (const e of examples) expect(e.body, e.tool).toContain(`sessionId: "${sessionId}"`);
    }
    // 运行时真正下发的提示词同样如此（按示例调 review_done 不会被拒）
    await setup("B-321", 321, { session: "exec-321", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-321", []));
    const r = await run("B-321", "exec-321");
    const sent = env.deps.ports.reviewer.calls.at(-1)!.prompt;
    const sentExamples = [...sent.matchAll(/gix3 的 ([a-z_]+) (\{[^\n]*?\})/g)];
    expect(sentExamples.length).toBe(3);
    for (const m of sentExamples) expect(m[2], m[1]).toContain(`sessionId: "${r.data.session_id}"`);
  });

  it("F16：review_waive 不覆盖 / 截断原 error；理由与操作者另存，事件里保留原失败原因", async () => {
    await setup("B-322", 322, { session: "exec-322", executor: "claude_code", model: "claude-opus-5-5" });
    const stderr = Array.from({ length: 60 }, (_, i) => `stderr 第 ${i} 行 ${"x".repeat(30)}`).join("\n") + "\n最后一行：quota exceeded";
    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stderr }));
    const r = await run("B-322", "exec-322");
    expect(r.data.status).toBe("failed");
    const before = (await env.db.query("select error from review_run where id = $1", [r.data.run_id])).rows[0].error as string;
    expect(before).toContain("quota exceeded");
    const reason = "Codex 额度用完，".repeat(40).slice(0, 500);
    await call(reviewWaive, { project: "h5player", task: "B-322", reason }, human);
    const row = (await env.db.query("select status, error, waived_by, waive_reason, waived_at from review_run where id = $1", [r.data.run_id])).rows[0];
    expect(row).toMatchObject({ status: "waived", error: before, waived_by: "human:qingkong", waive_reason: reason });
    expect(row.waived_at).toBeTruthy();
    const ev = (await env.db.query("select actor, payload from event where action = 'review.waive' order by id desc limit 1")).rows[0];
    expect(ev).toMatchObject({ actor: "human:qingkong", payload: { run: r.data.run, was: "failed", reason, by: "human:qingkong", error: before } });
    const v = (await call(reviewRunStatus, { project: "h5player", task: "B-322", run: r.data.run })).data.runs[0];
    expect(v).toMatchObject({ status: "waived", error: before, waived: { by: "human:qingkong", reason } });
  });
});

describe("执行记录还没报上来时，按领任务时记下的执行端判执行者（gix#10013 / L-37）", () => {
  /** 经 MCP 领任务：ctx.client = 客户端每个请求自报的 User-Agent；seedTask 自带的那一段先结束，免得 round_busy */
  async function claimVia(code: string, session: string, client: string | null) {
    const s = await setup(code, Number(code.split("-")[1]), null);
    await env.db.query("update round set ended_at = now(), end_kind = 'release' where task_id = $1 and ended_at is null", [s.taskId]);
    await ok(taskClaim, { project: "h5player", task: code, sessionId: session, session_id: session }, { ...env.ctx(mcpAgent), client });
    return s;
  }

  it("客户端名字 → 执行端", () => {
    expect(clientExecutor("claude-code/2.1.316 (claude-desktop, agent-sdk/0.3.326)")).toBe("claude_code");
    expect(clientExecutor("codex-mcp-client/0.169.0-alpha.11.1")).toBe("codex");
    expect(clientExecutor("node")).toBe(null);
    expect(clientExecutor(null)).toBe(null);
  });

  it("Claude Code 会话领任务后、还没有执行记录：不带审核者 → 自动拉起 codex，审核记录里执行者种类是 claude", async () => {
    const s = await claimVia("B-411", "cc-411", "claude-code/2.1.316 (claude-desktop, agent-sdk/0.3.326)");
    expect((await env.db.query("select count(*)::int as n from exec_trail where task_id = $1", [s.taskId])).rows[0].n).toBe(0);
    env.deps.ports.reviewer.script(reviewer("B-411", []));
    const r = await run("B-411", "cc-411");
    expect(r.data).toMatchObject({ status: "done", reviewer: "codex", executor_family: "claude" });
    const row = (await env.db.query("select executor_family from review_run where task_id = $1", [s.taskId])).rows[0];
    expect(row.executor_family).toBe("claude");
    const ev = (await env.db.query("select payload from event where action = 'review.run_start' and payload->>'task_id' = $1", [s.taskId])).rows[0].payload;
    expect(ev.executor_source).toContain("领任务时的执行端");
  });

  it("Codex 会话同样情况 → 自动拉起 claude", async () => {
    const s = await claimVia("B-412", "cx-412", "codex-mcp-client/0.169.0-alpha.11.1");
    env.deps.ports.reviewer.script(reviewer("B-412", []));
    const r = await run("B-412", "cx-412");
    expect(r.data).toMatchObject({ status: "done", reviewer: "claude", executor_family: "codex" });
    expect((await env.db.query("select executor_family from review_run where task_id = $1", [s.taskId])).rows[0].executor_family).toBe("codex");
  });

  it("执行记录优先于领任务时的执行端；调用方会话自己的优先于本任务别的会话", async () => {
    const s = await claimVia("B-413", "cc-413", "claude-code/2.1.316");
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'cc-413','claude_code','glm-4.6','hook','agent:x')", [s.projectId, s.taskId]);
    env.deps.ports.reviewer.script(reviewer("B-413", []));
    expect((await run("B-413", "cc-413")).data).toMatchObject({ executor_family: "glm" });

    // 别的会话（Codex）领过并有执行记录，调用方（Claude Code）只有领取：取调用方自己的领取
    const t = await claimVia("B-414", "cx-414", "codex-mcp-client/0.169.0");
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'cx-414','codex','gpt-5.5','hook','agent:x')", [t.projectId, t.taskId]);
    await env.db.query("update round set ended_at = now(), end_kind = 'release' where task_id = $1 and ended_at is null", [t.taskId]);
    await ok(taskClaim, { project: "h5player", task: "B-414", sessionId: "cc-414", session_id: "cc-414" }, { ...env.ctx(mcpAgent), client: "claude-code/2.1.316" });
    env.deps.ports.reviewer.script(reviewer("B-414", []));
    expect((await run("B-414", "cc-414")).data).toMatchObject({ reviewer: "codex", executor_family: "claude" });
  });

  it("既没有执行记录、领任务时也没记下认得出的执行端 → 报错写清两样都没拿到，提示带审核者", async () => {
    await claimVia("B-415", "x-415", null);
    const e = await callRaw(reviewRun, { project: "h5player", task: "B-415", sessionId: "x-415" }, mcpAgent);
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    if (e.ok) throw new Error("unreachable");
    expect(e.message).toContain("执行记录和领任务时记下的执行端都没拿到");
    expect(e.message).toContain("调用方会话没有执行记录");
    expect(e.message).toContain("调用方会话领任务时没记下执行端");
    expect(e.hint).toContain("带 reviewer");

    await claimVia("B-416", "x-416", "some-other-client/1.0");
    const f = await callRaw(reviewRun, { project: "h5player", task: "B-416", sessionId: "x-416" }, mcpAgent);
    expect(f).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("认不出（some-other-client/1.0）") });
  });

  it("只凭 Claude Code 客户端名字时分不清 claude / glm：审核者不能选 claude 或 glm；默认审核者对两者不一致时要指定（审核意见 · 高）", async () => {
    await claimVia("B-417", "cc-417", "claude-code/2.1.316");
    const glm = await callRaw(reviewRun, { project: "h5player", task: "B-417", reviewer: "glm", sessionId: "cc-417" }, mcpAgent);
    expect(glm).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("可能是同一种模型") });
    const cl = await callRaw(reviewRun, { project: "h5player", task: "B-417", reviewer: "claude", sessionId: "cc-417" }, mcpAgent);
    expect(cl).toMatchObject({ ok: false, code: "bad_input" });

    await call(reviewConfig, { project: "h5player", defaults: { glm: "claude" } }, human);
    try {
      const amb = await callRaw(reviewRun, { project: "h5player", task: "B-417", sessionId: "cc-417" }, mcpAgent);
      expect(amb).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("项目默认审核者对它们不一样") });
    } finally {
      await call(reviewConfig, { project: "h5player", defaults: { glm: "codex" } }, human);
    }
    env.deps.ports.reviewer.script(reviewer("B-417", []));
    expect((await run("B-417", "cc-417", { reviewer: "codex" })).data).toMatchObject({ status: "done", reviewer: "codex", executor_family: "claude" });
  });

  it("同一会话先在没有客户端名字的入口领、再经 MCP 接着领：补记执行端（审核意见 · 中）", async () => {
    const s = await claimVia("B-418", "cx-418", null);
    const r = await ok(taskClaim, { project: "h5player", task: "B-418", sessionId: "cx-418", session_id: "cx-418" }, { ...env.ctx(mcpAgent), client: "codex-mcp-client/0.169.0" });
    expect(r.data.resumed).toBe(true);
    // 同一名字再接着领不重复记
    await ok(taskClaim, { project: "h5player", task: "B-418", sessionId: "cx-418", session_id: "cx-418" }, { ...env.ctx(mcpAgent), client: "codex-mcp-client/0.169.0" });
    const ev = (await env.db.query("select count(*)::int as n from event where action = 'round.client' and payload->>'task_id' = $1", [s.taskId])).rows[0];
    expect(ev.n).toBe(1);
    env.deps.ports.reviewer.script(reviewer("B-418", []));
    expect((await run("B-418", "cx-418")).data).toMatchObject({ status: "done", reviewer: "claude", executor_family: "codex" });
  });

  it("认得出的客户端之后又经认不出的入口接着领：仍按认得出的判，同类审核照样拒（审核意见 · 第 2 轮）", async () => {
    await claimVia("B-419", "cx-419", "codex-mcp-client/0.169.0");
    await ok(taskClaim, { project: "h5player", task: "B-419", sessionId: "cx-419", session_id: "cx-419" }, { ...env.ctx(mcpAgent), client: "node" });
    const same = await callRaw(reviewRun, { project: "h5player", task: "B-419", reviewer: "codex", sessionId: "cx-419" }, mcpAgent);
    expect(same).toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("同一种模型") });
    env.deps.ports.reviewer.script(reviewer("B-419", []));
    expect((await run("B-419", "cx-419")).data).toMatchObject({ status: "done", reviewer: "claude", executor_family: "codex" });
  });
});
