import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { ServiceDeps } from "@gix3/core";

/**
 * 图解托管（K1：一个任务一份图解，随方案档案每版存一份）：
 * - GET /explain/<project>/<任务>/v<n> → 方案档案第 n 版的图解；<任务> = issue 号（没有 issue 的旧任务用原编号）
 * - GET /explain/<project>/<任务>/ask/<K-n> → 发问卡附的一屏图解
 * - GET /explain/<project>/intake/<K-n> → 立项卡附的任务说明图（卡还没挂任务，按卡号取；静态段 intake 优先于上面的 :task/:ver）
 * - GET /explain/<project>/intake/<K-n>/<题号> → 立项卡范围题的对比小图（v3，HTML 内联存在 card.questions[].compare_html）
 * 文件路径只从库里取（plan_doc.explain_path / card.payload.explain_path），不拼 URL 里的路径；免令牌（只监听 127.0.0.1）。
 */
export function registerExplainRoutes(app: FastifyInstance, deps: ServiceDeps): void {
  const page = (reply: { code(c: number): { type(t: string): { send(b: string): unknown } } }, code: number, msg: string) =>
    reply.code(code).type("text/html; charset=utf-8").send(`<!doctype html><meta charset="utf-8"><title>图解</title><p>${msg}</p>`);
  const taskWhere = "p.key = $1 and (t.issue_iid::text = $2 or t.code = upper($2))";
  const send = async (reply: Parameters<typeof page>[0] & { type(t: string): { send(b: string): unknown } }, path: string | null | undefined, missing: string) => {
    if (!path) return page(reply, 404, missing);
    try {
      return reply.type("text/html; charset=utf-8").send(await readFile(path, "utf8"));
    } catch {
      return page(reply, 404, "图解文件不见了（数据目录被清理？）");
    }
  };

  app.get<{ Params: { project: string; task: string; ver: string } }>("/explain/:project/:task/:ver", async (req, reply) => {
    const { project, task, ver } = req.params;
    const m = /^v(\d+)$/.exec(ver);
    if (!m) return page(reply, 404, "地址应为 /explain/&lt;项目&gt;/&lt;issue 号&gt;/v&lt;版本&gt;");
    const r = await deps.db.query<{ explain_path: string | null }>(
      `select d.explain_path from plan_doc d join task t on t.id = d.task_id join project p on p.id = t.project_id where ${taskWhere} and d.version = $3`,
      [project, task, Number(m[1])],
    );
    return send(reply, r.rows[0]?.explain_path, `${project}#${task} 方案 ${ver} 没有图解`);
  });

  app.get<{ Params: { project: string; card: string } }>("/explain/:project/intake/:card", async (req, reply) => {
    const { project, card } = req.params;
    const r = await deps.db.query<{ path: string | null }>(
      `select c.payload->>'explain_path' as path from card c join project p on p.id = c.project_id where p.key = $1 and c.type = 'intake' and c.code = upper($2)`,
      [project, card],
    );
    return send(reply, r.rows[0]?.path, `${project} 的立项卡 ${card} 没有说明图`);
  });

  app.get<{ Params: { project: string; card: string; q: string } }>("/explain/:project/intake/:card/:q", async (req, reply) => {
    const { project, card, q } = req.params;
    const r = await deps.db.query<{ html: string | null }>(
      `select (select x->>'compare_html' from jsonb_array_elements(c.questions) x where x->>'id' = $3 limit 1) as html
         from card c join project p on p.id = c.project_id where p.key = $1 and c.type = 'intake' and c.code = upper($2)`,
      [project, card, q],
    );
    const html = r.rows[0]?.html;
    if (!html) return page(reply, 404, `${project} 的立项卡 ${card} 范围题 ${q} 没有对比图`);
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.get<{ Params: { project: string; task: string; card: string } }>("/explain/:project/:task/ask/:card", async (req, reply) => {
    const { project, task, card } = req.params;
    const r = await deps.db.query<{ path: string | null }>(
      `select c.payload->>'explain_path' as path from card c join task t on t.id = c.task_id join project p on p.id = t.project_id where ${taskWhere} and c.code = upper($3)`,
      [project, task, card],
    );
    return send(reply, r.rows[0]?.path, `${project}#${task} 的发问 ${card} 没有图解`);
  });
}
