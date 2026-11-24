import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ARCH_DESK_ACTOR, ARCH_SCHEMA_VERSIONS, invokeTool, statusOf, type Actor, type AnyToolDef, type ServiceDeps } from "@gix3/core";

/**
 * 架构台 → GIX 的 HTTP 端点（融合 W4，55 号）。和 MCP 工具一一对应，走同一份工具实现（invokeTool），只是外形照契约：
 * 成功直接回契约载荷（回执 / 履历 / 草图…），不包 { ok, data }；失败回 { schemaVersion, kind: "arch.error", error: { code, message, hint } }，
 * 版本不支持 400 并带 supported。
 * 只收本机（loopback）请求，不要令牌（架构台开发服务器只有 GIX_URL）；带了跨站 Origin 的浏览器请求拒掉（防别的网页借浏览器调本机）。
 * 没带 x-gix3-actor 时身份记作 agent:arch-desk。
 * 请求头 → 调用方的解析由 app.ts 注入（actorOf），本文件不反向引用 app 一侧的 auth.ts（fx-g7 破 W4 新环，决策 FX-I43）。
 */

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const isLoopback = (addr: string | undefined | null): boolean => !!addr && LOOPBACK.has(addr);
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export const ARCH_PREFIX = "/api/arch/";

/** onRequest 里用：/api/arch/* 本机请求免令牌 */
export const archTokenFree = (req: FastifyRequest): boolean => req.url.startsWith(ARCH_PREFIX) && isLoopback(req.socket.remoteAddress);

function err(reply: FastifyReply, status: number, code: string, message: string, hint: string, extra: Record<string, unknown> = {}) {
  return reply.code(status).send({ schemaVersion: 1, kind: "arch.error", error: { code, message, hint }, ...extra });
}

/** 从请求头解析调用方；解析不出（没带或不合法）回 null */
export type ArchActorOf = (headers: FastifyRequest["headers"]) => Actor | null;

export function registerArchRoutes(app: FastifyInstance, deps: ServiceDeps, tools: readonly AnyToolDef[], actorOf: ArchActorOf): void {
  const tool = (name: string) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`架构台端点要的工具没挂：${name}`);
    return t;
  };
  const call = (name: string, pick: (req: FastifyRequest) => Record<string, unknown>, o: { version?: "required" | "optional" } = {}) => {
    const def = tools.some((x) => x.name === name) ? tool(name) : null;
    return async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isLoopback(req.socket.remoteAddress)) return err(reply, 403, "forbidden", "只收本机请求", "架构台开发服务器和 GIX 在同一台机器上，用 http://localhost:<端口>");
      const origin = req.headers.origin;
      if (origin && !LOCAL_ORIGIN.test(String(origin))) return err(reply, 403, "forbidden", `不收跨站请求（Origin: ${origin}）`, "由架构台开发服务器转发，不要从浏览器页面直接调");
      if (!def) return err(reply, 404, "not_found", `${name} 没挂`, "服务只挂了部分工具");
      const input = pick(req);
      // 55 号 §0：版本先判（不让别的字段错盖过它）
      const v = input.schemaVersion;
      if ((o.version === "required" || v !== undefined) && !(ARCH_SCHEMA_VERSIONS as readonly unknown[]).includes(typeof v === "string" ? Number(v) : v))
        return err(reply, 400, "unsupported_version", `不支持的 schemaVersion：${v === undefined ? "（没给）" : JSON.stringify(v)}；GIX 支持 ${ARCH_SCHEMA_VERSIONS.join("、")}`, `带 schemaVersion: ${ARCH_SCHEMA_VERSIONS[ARCH_SCHEMA_VERSIONS.length - 1]}`, { supported: [...ARCH_SCHEMA_VERSIONS] });
      const actor = actorOf(req.headers) ?? ARCH_DESK_ACTOR;
      const env = await invokeTool(def, { deps, actor, requestId: req.id }, input);
      if (env.ok) return reply.code(200).send(env.data);
      return err(reply, statusOf(env.code), env.code, env.message, env.hint, env.code === "unsupported_version" ? { supported: [...ARCH_SCHEMA_VERSIONS] } : {});
    };
  };
  const body = (req: FastifyRequest) => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});
  const query = (req: FastifyRequest) => ({ ...(req.query as Record<string, unknown>) });

  app.post("/api/arch/decision", call("arch_decision_request", body, { version: "required" }));
  app.get<{ Params: { id: string } }>("/api/arch/decision/:id", call("arch_decision_get", (req) => ({ ...query(req), request_id: (req.params as { id: string }).id })));
  app.get("/api/arch/history", call("task_history_by_paths", query));
  app.get("/api/arch/sketch", call("arch_sketch_get", query));
  app.post("/api/arch/lead", call("arch_lead_record", body, { version: "required" }));
  app.get<{ Params: { id: string } }>("/api/arch/lead/:id", call("arch_lead_get", (req) => ({ ...query(req), request_id: (req.params as { id: string }).id })));
  app.get("/api/arch/pending", call("arch_pending", query));
}
