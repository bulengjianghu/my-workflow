import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReviewerRequest } from "@gix3/core";
import { GL_PATH, seedTask, sha } from "../../core/test/w2/seed.ts";
import { REVIEWER_WRITE_TOOLS } from "../../core/src/modules/review/session.ts";
import { REVIEW_WRITE_TOOLS, reviewActor } from "../src/adapters/local-reviewer.ts";
import { startW3, TOKEN, type W3App } from "./w3-helpers.ts";

/**
 * 精简改造 B2：GIX 拉起的审核者不再拿专用令牌，用服务令牌走 /mcp；意见 / 完成回执按提示词里下发的审核会话号（sessionId）
 * 归到这次 review_run。没带这个会话号的，回执不收、意见不算这次审核的。
 */

let t: W3App;
beforeAll(async () => {
  t = await startW3("review_session", { gitlabPath: GL_PATH, localRepoPath: "/repo/h5player" });
});
afterAll(async () => t.close());

async function mcp(base: string, actor?: string) {
  const c = new Client({ name: "reviewer", version: "0" });
  const headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}`, ...(actor ? { "x-gix3-actor": actor } : {}) };
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
  return c;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sc = (r: unknown) => (r as { structuredContent: any }).structuredContent;

describe("审核会话号关联（/mcp）", () => {
  it("带审核会话号记的意见与回执归到这次审核；不带的回执不收", async () => {
    const { env } = t;
    const s = await seedTask(env, { task: "B-401", mrIid: 401, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 401, sha: sha("4") });
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'exec-401','claude_code','claude-opus-5-5','hook','agent:x')", [s.projectId, s.taskId]);

    let seen: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      expect(req).not.toHaveProperty("token");
      const c = await mcp(t.base);
      const anon = sc(await c.callTool({ name: "review_done", arguments: { project: "h5player", task: "B-401", findings: 0, summary: "冒充" } }));
      const add = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-401", text: "[高] 一条", by_kind: "model", by: "gpt", severity: "high", category: "正确性", file: "src/a.ts", sessionId: req.sessionId } }));
      const done = sc(await c.callTool({ name: "review_done", arguments: { project: "h5player", task: "B-401", findings: 1, summary: "一条", sessionId: req.sessionId } }));
      await c.close();
      seen = { anon: anon.code, add_ok: add.ok, done_ok: done.ok };
      return { output: "原话" };
    });
    const r = await t.ok("review_run", { project: "h5player", task: "B-401", wait_seconds: 10, sessionId: "exec-401" }, "agent:anonymous");
    expect(r.data).toMatchObject({ status: "done", findings: 1 });
    expect(seen).toEqual({ anon: "forbidden", add_ok: true, done_ok: true });
    const b = (await env.db.query("select reviewer_session_id, identity_verified, reviewer_executor, raw_output from review_batch where task_id = $1", [s.taskId])).rows[0];
    expect(b).toEqual({ reviewer_session_id: r.data.session_id, identity_verified: true, reviewer_executor: "codex", raw_output: "原话" });
  });

  it("审核者经 /mcp 只能调只读工具与记意见 / 交回执（F5）；串任务、审完后迟到写入都被拒（F4）", async () => {
    const { env } = t;
    const s = await seedTask(env, { task: "B-402", mrIid: 402, checks: [] });
    await seedTask(env, { task: "B-403", mrIid: 403, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 402, sha: sha("5") });
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'exec-402','claude_code','claude-opus-5-5','hook','agent:x')", [s.projectId, s.taskId]);
    let seen: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      const c = await mcp(t.base);
      const sid = { sessionId: req.sessionId };
      const add = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-402", text: "[高] 一条", by_kind: "model", by: "gpt", severity: "high", category: "正确性", file: "src/a.ts", ...sid } }));
      const get = sc(await c.callTool({ name: "task_get", arguments: { project: "h5player", task: "B-402", ...sid } }));
      // ping 经 runWrite 记审计事件：不是只读工具，审核会话要保持拒绝（审核 RV-438384f2 第 1 条）
      const pinged = sc(await c.callTool({ name: "ping", arguments: { echo: "x", ...sid } }));
      const conclude = sc(await c.callTool({ name: "review_finding_conclude", arguments: { project: "h5player", finding: add.data.finding, conclusion: "wont_fix", detail: "自己关", ...sid } }));
      const report = sc(await c.callTool({ name: "round_report", arguments: { project: "h5player", task: "B-402", summary: "x", ...sid } }));
      const cross = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-403", text: "串任务", by_kind: "model", reviewer_executor: "codex", prompt: "p", ...sid } }));
      const done = sc(await c.callTool({ name: "review_done", arguments: { project: "h5player", task: "B-402", findings: 1, summary: "一条", ...sid } }));
      await c.close();
      seen = { get: get.ok, ping: pinged.code, conclude: conclude.code, report: report.code, cross: cross.code, done: done.ok };
      return { output: "原话" };
    });
    const r = await t.ok("review_run", { project: "h5player", task: "B-402", wait_seconds: 10, sessionId: "exec-402" }, "agent:anonymous");
    expect(r.data).toMatchObject({ status: "done", findings: 1, open: 1 });
    expect(seen).toEqual({ get: true, ping: "forbidden", conclude: "forbidden", report: "forbidden", cross: "review_session_mismatch", done: true });
    const c = await mcp(t.base);
    const late = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-402", text: "迟到", by_kind: "model", reviewer_executor: "codex", prompt: "p", sessionId: r.data.session_id } }));
    await c.close();
    expect(late).toMatchObject({ ok: false, code: "review_session_closed" });
  });

  it("审核第 2 轮 F5：连接上带审核身份头（同 LocalReviewer）时，不带 sessionId 或带别的 sessionId 调写工具都被拒；记意见 / 回执不带 sessionId 也归到这次审核", async () => {
    const { env } = t;
    const s = await seedTask(env, { task: "B-404", mrIid: 404, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 404, sha: sha("6") });
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'exec-404','claude_code','claude-opus-5-5','hook','agent:x')", [s.projectId, s.taskId]);
    let seen: Record<string, unknown> = {};
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      const c = await mcp(t.base, reviewActor(req.sessionId));
      const call = async (name: string, args: Record<string, unknown>) => sc(await c.callTool({ name, arguments: args }));
      const add = await call("review_finding_add", { project: "h5player", task: "B-404", text: "[高] 一条", by_kind: "model", by: "gpt", severity: "high", category: "正确性", file: "src/a.ts" });
      const fid = add.data?.finding;
      const conclude = { project: "h5player", finding: fid, conclusion: "wont_fix", detail: "自己关" };
      seen = {
        add: add.ok,
        get: (await call("task_get", { project: "h5player", task: "B-404" })).ok,
        conclude_bare: (await call("review_finding_conclude", conclude)).code,
        conclude_other_sid: (await call("review_finding_conclude", { ...conclude, sessionId: "exec-404" })).code,
        report_bare: (await call("round_report", { project: "h5player", task: "B-404", summary: "x" })).code,
        report_other_sid: (await call("round_report", { project: "h5player", task: "B-404", summary: "x", sessionId: "exec-404" })).code,
        done: (await call("review_done", { project: "h5player", task: "B-404", findings: 1, summary: "一条" })).ok,
      };
      await c.close();
      return { output: "原话" };
    });
    const r = await t.ok("review_run", { project: "h5player", task: "B-404", wait_seconds: 10, sessionId: "exec-404" }, "agent:anonymous");
    expect(seen).toEqual({ add: true, get: true, conclude_bare: "forbidden", conclude_other_sid: "forbidden", report_bare: "forbidden", report_other_sid: "forbidden", done: true });
    expect(r.data).toMatchObject({ status: "done", findings: 1, open: 1 });
    const b = (await env.db.query("select reviewer_session_id, review_run_id from review_batch where task_id = $1", [s.taskId])).rows;
    expect(b).toEqual([{ reviewer_session_id: r.data.session_id, review_run_id: r.data.run_id }]);
    // 审完之后：这个身份头 + 别的 sessionId 仍不能洗白；记账身份也不被入参改写
    const c = await mcp(t.base, reviewActor(r.data.session_id));
    const late = sc(await c.callTool({ name: "review_finding_conclude", arguments: { project: "h5player", finding: "00000000", conclusion: "wont_fix", detail: "x", sessionId: "exec-404" } }));
    await c.close();
    expect(late).toMatchObject({ ok: false, code: "forbidden" });
    expect((await env.db.query("select conclusion from review_finding f join review_batch b on b.id = f.batch where b.task_id = $1", [s.taskId])).rows).toEqual([{ conclusion: "open" }]);
  });

  it("服务端放行的写工具与审核者进程白名单是同一份", () => {
    expect([...REVIEW_WRITE_TOOLS]).toEqual([...REVIEWER_WRITE_TOOLS]);
  });
});
