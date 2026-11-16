import { userInfo } from "node:os";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { buildUiHtml, injectBoot } from "@gix3/ui";

/**
 * 客户端界面（W5）：GET /ui/ 托管 packages/ui 拼好的单页，页面里注入本机令牌与界面身份（W5-D2）。
 * - 免令牌（页面本身要能直接打开），但只认本机 Host（127.0.0.1 / localhost / [::1]），挡 DNS 重绑定把令牌读走；
 * - 界面以 human:<本机用户名> 身份调 /api/tools/*（同源，带 Bearer）；
 * - /ui/explain/* 转到 /explain/*（原型里图解 iframe 用相对地址 explain/…）。
 */

export interface UiOptions {
  token: string;
  /** 界面身份；不给用 human:<本机用户名> */
  actor?: string;
}

const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
export const isLocalHost = (req: FastifyRequest): boolean => LOCAL_HOST.test(String(req.headers.host ?? ""));

export function uiActor(): string {
  let name = "me";
  try {
    name = userInfo().username || name;
  } catch {
    /* 取不到用户名就用 me */
  }
  return `human:${name.replace(/\s+/g, "_")}`;
}

export function registerUiRoutes(app: FastifyInstance, o: UiOptions): void {
  const actor = o.actor ?? uiActor();
  let cached: string | null = null;
  const page = () => (cached ??= buildUiHtml());
  app.get("/", async (_req, reply) => reply.redirect("/ui/"));
  app.get("/ui", async (_req, reply) => reply.redirect("/ui/"));
  app.get("/ui/", async (req, reply) => {
    if (!isLocalHost(req)) return reply.code(403).type("text/plain; charset=utf-8").send("只允许本机地址访问（127.0.0.1 / localhost）");
    return reply
      .header("cache-control", "no-store")
      .header("x-frame-options", "SAMEORIGIN")
      .header("referrer-policy", "no-referrer")
      .type("text/html; charset=utf-8")
      .send(injectBoot(page(), { token: o.token, actor }));
  });
  app.get<{ Params: { "*": string } }>("/ui/explain/*", async (req, reply) => {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    return reply.redirect(`/explain/${req.params["*"]}${qs}`);
  });
}
