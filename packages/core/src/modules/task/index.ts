import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { Stage, TaskKind } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { computeNext } from "./next.ts";
import { resolveProject, resolveTask, TaskRow, TIER_LABEL } from "./repo.ts";
import { gridOf, STAGE_LABEL, taskView } from "./view.ts";
import { pendingCards } from "./repo.ts";
import { CARD_TYPE_LABEL } from "./next.ts";

/** 任务：task_list / task_get。 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");

export const taskList = defineTool({
  name: "task_list",
  description: "任务列表：按阶段 / 类型筛，attention=true 只看需要留意（做完未推送 / 卡住 / 可能过期），mine=true 只看我领取过或我建的。每行带八格、等哪张卡、在途轮次与下一步。",
  input: z.object({
    project: Proj,
    stage: z.array(Stage).optional(),
    kind: TaskKind.optional(),
    attention: z.boolean().optional(),
    mine: z.boolean().optional(),
    sessionId: z.string().optional().describe("mine=true 时智能体带自己的会话 id"),
    include_closed: z.boolean().optional().describe("包括完成 / 不做 / 先放着"),
  }),
  readOnly: true,
  http: { method: "GET", path: "/api/tasks" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    const p = await resolveProject(q, i.project);
    const me = ctx.actor.kind === "agent" && i.sessionId ? `agent:${i.sessionId}` : actorText(ctx.actor);
    const r = await q.query(
      `select t.* from task t where t.project_id = $1
         and ($2::text[] is null or t.stage = any($2))
         and ($3::text is null or t.kind = $3)
         and ($4::boolean is not true or exists (select 1 from reminder m where m.task_id = t.id and m.resolved_at is null))
         and ($5::boolean is not true or t.created_by = $6 or exists (select 1 from round r where r.task_id = t.id and r.actor = $6))
         and ($7::boolean is true or $2::text[] is not null or t.stage not in ('done','dropped','shelved'))
       order by t.updated_at desc`,
      [p.id, i.stage ?? null, i.kind ?? null, i.attention ?? null, i.mine ?? null, me, i.include_closed ?? null],
    );
    const rows = [];
    for (const raw of r.rows) {
      const t = TaskRow.parse(raw);
      const pend = await pendingCards(q, t.id);
      const att = (await q.query("select kind from reminder where task_id = $1 and resolved_at is null", [t.id])).rows.map((x) => x.kind as string);
      const act = (await q.query("select n, kind, actor, expires_at from round where task_id = $1 and ended_at is null", [t.id])).rows[0] ?? null;
      const next = await computeNext(q, t);
      rows.push({
        code: t.code, title: t.title, kind: t.kind, tier: t.tier, tier_label: `${TIER_LABEL[t.tier]}档`, stage: t.stage, stage_label: STAGE_LABEL[t.stage], sub_status: t.sub_status,
        grid: gridOf(t, pend).map((g) => ({ key: g.key, state: g.state, gate: g.gate })),
        waiting_cards: pend.map((c) => ({ code: c.code, type_label: CARD_TYPE_LABEL[c.type] })),
        phase: pend.length ? `等你确认${CARD_TYPE_LABEL[pend[0]!.type]} · ${TIER_LABEL[t.tier]}档` : STAGE_LABEL[t.stage],
        attention: att, active_round: act, next, updated_at: t.updated_at,
      });
    }
    rows.sort((a, b) => Number(b.waiting_cards.length > 0) - Number(a.waiting_cards.length > 0) || Number(b.attention.length > 0) - Number(a.attention.length > 0));
    return { data: { tasks: rows, count: rows.length, attention: rows.filter((x) => x.attention.length).length } };
  },
});

export const taskGet = defineTool({
  name: "task_get",
  description: "任务详情：八格状态（人关紫点 / 免）、关口四处、下一步（等谁 + 领取指令 + 依赖提示）、锁定三行、图解摘要与拍板记录、命中规则与缺项、检查项、缺陷复现与根因、轮次。",
  input: z.object({ project: Proj, task: z.string() }),
  readOnly: true,
  http: { method: "GET", path: "/api/tasks/:task" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const view = await taskView(ctx.deps.db, ctx.deps, t);
    return { data: view, next: view.next };
  },
});

export const module = defineModule({ name: "task", owner: "W1", tools: [taskList, taskGet] });
