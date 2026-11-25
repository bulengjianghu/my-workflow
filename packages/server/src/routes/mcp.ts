import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Logger } from "pino";
import { z } from "zod";
import { invokeTool, slimSchema, type Actor, type AnyToolDef, type Envelope, type ServiceDeps, type ToolCtx } from "@gix3/core";
import { actorFromHeaders, MCP_FALLBACK_ACTOR } from "../auth.ts";

export const MCP_SERVER_NAME = "gix3";
export const MCP_SERVER_VERSION = "0.1.0";

/** 智能体一侧 sessionId 的说明（每个工具都挂一份，压短；瘦身 S1） */
export const SESSION_ID_DESC = "智能体会话号（可选，记账用）";

/** MCP 公布的工具定义：入参由 zod 生成，再按工具的 mcpSchema 做减法（瘦身 S1，只改公布的定义，校验仍用 zod） */
export function toMcpTool(def: AnyToolDef): Tool {
  const js = z.toJSONSchema(def.input as z.ZodType, { io: "input", target: "draft-7", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  slimSchema(js, def.mcpSchema);
  // L10 / 审核 66486bf3【中】：schema 未声明 sessionId 的工具在 MCP 定义里补一个可选入参，
  // 智能体看工具定义就知道可以带会话号；strict 工具也因 properties 有了该键而不拒。
  const props = js.properties as Record<string, unknown> | undefined;
  if (props && !props.sessionId) {
    props.sessionId = { type: "string", description: SESSION_ID_DESC };
  }
  return { name: def.name, description: def.description, inputSchema: js as Tool["inputSchema"] };
}

/**
 * 瘦身 S3：MCP 通道的返回按工具的 mcpResult 瘦身（写调用不回显入参、读调用给摘要）；HTTP 不经过这里。
 * 瘦身出错不能让调用失败：记日志、原样返回。
 */
export async function mcpView(def: AnyToolDef, env: Envelope, raw: Record<string, unknown>, ctx: ToolCtx, log?: Pick<Logger, "error">): Promise<Envelope> {
  if (!env.ok || !def.mcpResult) return env;
  try {
    return { ...env, data: await def.mcpResult(env.data, raw, ctx) };
  } catch (e) {
    log?.error({ tool: def.name, err: (e as Error)?.message }, "MCP 返回瘦身出错，原样返回");
    return env;
  }
}

/**
 * gix#10013：MCP 客户端自报的名字。服务是无状态的，初始化时的 clientInfo 到不了后面的工具调用；
 * 而 Claude Code（claude-code/…）、Codex（codex-mcp-client/…）每个请求都带 User-Agent，取它（截到 200 字）。
 */
export function mcpClientName(ua: string | string[] | undefined): string | null {
  const v = (Array.isArray(ua) ? ua[0] : ua)?.trim();
  return v ? v.slice(0, 200) : null;
}

/** 一次请求一个 MCP Server（无状态 streamable HTTP）；工具调用走 core 的 invokeTool，返回信封 JSON。 */
function createMcpServer(deps: ServiceDeps, tools: readonly AnyToolDef[], actor: Actor, requestId: string, log: Logger, client: string | null): Server {
  const server = new Server({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { capabilities: { tools: {} } });
  // 审核者令牌只看得到、只调得了审核用的几个工具
  const listed = tools.filter((t) => t.expose?.mcp !== false);
  const mcpTools = listed.map(toMcpTool);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: mcpTools }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const def = listed.find((t) => t.name === req.params.name);
    if (!def) throw new McpError(ErrorCode.MethodNotFound, `没有这个工具：${req.params.name}`);
    const raw = req.params.arguments ?? {};
    const ctx = { deps, actor, requestId, client };
    let env = await invokeTool(def, ctx, raw);
    if (!env.ok && env.code === "internal") log.error({ tool: def.name, env }, "MCP 工具内部错误");
    env = await mcpView(def, env, raw, ctx, log);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(env) }],
      structuredContent: env as unknown as Record<string, unknown>,
      isError: !env.ok,
    };
  });
  return server;
}

export function registerMcpRoute(app: FastifyInstance, deps: ServiceDeps, tools: readonly AnyToolDef[]): void {
  app.post("/mcp", async (req, reply) => {
    const actor: Actor = actorFromHeaders(req.headers) ?? MCP_FALLBACK_ACTOR;
    const server = createMcpServer(deps, tools, actor, req.id, req.log as unknown as Logger, mcpClientName(req.headers["user-agent"]));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });
  // 无状态服务：不提供 SSE 流与会话删除
  const notAllowed = async (_req: unknown, reply: FastifyReply) =>
    reply.code(405).header("allow", "POST").send({ ok: false, code: "bad_input", message: "MCP 只接受 POST（无状态 streamable HTTP）", hint: "用 POST /mcp" });
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
