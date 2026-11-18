import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReviewerRequest } from "@gix3/core";
import { GL_PATH, seedTask, sha } from "../../core/test/w2/seed.ts";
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

async function mcp(base: string) {
  const c = new Client({ name: "reviewer", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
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
      const add = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-401", text: "[高] 一条", by_kind: "model", by: "gpt", sessionId: req.sessionId } }));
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
});
