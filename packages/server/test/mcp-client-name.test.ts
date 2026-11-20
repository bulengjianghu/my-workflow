import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { mcpClientName } from "../src/routes/mcp.ts";

/** gix#10013：MCP 客户端每个请求带的 User-Agent 进到工具上下文，领任务时记进领取事件 */

const TOKEN = "gix3_test_token";
let env: TestEnv;
let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  env = await createTestEnv("mcp_client_name");
  app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  base = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  await app.close();
  await env.cleanup();
});

const mcpCall = async (ua: string, tool: string, args: Record<string, unknown>) => {
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "user-agent": ua } } }));
  try {
    const res = await client.callTool({ name: tool, arguments: args });
    return JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
  } finally {
    await client.close();
  }
};

describe("MCP 客户端自报的名字（gix#10013）", () => {
  it("取 User-Agent，截到 200 字；没有为空", () => {
    expect(mcpClientName("claude-code/2.1.316 (claude-desktop)")).toBe("claude-code/2.1.316 (claude-desktop)");
    expect(mcpClientName(["codex-mcp-client/0.169.0", "x"])).toBe("codex-mcp-client/0.169.0");
    expect(mcpClientName("a".repeat(300))).toHaveLength(200);
    expect(mcpClientName(undefined)).toBe(null);
    expect(mcpClientName("  ")).toBe(null);
  });

  it("经 MCP 领任务：领取事件里记下客户端名字", async () => {
    const p = await env.db.query(`insert into project(key, name, gitlab_path) values ('uaproj', 'uaproj', 'x/uaproj') returning id`);
    await env.db.query(`insert into task(project_id, no, code, kind, title, status, created_by) values ($1, 7, 'B-7', 'defect', '测试', 'open', 'human:qingkong')`, [p.rows[0].id]);
    const e = await mcpCall("claude-code/2.1.316 (claude-desktop, agent-sdk/0.3.326)", "task_claim", { project: "uaproj", task: "B-7", sessionId: "cc-ua-1", session_id: "cc-ua-1" });
    expect(e.ok).toBe(true);
    const ev = (await env.db.query("select actor, payload from event where action = 'round.claim' and payload->>'task' = 'B-7'")).rows[0];
    expect(ev.actor).toBe("agent:cc-ua-1");
    expect(ev.payload.client).toBe("claude-code/2.1.316 (claude-desktop, agent-sdk/0.3.326)");
  });
});
