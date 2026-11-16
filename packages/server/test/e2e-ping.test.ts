import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";

const TOKEN = "gix3_test_token";
let env: TestEnv;
let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  env = await createTestEnv("e2e_ping");
  app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  base = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  await app.close();
  await env.cleanup();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "human:qingkong", ...headers },
    body: JSON.stringify(body),
  });

describe("/healthz", () => {
  it("免令牌，返回迁移版本", async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, data: { status: "ok", schemaVersion: expect.stringMatching(/^\d{4}$/) } });
  });
});

describe("ping 经 HTTP", () => {
  it("POST /api/tools/ping 返回信封并记事件", async () => {
    const r = await post("/api/tools/ping", { echo: "你好" });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, data: { pong: true, echo: "你好", actor: "human:qingkong" }, next: { waiting_on: "none" } });
    const ev = await env.db.query("select actor, action, payload from event where action = 'system.ping'");
    expect(ev.rows).toContainEqual({ actor: "human:qingkong", action: "system.ping", payload: { echo: "你好" } });
  });

  it("HTTP 别名 POST /api/ping 也通", async () => {
    const body = await (await post("/api/ping", {})).json();
    expect(body).toMatchObject({ ok: true, data: { pong: true, echo: null } });
  });

  it("没令牌 401；没 actor 头 400；入参错 400 带 hint", async () => {
    const noTok = await fetch(`${base}/api/tools/ping`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(noTok.status).toBe(401);
    expect(await noTok.json()).toMatchObject({ ok: false, code: "unauthorized" });

    const noActor = await post("/api/tools/ping", {}, { "x-gix3-actor": "nobody" });
    expect(noActor.status).toBe(400);
    expect(await noActor.json()).toMatchObject({ ok: false, code: "bad_input" });

    const bad = await post("/api/tools/ping", { echo: 123 });
    expect(bad.status).toBe(400);
    const b = (await bad.json()) as { hint?: string };
    expect(b).toMatchObject({ ok: false, code: "bad_input" });
    expect(b.hint).toBeTruthy();
  });
});

describe("ping 经 MCP（streamable HTTP，服务名 gix3）", () => {
  const connect = async (headers: Record<string, string>) => {
    const client = new Client({ name: "e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
    return client;
  };

  it("列出 ping 并调用成功", async () => {
    const client = await connect({ authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "agent:sess-1" });
    try {
      expect(client.getServerVersion()?.name).toBe("gix3");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("ping");
      const res = await client.callTool({ name: "ping", arguments: { echo: "mcp" } });
      expect(res.isError).toBe(false);
      const env1 = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      expect(env1).toMatchObject({ ok: true, data: { pong: true, echo: "mcp", actor: "agent:sess-1" } });
      expect(res.structuredContent).toEqual(env1);
    } finally {
      await client.close();
    }
    const ev = await env.db.query("select actor from event where action = 'system.ping' and payload->>'echo' = 'mcp'");
    expect(ev.rows).toEqual([{ actor: "agent:sess-1" }]);
  });

  it("入参错返回 isError + 失败信封", async () => {
    const client = await connect({ authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "agent:sess-1" });
    try {
      const res = await client.callTool({ name: "ping", arguments: { echo: 1 } });
      expect(res.isError).toBe(true);
      expect(JSON.parse((res.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ ok: false, code: "bad_input" });
    } finally {
      await client.close();
    }
  });

  it("没令牌连不上", async () => {
    await expect(connect({})).rejects.toThrow();
  });
});
