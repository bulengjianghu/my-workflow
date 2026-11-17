import Fastify, { type FastifyInstance } from "fastify";
import { allTools, installHooks, reviewRunByToken, type AnyToolDef, type ReviewRunCaller, type ServiceDeps } from "@gix3/core";
import { bearer, tokenOk } from "./auth.ts";
import { registerExplainRoutes } from "./routes/explain.ts";
import { registerLocalForgeRoutes } from "./routes/local-forge.ts";
import { registerMcpRoute } from "./routes/mcp.ts";
import { registerToolRoutes } from "./routes/tools.ts";
import { registerUiRoutes } from "./routes/ui.ts";
import { startReconcileJob, type ReconcileJobOptions } from "./jobs/reconcile.ts";

export interface AppOptions {
  deps: ServiceDeps;
  token: string;
  logLevel?: string;
  /** 默认全部模块的工具；测试可只挂一部分 */
  tools?: readonly AnyToolDef[];
  /** 客户端界面的身份（W5）；不给用 human:<本机用户名> */
  uiActor?: string;
  /** 在途对账定时任务（W3）；不给不起（测试默认不起），bin.ts 按配置给 */
  reconcileJob?: ReconcileJobOptions | false;
}

/** 不需要令牌的路径（只监听 127.0.0.1）：健康检查、图解页（浏览器直接打开）、本地托管的 issue / 合入请求页（LF-D7）、客户端界面（W5，页面自带令牌，另校验 Host） */
const isPublic = (url: string): boolean => {
  const p = url.split("?")[0]!;
  return p === "/healthz" || p.startsWith("/explain/") || p.startsWith("/local/") || p === "/" || p === "/ui" || p.startsWith("/ui/");
};

declare module "fastify" {
  interface FastifyRequest {
    /** gix#10006：GIX 拉起的审核者用这一次专用的令牌调来（只放行 POST /mcp） */
    reviewRun?: ReviewRunCaller;
  }
}

export async function createApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: o.logLevel ?? "info" }, bodyLimit: 8 * 1024 * 1024 });
  const tools = o.tools ?? allTools();
  // W1 + W2 接线（测试有改动出卡、合入门用正式守下限）
  installHooks(o.deps.config);

  app.addHook("onRequest", async (req, reply) => {
    if (isPublic(req.url)) return;
    const got = bearer(req.headers.authorization);
    if (tokenOk(o.token, got)) return;
    // 审核者令牌：只认正在审的那一次，只能走 MCP；身份与可调的工具由服务端定
    const rr = got && req.method === "POST" && req.url.split("?")[0] === "/mcp" ? await reviewRunByToken(o.deps.db, got) : null;
    if (rr) {
      req.reviewRun = rr;
      return;
    }
    return reply.code(401).send({ ok: false, code: "unauthorized", message: "缺少或错误的令牌", hint: "带 Authorization: Bearer <~/.gix3/token 的内容>" });
  });

  app.get("/healthz", async (_req, reply) => {
    try {
      const r = await o.deps.db.query<{ v: string | null }>("select max(version) as v from schema_migrations");
      return { ok: true, data: { status: "ok", schemaVersion: r.rows[0]?.v ?? null, tools: tools.length } };
    } catch (e) {
      return reply.code(503).send({ ok: false, code: "db_unavailable", message: (e as Error).message, hint: "检查 Postgres 是否在跑、config.yaml 的 databaseUrl" });
    }
  });

  registerToolRoutes(app, o.deps, tools);
  registerMcpRoute(app, o.deps, tools);
  registerExplainRoutes(app, o.deps);
  registerLocalForgeRoutes(app, o.deps);
  registerUiRoutes(app, { token: o.token, actor: o.uiActor });
  if (o.reconcileJob) {
    const job = startReconcileJob(o.deps, o.reconcileJob, app.log);
    app.addHook("onClose", async () => job.stop());
  }
  return app;
}
