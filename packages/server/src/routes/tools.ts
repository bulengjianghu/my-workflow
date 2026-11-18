import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { invokeTool, statusOf, type AnyToolDef, type Envelope, type ServiceDeps } from "@gix3/core";
import { actorFromHeaders, ACTOR_HEADER } from "../auth.ts";

const send = (reply: FastifyReply, env: Envelope) => reply.code(env.ok ? 200 : statusOf(env.code)).send(env);

/**
 * 工具的 HTTP 面：每个工具 `POST /api/tools/<name>`（body = 入参）；有 http 别名的再挂别名
 * （入参 = path 参数 ∪ query ∪ body，后者覆盖前者）。HTTP 请求必须带 x-gix3-actor。
 */
export function registerToolRoutes(app: FastifyInstance, deps: ServiceDeps, tools: readonly AnyToolDef[]): void {
  // 工具清单（名称 + 是否只读 + 断线是否不入队）：CLI 离线队列判定写操作的真源（L10）
  app.get("/api/tools", async (_req, reply) =>
    reply.send({
      ok: true,
      data: { tools: tools.filter((t) => t.expose?.http !== false).map((t) => ({ name: t.name, readOnly: !!t.readOnly, noOfflineQueue: !!t.noOfflineQueue })) },
    }),
  );
  const handle = (def: AnyToolDef, pick: (req: FastifyRequest) => unknown) => async (req: FastifyRequest, reply: FastifyReply) => {
    const actor = actorFromHeaders(req.headers);
    if (!actor)
      return send(reply, {
        ok: false,
        code: "bad_input",
        message: `缺少或不合法的 ${ACTOR_HEADER} 头`,
        hint: `加请求头 ${ACTOR_HEADER}: human:<名> 或 agent:<会话 id>`,
        class: "input",
      });
    return send(reply, await invokeTool(def, { deps, actor, requestId: req.id }, pick(req)));
  };
  for (const def of tools) {
    if (def.expose?.http === false) continue;
    app.post(`/api/tools/${def.name}`, handle(def, (req) => req.body ?? {}));
    if (def.http) {
      app.route({
        method: def.http.method,
        url: def.http.path,
        handler: handle(def, (req) => ({
          ...(req.params as object),
          ...(req.query as object),
          ...(req.body && typeof req.body === "object" ? (req.body as object) : {}),
        })),
      });
    }
  }
}
