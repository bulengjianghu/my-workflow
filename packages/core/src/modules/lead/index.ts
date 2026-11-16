import { z } from "zod";
import { allocNo } from "../../db/numbering.ts";
import { actorText } from "../../domain/actor.ts";
import { Lead } from "../../domain/entities.ts";
import { LeadSourceType, LeadStatus, TaskKind } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { resolveLead, resolveProject } from "../task/repo.ts";

/** 线索：只记原文 + 来源，不加工、不查代码；不进待确认。 */

const Proj = z.string().optional().describe("项目 key，如 h5player；只登记一个项目时可省");

const STATUS_LABEL: Record<string, string> = { pending: "待立项", merged: "已并入", parked: "先放着", withdrawn: "已撤回", rejected: "不做" };

export async function insertLead(
  w: WriteScope,
  projectId: string,
  i: { kind: "requirement" | "defect"; text: string; source_type: z.infer<typeof LeadSourceType>; source_ref?: string | null; decided?: boolean },
): Promise<Lead> {
  const { no, code } = await allocNo(w.tx, projectId, "L");
  const r = await w.tx.query(
    `insert into lead(project_id, no, code, kind, text, source_type, source_ref, recorder, decided) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [projectId, no, code, i.kind, i.text, i.source_type, i.source_ref ?? null, actorText(w.actor), i.decided ?? false],
  );
  const lead = Lead.parse(r.rows[0]);
  w.emit({ action: "lead.record", projectId, subjectType: "lead", subjectId: lead.id, payload: { lead: code, kind: i.kind, source_type: i.source_type, decided: lead.decided } });
  return lead;
}

const pendingOnly = (l: Lead, what: string) => {
  if (l.status !== "pending") throw new GixError("lead_not_pending", `${l.code} 状态是「${STATUS_LABEL[l.status]}」，不能${what}`, "只有待立项的线索能改；已并入的去改任务");
};

export const leadRecord = defineTool({
  name: "lead_record",
  description:
    "录一条线索：原文 + 来源，不加工、不查代码。对话里冒出的需求 / 缺陷、会议纪要、客户反馈、审核里范围外的问题都录这里。人明说「就做」时 decided=true（以后立项卡跳过）。",
  input: z.object({
    project: Proj,
    kind: TaskKind.describe("requirement 需求 / defect 缺陷"),
    text: z.string().min(1).describe("原文，照抄不改写"),
    source_type: LeadSourceType.describe("来源：conversation 对话 / meeting 会议 / document 文档 / gitlab_issue / customer_feedback 客户反馈 / mr_review 合入请求审核 / during_work 执行中发现"),
    source_ref: z.string().optional().describe("来源链接或会话 id"),
    decided: z.boolean().optional().describe("人已明说要做（立项时跳过立项卡）"),
  }),
  http: { method: "POST", path: "/api/leads" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const lead = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.record", projectId: p.id, requestId: ctx.requestId }, (w) => insertLead(w, p.id, i));
    return {
      data: lead,
      next: { text: `已记 ${lead.code}。要立项时让智能体：在 GIX 上给线索 ${lead.code} 立项`, waiting_on: "none", command: `在 GIX 上给线索 ${lead.code} 立项` },
    };
  },
});

export const leadAmend = defineTool({
  name: "lead_amend",
  description: "改一条待立项线索（讨论中补充 / 更正原文、改类型、补来源链接、标「已决定做」）。",
  input: z.object({
    project: Proj,
    lead: z.string().describe("线索编号 L-n"),
    text: z.string().min(1).optional(),
    kind: TaskKind.optional(),
    source_ref: z.string().optional(),
    decided: z.boolean().optional(),
  }),
  async handler(ctx, i) {
    const lead = await resolveLead(ctx.deps.db, i.lead, i.project);
    pendingOnly(lead, "修改");
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.amend", projectId: lead.project_id, requestId: ctx.requestId }, async (w) => {
      const r = await w.tx.query(
        `update lead set text = coalesce($2, text), kind = coalesce($3, kind), source_ref = coalesce($4, source_ref), decided = coalesce($5, decided), updated_at = now()
         where id = $1 returning *`,
        [lead.id, i.text ?? null, i.kind ?? null, i.source_ref ?? null, i.decided ?? null],
      );
      w.emit({ action: "lead.amend", projectId: lead.project_id, subjectType: "lead", subjectId: lead.id, payload: { lead: lead.code, before: { text: lead.text, kind: lead.kind, decided: lead.decided }, changes: { text: i.text, kind: i.kind, source_ref: i.source_ref, decided: i.decided } } });
      return Lead.parse(r.rows[0]);
    });
    return { data: out, next: { text: `已改 ${out.code}${out.decided ? "（已决定做：立项时跳过立项卡）" : ""}`, waiting_on: "none" } };
  },
});

export const leadWithdraw = defineTool({
  name: "lead_withdraw",
  description: "撤回一条待立项线索（必填理由，如「业务已改需求」）。",
  input: z.object({ project: Proj, lead: z.string(), reason: z.string().min(1).describe("撤回理由（必填）") }),
  async handler(ctx, i) {
    const lead = await resolveLead(ctx.deps.db, i.lead, i.project);
    pendingOnly(lead, "撤回");
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.withdraw", projectId: lead.project_id, requestId: ctx.requestId }, async (w) => {
      const r = await w.tx.query("update lead set status = 'withdrawn', withdraw_reason = $2, updated_at = now() where id = $1 returning *", [lead.id, i.reason]);
      w.emit({ action: "lead.withdraw", projectId: lead.project_id, subjectType: "lead", subjectId: lead.id, payload: { lead: lead.code, reason: i.reason } });
      return Lead.parse(r.rows[0]);
    });
    return { data: out, next: { text: `已撤回 ${out.code}`, waiting_on: "none" } };
  },
});

export const leadMarkDuplicate = defineTool({
  name: "lead_mark_duplicate",
  description: "把一条线索标为另一条的重复（轻标记「可能重复」；不改状态，立项时一起并入）。",
  input: z.object({ project: Proj, lead: z.string(), of: z.string().describe("与哪条重复（L-n）") }),
  async handler(ctx, i) {
    const lead = await resolveLead(ctx.deps.db, i.lead, i.project);
    const of = await resolveLead(ctx.deps.db, i.of, i.project);
    if (lead.id === of.id || lead.project_id !== of.project_id) throw new GixError("bad_input", "不能标为自己或别的项目线索的重复", "of 填同项目的另一条线索");
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.mark_duplicate", projectId: lead.project_id, requestId: ctx.requestId }, async (w) => {
      const r = await w.tx.query("update lead set duplicate_of = $2, updated_at = now() where id = $1 returning *", [lead.id, of.id]);
      w.emit({ action: "lead.mark_duplicate", projectId: lead.project_id, subjectType: "lead", subjectId: lead.id, payload: { lead: lead.code, of: of.code } });
      return Lead.parse(r.rows[0]);
    });
    return { data: out, next: { text: `已标 ${lead.code} 可能重复 ${of.code}；立项时一起并入`, waiting_on: "none", command: `在 GIX 上给线索 ${of.code}、${lead.code} 立项` } };
  },
});

export const leadList = defineTool({
  name: "lead_list",
  description: "列线索（可按状态、类型、来源筛），带去向（已并入哪个任务）与「可能重复 · 同一件事 N 处来源」标记。",
  input: z.object({ project: Proj, status: z.array(LeadStatus).optional(), kind: TaskKind.optional(), source_type: z.array(LeadSourceType).optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/leads" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const r = await ctx.deps.db.query(
      `select l.*, t.code as merged_into_code, d.code as duplicate_of_code,
              (select count(*)::int from lead x where x.duplicate_of = l.id) as duplicated_by,
              (select count(*)::int from task_lead tl where tl.task_id = l.merged_into) as same_task_sources
       from lead l left join task t on t.id = l.merged_into left join lead d on d.id = l.duplicate_of
       where l.project_id = $1 and ($2::text[] is null or l.status = any($2)) and ($3::text is null or l.kind = $3)
         and ($4::text[] is null or l.source_type = any($4))
       order by l.no desc`,
      [p.id, i.status ?? null, i.kind ?? null, i.source_type ?? null],
    );
    const leads = r.rows.map((x) => ({
      ...Lead.parse(x),
      status_label: x.status === "merged" && x.merged_into_code ? `已并入 ${x.merged_into_code}` : STATUS_LABEL[x.status],
      merged_into_code: x.merged_into_code as string | null,
      duplicate_of_code: x.duplicate_of_code as string | null,
      marks: [
        ...(x.duplicate_of_code ? [`可能重复 ${x.duplicate_of_code}`] : []),
        ...(x.same_task_sources > 1 ? [`同一件事 ${x.same_task_sources} 处来源`] : []),
      ],
    }));
    const counts: Record<string, number> = {};
    for (const l of leads) counts[l.status] = (counts[l.status] ?? 0) + 1;
    return { data: { leads, counts } };
  },
});

export const module = defineModule({ name: "lead", owner: "W1", tools: [leadRecord, leadAmend, leadWithdraw, leadMarkDuplicate, leadList] });
