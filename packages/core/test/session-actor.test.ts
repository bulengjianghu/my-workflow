import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Actor } from "../src/domain/actor.ts";
import { defaultCoreConfig } from "../src/context.ts";
import { defineTool } from "../src/tools/define.ts";
import { invokeTool } from "../src/tools/invoke.ts";
import type { ServiceDeps } from "../src/context.ts";

// invokeTool 只用 ctx.deps.config.cliEnv；其余给最小假件
const deps = { db: {}, ports: {}, config: defaultCoreConfig({ dataDir: "/tmp/gix3-session-actor-test" }), now: () => new Date() } as unknown as ServiceDeps;

// schema 未声明 sessionId 的写工具（如 lead_record / plan_submit 这类）
const plainTool = defineTool({
  name: "plain_write",
  description: "测试用写工具",
  input: z.object({ text: z.string() }),
  async handler(ctx, i) {
    return { data: { actorId: ctx.actor.id, seen: i } };
  },
});

// schema 自己声明 sessionId 的工具（round / task 这类，自己处理会话身份）
const sessionTool = defineTool({
  name: "session_write",
  description: "测试用自带 sessionId 的工具",
  input: z.object({ sessionId: z.string().optional(), text: z.string() }),
  async handler(ctx, i) {
    return { data: { actorId: ctx.actor.id, seen: i } };
  },
});

const invoke = (tool: typeof plainTool, actor: Actor, raw: unknown) => invokeTool(tool, { deps, actor, requestId: "req-1" }, raw);

describe("invokeTool 入参 sessionId 增强记账身份（L10）", () => {
  it("agent 调用带 sessionId：actor 记到该会话，入参里的 sessionId 不下传", async () => {
    const r = await invoke(plainTool, { kind: "agent", id: "anonymous" }, { text: "x", sessionId: "  cc-test-1  " });
    expect(r).toMatchObject({ ok: true });
    const d = (r as { data: { actorId: string; seen: Record<string, unknown> } }).data;
    expect(d.actorId).toBe("cc-test-1");
    expect(d.seen).toEqual({ text: "x" });
  });

  it("agent 带头身份也以入参 sessionId 为准", async () => {
    const r = await invoke(plainTool, { kind: "agent", id: "zcode-cc-x" }, { text: "x", sessionId: "cc-test-2" });
    expect((r as { data: { actorId: string } }).data.actorId).toBe("cc-test-2");
  });

  it("agent 不带 sessionId：保持原身份（anonymous 兜底不变）", async () => {
    const r = await invoke(plainTool, { kind: "agent", id: "anonymous" }, { text: "x" });
    expect((r as { data: { actorId: string } }).data.actorId).toBe("anonymous");
  });

  it("human 调用不增强", async () => {
    const r = await invoke(plainTool, { kind: "human", id: "qingkong" }, { text: "x", sessionId: "cc-human" });
    expect((r as { data: { actorId: string } }).data.actorId).toBe("qingkong");
  });

  it("空白 sessionId 不增强", async () => {
    const r = await invoke(plainTool, { kind: "agent", id: "anonymous" }, { text: "x", sessionId: "   " });
    expect((r as { data: { actorId: string } }).data.actorId).toBe("anonymous");
  });

  it("schema 声明了 sessionId 的工具不受影响：原样下传、身份不增强", async () => {
    const r = await invoke(sessionTool, { kind: "agent", id: "anonymous" }, { text: "x", sessionId: "cc-round-1" });
    const d = (r as { data: { actorId: string; seen: Record<string, unknown> } }).data;
    expect(d.actorId).toBe("anonymous");
    expect(d.seen).toEqual({ text: "x", sessionId: "cc-round-1" });
  });

  it("超长 sessionId 截断到 120", async () => {
    const r = await invoke(plainTool, { kind: "agent", id: "anonymous" }, { text: "x", sessionId: "c".repeat(300) });
    expect((r as { data: { actorId: string } }).data.actorId).toHaveLength(120);
  });
});
