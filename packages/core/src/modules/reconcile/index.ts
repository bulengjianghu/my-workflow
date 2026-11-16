import { z } from "zod";
import { ReminderKind } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { resolveProject } from "../task/repo.ts";
import { reconcileAll } from "./service.ts";

/** 在途对账：定时生成提醒（G10）（W3）。定时由 server/src/jobs/reconcile.ts 挂；这里给手动触发与查看。 */

export const reconcileRun = defineTool({
  name: "reconcile_run",
  description: "立刻跑一次在途对账：同步合入请求状态，生成 / 关闭提醒（做完未推送、卡住、可能过期、绕过合入门）。定时任务默认每 30 分钟跑；绕过核对每天一次（force_bypass 立刻跑）。",
  input: z.object({ project: z.string().optional(), force_bypass: z.boolean().optional() }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/reconcile/run" },
  async handler(ctx, i) {
    const out = await reconcileAll(ctx.deps, ctx.deps.config.reconcile ?? {}, { project: i.project, forceBypass: i.force_bypass });
    const open = out.reduce((n, p) => n + p.open.length, 0);
    return { data: { projects: out }, next: { text: open ? `需要留意 ${open} 项（task_list attention=true 看）` : "没有需要留意的", waiting_on: open ? "human" : "none" } };
  },
});

export const reminderList = defineTool({
  name: "reminder_list",
  description: "在途提醒（需要留意）：做完未推送 / 卡住 / 可能过期 / 绕过合入门。默认只看没关闭的。",
  input: z.object({ project: z.string().optional(), kind: ReminderKind.optional(), include_resolved: z.boolean().optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/reminders" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const r = await ctx.deps.db.query(
      `select m.kind, m.dedupe_key, m.detail, m.first_seen, m.last_seen, m.resolved_at, t.code as task, c.code as card
         from reminder m left join task t on t.id = m.task_id left join card c on c.id = m.card_id
        where m.project_id = $1 and ($2::text is null or m.kind = $2) and ($3::boolean is true or m.resolved_at is null)
        order by m.first_seen desc`,
      [p.id, i.kind ?? null, i.include_resolved ?? null],
    );
    return { data: { reminders: r.rows, count: r.rows.length } };
  },
});

export const module = defineModule({ name: "reconcile", owner: "W3", tools: [reconcileRun, reminderList] });
