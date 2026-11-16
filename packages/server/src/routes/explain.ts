import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { ServiceDeps } from "@gix3/core";

/**
 * 图解托管（G7）：GET /explain/<task>/<plan|verify>/v<n>[?project=<key>] → 方案 / 验证设计该版本登记的图解 HTML。
 * 文件路径只从库里取（plan_version / verify_design.explain_path），不拼 URL 里的路径，免令牌（只监听 127.0.0.1）。
 */
export function registerExplainRoutes(app: FastifyInstance, deps: ServiceDeps): void {
  app.get<{ Params: { task: string; kind: string; ver: string }; Querystring: { project?: string } }>("/explain/:task/:kind/:ver", async (req, reply) => {
    const { task, kind, ver } = req.params;
    const m = /^v(\d+)$/.exec(ver);
    const page = (code: number, msg: string) => reply.code(code).type("text/html; charset=utf-8").send(`<!doctype html><meta charset="utf-8"><title>图解</title><p>${msg}</p>`);
    if (!m || (kind !== "plan" && kind !== "verify")) return page(404, "地址应为 /explain/&lt;任务编号&gt;/plan|verify/v&lt;版本&gt;");
    const table = kind === "plan" ? "plan_version" : "verify_design";
    const r = await deps.db.query<{ explain_path: string | null; key: string }>(
      `select v.explain_path, p.key from ${table} v join task t on t.id = v.task_id join project p on p.id = t.project_id
       where t.code = $1 and v.version = $2 and ($3::text is null or p.key = $3)`,
      [task.toUpperCase(), Number(m[1]), req.query.project ?? null],
    );
    if (r.rows.length > 1) return page(409, `${task} 在多个项目里都有，请加 ?project=${r.rows.map((x) => x.key).join(" 或 ")}`);
    const path = r.rows[0]?.explain_path;
    if (!path) return page(404, `${task} ${kind === "plan" ? "方案" : "验证设计"} ${ver} 没有图解`);
    try {
      return reply.type("text/html; charset=utf-8").send(await readFile(path, "utf8"));
    } catch {
      return page(404, "图解文件不见了（数据目录被清理？）");
    }
  });
}
