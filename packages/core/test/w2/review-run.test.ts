import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { resetW2Hooks } from "../../src/modules/evidence/hooks.ts";
import { reviewConfig, reviewFindingAdd, reviewFindingConclude, reviewRun, reviewRunStatus } from "../../src/modules/review/index.ts";
import { familyOf } from "../../src/modules/review/run.ts";
import type { Actor } from "../../src/domain/actor.ts";
import type { ReviewerRequest } from "../../src/ports/reviewer.ts";
import { GL_PATH, seedTask, sha } from "./seed.ts";

/** gix#10006 / L-25：GIX 拉起交叉审核（假审核者：经工具自己记意见，模拟审核者经 MCP 落账） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w2_review_run");
});
afterAll(async () => env.cleanup());
afterEach(() => resetW2Hooks());

const mcpAgent: Actor = { kind: "agent", id: "anonymous" };
const human: Actor = { kind: "human", id: "qingkong" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (def: any, input: unknown, actor?: Actor): Promise<any> => {
  const r = await invokeTool(def, env.ctx(actor), input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
const callRaw = (def: Parameters<typeof invokeTool>[0], input: unknown, actor?: Actor) => invokeTool(def, env.ctx(actor), input);

/** 任务 + 合入请求 + 本机仓库 + 执行者会话的执行记录 */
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

/** 假审核者：按 texts 逐条经 review_finding_add 记意见（带 GIX 发的会话号），最后回复 output */
const reviewerWrites = (code: string, texts: string[], output = "原始回复") => async (req: ReviewerRequest) => {
  let batch: string | undefined;
  for (const text of texts) {
    const r = await call(reviewFindingAdd, { project: "h5player", task: code, text, by_kind: "model", by: "gpt-5.5", ...(batch ? { batch } : {}), sessionId: req.sessionId }, mcpAgent);
    batch = r.data.batch;
  }
  return { output };
};

