import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { defineModule, defineTool } from "../../tools/define.ts";

/** 我关心的新动静：我领过 / 我建的任务上，别人做的事（发问被回答、卡被确认 / 驳回 / 作废、事实变化、证据取到、合入门、提醒）。读 event 表。 */

const WATCH = ["card.create", "card.decide", "card.void", "task.status", "task.create", "round.expire", "milestone.add", "plan.submit", "checks.upsert", "check.rule_added"];
const PREFIX = ["evidence.", "gate.", "reminder.", "verdict.", "review.", "release.", "trace."];

const DECISION_LABEL: Record<string, string> = { confirm: "已确认", revise: "要改", shelve: "先放着", reject: "不做 / 驳回" };
const STATUS_LABEL: Record<string, string> = { open: "进行中", merged: "已合入", done: "完成", dropped: "不做", shelved: "先放着" };

function textOf(e: { action: string; payload: Record<string, unknown>; actor: string; task: string | null }): string {
  const p = e.payload;
  switch (e.action) {
    case "card.decide":
      if (p.type === "ask") return `${e.task ?? ""} 发问 ${p.card} 已回答（${e.actor}）：${p.quote ?? p.text ?? JSON.stringify(p.answers)}`;
      return `${p.card} ${DECISION_LABEL[String(p.decision)] ?? p.decision}（${e.actor}${p.decide_reason ? ` · ${p.decide_reason}` : ""}）`;
    case "card.create":
      return `${e.task ?? ""} 出了新卡 ${p.card}`;
    case "card.void":
      return `${p.card} 作废：${p.why}`;
    case "task.status":
      return `${e.task ?? ""} ${STATUS_LABEL[String(p.from)] ?? p.from} → ${STATUS_LABEL[String(p.to)] ?? p.to}（${p.reason}）`;
    case "round.expire":
      return `${e.task ?? ""} 第 ${p.n} 段到期`;
    case "milestone.add":
      return `${e.task ?? ""} 节点「${p.name}」`;
    default:
      return `${e.task ?? ""} ${e.action}`;
  }
}

export const updates = defineTool({
  name: "updates",
  description: "我关心的新动静：我领取过 / 我建的任务（和线索）上别人做的事——发问被回答（原话）、卡被确认 / 驳回、任务事实变化、节点、证据取到、合入门结果、提醒。带 since（上次返回的 cursor）只取更新的。",
  input: z.object({
    project: z.string().optional(),
    sessionId: z.string().optional().describe("智能体带自己的会话 id"),
    since: z.string().regex(/^\d+$/).optional().describe("上次返回的 cursor（event id）"),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  readOnly: true,
  async handler(ctx, i) {
    const me = ctx.actor.kind === "agent" && i.sessionId ? `agent:${i.sessionId}` : actorText(ctx.actor);
    const r = await ctx.deps.db.query(
      `with mine as (
         select t.id::text as id from task t where t.created_by = $1
         union select r.task_id::text from round r where r.actor = $1 and r.task_id is not null
         union select c.task_id::text from card c where c.created_by = $1 and c.task_id is not null
         union select l.merged_into::text from lead l where l.recorder = $1 and l.merged_into is not null
       )
       select e.id, e.at, e.actor, e.action, e.subject_type, e.subject_id, e.payload, t.code as task
       from event e
       left join task t on t.id::text = coalesce(e.payload->>'task_id', case when e.subject_type = 'task' then e.subject_id end)
       left join project p on p.id = e.project_id
       where e.actor <> $1 and ($2::bigint is null or e.id > $2::bigint) and ($4::text is null or p.key = $4)
         and (e.action = any($5) or e.action like any($6))
         and (t.id::text in (select id from mine)
              or (e.subject_type = 'check' and exists (select 1 from "check" c where c.id::text = e.subject_id and c.task_id::text in (select id from mine))))
       order by e.id desc limit $3`,
      [me, i.since ?? null, i.limit, i.project ?? null, WATCH, PREFIX.map((x) => `${x}%`)],
    );
    const events = r.rows.reverse().map((e) => ({ id: e.id, at: e.at, actor: e.actor, action: e.action, task: e.task, text: textOf(e), payload: e.payload }));
    const cursor: string = events.length
      ? String(events[events.length - 1]!.id)
      : (i.since ?? (await ctx.deps.db.query<{ m: string }>("select coalesce(max(id), 0)::text as m from event")).rows[0]!.m);
    return { data: { me, events, cursor } };
  },
});

export const module = defineModule({ name: "updates", owner: "W1", tools: [updates] });
