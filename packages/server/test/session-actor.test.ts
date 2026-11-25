import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { SESSION_ID_DESC } from "../src/routes/mcp.ts";

const TOKEN = "gix3_test_token";
let env: TestEnv;
let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  env = await createTestEnv("session_actor");
  app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  base = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  await app.close();
  await env.cleanup();
});

const httpTool = (tool: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/api/tools/${tool}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify(body),
  });

/** 不带 x-gix3-actor 头的 MCP 客户端（模拟 Claude Code 的裸 MCP 连接，W0-D5 的 anonymous 场景） */
const mcpCall = async (tool: string, args: Record<string, unknown>) => {
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  try {
    const res = await client.callTool({ name: tool, arguments: args });
    return JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
  } finally {
    await client.close();
  }
};

const recorderOf = async (code: string) =>
  ((await env.db.query("select recorder from lead where code = $1", [code])).rows[0] as { recorder: string } | undefined)?.recorder;

describe("写调用带 sessionId，记录人不再是 anonymous（L10）", () => {
  it("登记测试项目", async () => {
    const r = await httpTool("project_register", { key: "sessproj", gitlab_path: "x/sessproj" }, { "x-gix3-actor": "human:tester" });
    expect(((await r.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("MCP 无 actor 头 + 入参 sessionId：记录人 = agent:<sessionId>", async () => {
    const e = await mcpCall("lead_record", { project: "sessproj", kind: "defect", text: "原文一", source_type: "conversation", source_ref: "s1", sessionId: "cc-mcp-1" });
    expect(e.ok).toBe(true);
    expect(await recorderOf("L-1")).toBe("agent:cc-mcp-1");
  });

  it("MCP 无 actor 头也无 sessionId：维持 anonymous 兜底", async () => {
    const e = await mcpCall("lead_record", { project: "sessproj", kind: "defect", text: "原文二", source_type: "conversation" });
    expect(e.ok).toBe(true);
    expect(await recorderOf("L-2")).toBe("agent:anonymous");
  });

  it("HTTP 头身份 + 入参 sessionId：入参优先", async () => {
    const r = await httpTool("lead_record", { project: "sessproj", kind: "defect", text: "原文三", source_type: "conversation", sessionId: "cc-http-1" }, { "x-gix3-actor": "agent:zcode-x" });
    expect(((await r.json()) as { ok: boolean }).ok).toBe(true);
    expect(await recorderOf("L-3")).toBe("agent:cc-http-1");
  });

  it("HTTP 头身份、无 sessionId：记录人 = 头身份", async () => {
    const r = await httpTool("lead_record", { project: "sessproj", kind: "defect", text: "原文四", source_type: "conversation" }, { "x-gix3-actor": "agent:zcode-x" });
    expect(((await r.json()) as { ok: boolean }).ok).toBe(true);
    expect(await recorderOf("L-4")).toBe("agent:zcode-x");
  });

  it("GET /api/tools 返回工具清单（名称 + 是否只读 + 断线不入队）", async () => {
    const r = await fetch(`${base}/api/tools`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const j = (await r.json()) as { ok: boolean; data: { tools: Array<{ name: string; readOnly: boolean; noOfflineQueue?: boolean }> } };
    expect(j.ok).toBe(true);
    const byName = new Map(j.data.tools.map((t) => [t.name, t]));
    expect(byName.get("lead_list")).toMatchObject({ readOnly: true });
    expect(byName.get("lead_record")).toMatchObject({ readOnly: false });
    // ping 是连通探测：不标只读（readOnly 会放宽审核会话权限），用断线不入队标记（L-27 / 审核 RV-438384f2）
    expect(byName.get("ping")).toMatchObject({ readOnly: false, noOfflineQueue: true });
    // 判门 / 取证 / 本机跑检查：会写记录不能标只读，但断线不入队（按调用那一刻的提交判，补发会拿旧提交判出新结果）
    for (const name of ["gate_check", "evidence_fetch", "check_run", "release_check_fetch"])
      expect(byName.get(name)).toMatchObject({ readOnly: false, noOfflineQueue: true });
    expect(j.data.tools.length).toBeGreaterThan(10);
  });

  it("GET /api/tools 也要令牌", async () => {
    const r = await fetch(`${base}/api/tools`);
    expect(r.status).toBe(401);
  });

  it("MCP 工具定义里能看到 sessionId 入参；自带的工具不被覆盖（审核 66486bf3【中】）", async () => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
    try {
      const { tools } = await client.listTools();
      const lead = tools.find((t) => t.name === "lead_record");
      expect(lead).toBeDefined();
      const props = (lead!.inputSchema as { properties?: Record<string, { type?: string; description?: string }> }).properties ?? {};
      expect(props.sessionId?.type).toBe("string");
      expect(props.sessionId?.description ?? "").toContain("会话号");
      const claim = tools.find((t) => t.name === "task_claim");
      const claimProps = (claim!.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {};
      expect(claimProps.sessionId?.description ?? "").not.toBe(SESSION_ID_DESC);
    } finally {
      await client.close();
    }
  });
});
