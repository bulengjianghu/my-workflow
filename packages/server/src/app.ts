import Fastify, { type FastifyInstance } from "fastify";
import { allTools, installHooks, type AnyToolDef, type ServiceDeps } from "@gix3/core";
import { bearer, tokenOk } from "./auth.ts";
import { registerExplainRoutes } from "./routes/explain.ts";
import { registerMcpRoute } from "./routes/mcp.ts";
import { registerToolRoutes } from "./routes/tools.ts";
import { startReconcileJob, type ReconcileJobOptions } from "./jobs/reconcile.ts";

export interface AppOptions {
  deps: ServiceDeps;
  token: string;
  logLevel?: string;
  /** 默认全部模块的工具；测试可只挂一部分 */
  tools?: readonly AnyToolDef[];
  /** 在途对账定时任务（W3）；不给不起（测试默认不起），bin.ts 按配置给 */
  reconcileJob?: ReconcileJobOptions | false;
}

/** 不需要令牌的路径（只监听 127.0.0.1）：健康检查、图解页（浏览器直接打开） */
const isPublic = (url: string): boolean => {
  const p = url.split("?")[0]!;
  return p === "/healthz" || p.startsWith("/explain/");
};

export async function createApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: o.logLevel ?? "info" }, bodyLimit: 8 * 1024 * 1024 });
  const tools = o.tools ?? allTools();
  // W1 + W2 接线（测试有改动出卡、合入门用正式守下限）
  installHooks(o.deps.config);

  app.addHook("onRequest", async (req, reply) => {
    if (isPublic(req.url)) return;
    if (!tokenOk(o.token, bearer(req.headers.authorization)))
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
  if (o.reconcileJob) {
    const job = startReconcileJob(o.deps, o.reconcileJob, app.log);
    app.addHook("onClose", async () => job.stop());
  }
  return app;
}
