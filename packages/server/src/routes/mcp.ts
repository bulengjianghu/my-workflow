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

/**
 * 第二轮 R4（L-92）：MCP 上一次调用最多等这么久（秒）。Claude Code 等客户端的工具调用约 60 秒超时，带长 wait_seconds 会先被客户端掐断；
 * 超过的截到这里并在返回里说明，没等到就再调一次。HTTP / CLI 不受影响（照旧 ≤ 900）。
 */
export const MCP_WAIT_MAX = 50;
const WAIT_DESC = `（MCP 上最多等 ${MCP_WAIT_MAX} 秒：给多了截到 ${MCP_WAIT_MAX} 并在返回里说明；没等到就再调一次）`;

/** 截 wait_seconds；没截返回 null */
export function clampWait(raw: Record<string, unknown>): { raw: Record<string, unknown>; asked: number } | null {
  const w = raw.wait_seconds;
  if (typeof w !== "number" || !(w > MCP_WAIT_MAX)) return null;
  return { raw: { ...raw, wait_seconds: MCP_WAIT_MAX }, asked: w };
}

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
  // 第二轮 R4（L-92）：带 wait_seconds 的工具说清 MCP 上的上限
  const ws = props?.wait_seconds as { description?: string } | undefined;
  if (ws) ws.description = `${ws.description ?? "最多等几秒"}${WAIT_DESC}`;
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

/** 截过 wait_seconds 的调用：data 带 wait_note，next.text 前面说一句 */
export function withWaitNote(env: Envelope & { ok: true }, asked: number): Envelope {
  const note = `wait_seconds=${asked} 超过 MCP 上限，只等了 ${MCP_WAIT_MAX} 秒；还没结果就再调一次`;
  const data = env.data && typeof env.data === "object" && !Array.isArray(env.data) ? { ...(env.data as Record<string, unknown>), wait_note: note } : env.data;
  return { ...env, data, ...(env.next ? { next: { ...env.next, text: `${note}。${env.next.text}` } } : {}) };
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
    const raw0 = req.params.arguments ?? {};
    const clamp = clampWait(raw0);
    const raw = clamp?.raw ?? raw0;
    const ctx = { deps, actor, requestId, client };
    let env = await invokeTool(def, ctx, raw);
    if (!env.ok && env.code === "internal") log.error({ tool: def.name, env }, "MCP 工具内部错误");
    env = await mcpView(def, env, raw, ctx, log);
    if (clamp && env.ok) env = withWaitNote(env, clamp.asked);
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