describe("交叉审核拉起（review_run）", () => {
  it("模型种类：执行端 + 模型名", () => {
    expect(familyOf("claude_code", "claude-opus-5-5")).toBe("claude");
    expect(familyOf("claude_code", "glm-4.6")).toBe("glm");
    expect(familyOf("codex", "gpt-5.5")).toBe("codex");
    expect(familyOf("other", null)).toBe(null);
  });

  it("Claude 执行 → 默认拉起 Codex；审核者带 GIX 发的会话号自己记意见，身份由 GIX 确认，结束后 GIX 补原话", async () => {
    const s = await setup("B-301", 301, { session: "exec-301", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewerWrites("B-301", ["[高] 少判一个空值", "[中] 测试没覆盖超时"], "两条阻塞问题：…"));
    const r = await call(reviewRun, { project: "h5player", task: "B-301", wait_seconds: 5, sessionId: "exec-301" }, mcpAgent);
    expect(r.data).toMatchObject({ status: "done", n: 1, reviewer: "codex", executor_family: "claude", findings: 2, open: 2, card: null, commit: sha("1") });
    const req = env.deps.ports.reviewer.calls.at(-1)!;
    expect(req).toMatchObject({ reviewer: "codex", commit: sha("1"), repoPath: "/repo/h5player", sessionId: r.data.session_id });
    expect(req.prompt).toContain(`sessionId: "${r.data.session_id}"`);
    expect(req.prompt).toContain("只报阻塞问题");
    const b = (await env.db.query("select reviewer_session_id, reviewer_executor, prompt, raw_output, identity_verified, finalized_by from review_batch where task_id = $1 and reviewer_session_id = $2", [s.taskId, r.data.session_id])).rows;
    expect(b).toEqual([{ reviewer_session_id: r.data.session_id, reviewer_executor: "codex", prompt: req.prompt, raw_output: "两条阻塞问题：…", identity_verified: true, finalized_by: "system:review-run" }]);
    expect(r.next.text).toContain("修完再调 review_run");
  });

  it("审核者和执行者同一种 → 拒；认不出执行者又没指定 → 拒；失败的那次不算一轮", async () => {
    await setup("B-302", 302, { session: "exec-302", executor: "codex", model: "gpt-5.5" });
    await expect(callRaw(reviewRun, { project: "h5player", task: "B-302", reviewer: "codex", sessionId: "exec-302" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("同一种模型") });
    await setup("B-303", 303, null);
    await expect(callRaw(reviewRun, { project: "h5player", task: "B-303" }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "bad_input", message: expect.stringContaining("认不出") });

    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stderr: "model not available" }));
    const f = await call(reviewRun, { project: "h5player", task: "B-302", wait_seconds: 5, sessionId: "exec-302" }, mcpAgent);
    expect(f.data).toMatchObject({ status: "failed", reviewer: "claude", executor_family: "codex" });
    expect(f.data.error).toContain("model not available");
    env.deps.ports.reviewer.script(() => ({ output: "没有阻塞问题" }));
    const ok = await call(reviewRun, { project: "h5player", task: "B-302", wait_seconds: 5, sessionId: "exec-302" }, mcpAgent);
    expect(ok.data).toMatchObject({ status: "done", n: 1, findings: 0 });
    expect(ok.next.text).toContain("没有阻塞问题");
  });

  it("第 2 轮带上一轮意见与结论；第 2 轮后还有没结论的 → 出等你卡；第 3 次 → review_round_limit", async () => {
    await setup("B-304", 304, { session: "exec-304", executor: "claude_code", model: "claude-opus-5-5" });
    env.deps.ports.reviewer.script(reviewerWrites("B-304", ["[高] 第一轮问题"]));
    const r1 = await call(reviewRun, { project: "h5player", task: "B-304", wait_seconds: 5, sessionId: "exec-304" }, mcpAgent);
    const f1 = (await env.db.query("select id from review_finding where batch = $1", [r1.data.batches[0]])).rows[0]!.id;
    await call(reviewFindingConclude, { project: "h5player", finding: f1, conclusion: "fixed", fix_commit: "abc1234" });

    env.deps.ports.reviewer.script(reviewerWrites("B-304", ["[高] 修复引入的新问题"]));
    const r2 = await call(reviewRun, { project: "h5player", task: "B-304", wait_seconds: 5, sessionId: "exec-304" }, mcpAgent);
    const req2 = env.deps.ports.reviewer.calls.at(-1)!;
    expect(req2.prompt).toContain("[高] 第一轮问题");
    expect(req2.prompt).toContain("执行者结论：fixed（提交 abc1234）");
    expect(r2.data).toMatchObject({ status: "done", n: 2, open: 1 });
    expect(r2.data.card).toMatch(/^K-\d+$/);
    expect(r2.next.waiting_on).toBe("human");
    const card = (await env.db.query("select type, status, payload from card where code = $1", [r2.data.card])).rows[0];
    expect(card).toMatchObject({ type: "ask", status: "pending" });

    const r3 = await callRaw(reviewRun, { project: "h5player", task: "B-304", sessionId: "exec-304" }, mcpAgent);
    expect(r3).toMatchObject({ ok: false, code: "review_round_limit" });
    expect((r3 as { hint: string }).hint).toContain(r2.data.card);
    const st = await call(reviewRunStatus, { project: "h5player", task: "B-304" });
    expect(st.data.runs.map((v: { n: number; status: string }) => `${v.n}:${v.status}`)).toEqual(["2:done", "1:done"]);
  });

  it("项目可改默认审核者（只给人）；同一种不能配", async () => {
    await setup("B-305", 305, { session: "exec-305", executor: "claude_code", model: "glm-4.6" });
    await expect(callRaw(reviewConfig, { project: "h5player", defaults: { glm: "claude" } }, mcpAgent)).resolves.toMatchObject({ ok: false, code: "forbidden" });
    await expect(callRaw(reviewConfig, { project: "h5player", defaults: { glm: "glm" } }, human)).resolves.toMatchObject({ ok: false, code: "bad_input" });
    await call(reviewConfig, { project: "h5player", defaults: { glm: "claude" } }, human);
    env.deps.ports.reviewer.script(() => ({ output: "没有阻塞问题" }));
    const r = await call(reviewRun, { project: "h5player", task: "B-305", wait_seconds: 5, sessionId: "exec-305" }, mcpAgent);
    expect(r.data).toMatchObject({ reviewer: "claude", executor_family: "glm" });
    await call(reviewConfig, { project: "h5player", defaults: { glm: "codex" } }, human);
  });
});
