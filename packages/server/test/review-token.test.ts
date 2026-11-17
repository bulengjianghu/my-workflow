import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReviewerRequest } from "@gix3/core";
import { GL_PATH, seedTask, sha } from "../../core/test/w2/seed.ts";
import { startW3, type W3App } from "./w3-helpers.ts";

/**
 * gix#10006 意见 63922092：GIX 拉起的审核者用这一次专用的令牌走 /mcp，身份由令牌证明（不是公开会话号）；
 * 令牌只放行审核用的几个工具，不能调 HTTP 工具接口，审完即作废。
 */

let t: W3App;
beforeAll(async () => {
  t = await startW3("review_token", { gitlabPath: GL_PATH, localRepoPath: "/repo/h5player" });
});
afterAll(async () => t.close());

async function mcp(base: string, token: string) {
  const c = new Client({ name: "reviewer", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sc = (r: unknown) => (r as { structuredContent: any }).structuredContent;

describe("审核者令牌（/mcp）", () => {
  it("令牌证明身份、只放行审核工具、不能走 HTTP 工具接口、审完作废；意见记成 GIX 拉起的审核者", async () => {
    const { env } = t;
    const s = await seedTask(env, { task: "B-401", mrIid: 401, checks: [] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 401, sha: sha("4") });
    await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'exec-401','claude_code','claude-opus-5-5','hook','agent:x')", [s.projectId, s.taskId]);

    let seen: Record<string, unknown> = {};
    let token = "";
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      token = req.token;
      const c = await mcp(t.base, req.token);
      const tools = (await c.listTools()).tools.map((x) => x.name).sort();
      const add = sc(await c.callTool({ name: "review_finding_add", arguments: { project: "h5player", task: "B-401", text: "[高] 一条", by_kind: "model", by: "gpt", sessionId: "冒充别人" } }));
      const other = sc(await c.callTool({ name: "gate_check", arguments: { project: "h5player", mr_iid: 401 } }).catch((e: Error) => ({ structuredContent: { ok: false, code: e.message } })));
      const httpApi = await fetch(`${t.base}/api/tools/task_get`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${req.token}`, "x-gix3-actor": "human:qingkong" }, body: "{}" });
      const done = sc(await c.callTool({ name: "review_done", arguments: { project: "h5player", task: "B-401", findings: 1, summary: "一条" } }));
      await c.close();
      seen = { tools, add_ok: add.ok, other_ok: other.ok, http_status: httpApi.status, done_ok: done.ok };
      return { output: "原话" };
    });
    const r = await t.ok("review_run", { project: "h5player", task: "B-401", wait_seconds: 10, sessionId: "exec-401" }, "agent:anonymous");
    expect(r.data).toMatchObject({ status: "done", findings: 1 });
    expect(seen).toEqual({ tools: ["review_done", "review_finding_add", "task_get"], add_ok: true, other_ok: false, http_status: 401, done_ok: true });
    const b = (await env.db.query("select reviewer_session_id, identity_verified, created_by from review_batch where task_id = $1", [s.taskId])).rows[0];
    expect(b).toEqual({ reviewer_session_id: r.data.session_id, identity_verified: true, created_by: `agent:${r.data.session_id}` }); // 入参 sessionId 改不了令牌定的身份
    // 审完：令牌作废
    const after = await fetch(`${t.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(after.status).toBe(401);
  });
});
