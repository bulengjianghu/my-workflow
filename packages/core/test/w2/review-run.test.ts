import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { resetW2Hooks } from "../../src/modules/evidence/hooks.ts";
import { gateCheckTool } from "../../src/modules/gate/index.ts";
import { reviewAllow, reviewConfig, reviewDone, reviewFindingAdd, reviewFindingConclude, reviewRun, reviewRunStatus, reviewWaive } from "../../src/modules/review/index.ts";
import { familyOf } from "../../src/modules/review/run.ts";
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

/** 假审核者：逐条记意见，再交回执（receipt 可改：null = 不交，数字 = 报的条数） */
const reviewer = (code: string, texts: string[], o: { output?: string; receipt?: number | null } = {}) => async (req: ReviewerRequest) => {
  const ctx = await reviewerCtx(req);
  let batch: string | undefined;
  for (const text of texts) {
    const r = await ok(reviewFindingAdd, { project: "h5player", task: code, text, by_kind: "model", by: "gpt-5.5", ...(batch ? { batch } : { raw_output: "审核者中途给的不算收尾" }) }, ctx);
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

  it("审完后再拿那个会话号调 → 只算「已登记」，不会被当成 GIX 拉起的审核者", async () => {
    await setup("B-306", 306, { session: "exec-306", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-306", []));
    const r = await run("B-306", "exec-306");
    const fake = await call(reviewFindingAdd, { project: "h5player", task: "B-306", text: "冒认", by_kind: "model", reviewer_executor: "codex", prompt: "自己写的提示词", sessionId: r.data.session_id }, mcpAgent);
    const row = (await env.db.query("select identity_verified, prompt from review_batch where id = $1", [fake.data.batch])).rows[0];
    expect(row).toEqual({ identity_verified: false, prompt: "自己写的提示词" });
  });

  it("审核会话号只关联拉起它的任务；不能冒充人工意见；回执只认正在审的会话号", async () => {
    await setup("B-307", 307, { session: "exec-307", executor: "claude_code", model: "claude-opus-5-5" });
    await setup("B-308", 308, null);
    let probes: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req) => {
      const ctx = await reviewerCtx(req);
      probes = {
        other_tool: (await invokeTool(reviewConfig, ctx, { project: "h5player", defaults: {} })).ok,
        other_task: await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: "B-308", text: "串任务", by_kind: "model" }),
        human_kind: await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: "B-307", text: "冒充人", by_kind: "human" }),
      };
      await ok(reviewDone, { project: "h5player", task: "B-307", findings: 0, summary: "没有阻塞问题" }, ctx);
      return { output: "没有阻塞问题" };
    });
    const r = await run("B-307", "exec-307");
    expect(r.data.status).toBe("done");
    expect(probes).toMatchObject({ other_tool: false, other_task: { ok: false, code: "bad_input" }, human_kind: { ok: false, code: "bad_input" } });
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
    expect(d.next.text).toContain("没有阻塞问题");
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

  it("第 2 轮带上一轮意见与结论；第 2 轮后还有没结论的 → 出等你卡；第 3 次照常拉起（超出建议轮数只提示）", async () => {
    await setup("B-304", 304, { session: "exec-304", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewer("B-304", ["[高] 第一轮问题"]));
    const r1 = await run("B-304", "exec-304");
    const f1 = (await env.db.query("select id from review_finding where batch = $1", [r1.data.batches[0]])).rows[0]!.id;
    await call(reviewFindingConclude, { project: "h5player", finding: f1, conclusion: "fixed", fix_commit: "abc1234" });

    env.deps.ports.reviewer.script(reviewer("B-304", ["[高] 修复引入的新问题"]));
    const r2 = await run("B-304", "exec-304");
    const req2 = env.deps.ports.reviewer.calls.at(-1)!;
    expect(req2.prompt).toContain("[高] 第一轮问题");
    expect(req2.prompt).toContain("执行者结论：fixed（提交 abc1234）");
    expect(r2.data).toMatchObject({ status: "done", n: 2, open: 1, over_limit: false });
    expect(r2.data.card).toMatch(/^K-\d+$/);
    expect(r2.next.waiting_on).toBe("human");

    env.deps.ports.reviewer.script(reviewer("B-304", ["[中] 第三轮"]));
    const r3 = await run("B-304", "exec-304");
    expect(r3.data).toMatchObject({ status: "done", n: 3, limit: 2, over_limit: true, card: null });
    expect(r3.next.text).toContain("只是提示");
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
    expect(r.data.card).toMatch(/^K-\d+$/); // 到建议轮数还有没结论的 → 等你卡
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
