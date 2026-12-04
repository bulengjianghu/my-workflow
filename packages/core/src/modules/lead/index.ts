import { z } from "zod";
import { allocNo } from "../../db/numbering.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import { Lead } from "../../domain/entities.ts";
import { LeadSourceType, LeadStatus, TaskKind } from "../../domain/enums.ts";
import { cutText, omitKeys, pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { resolveLead, resolveProject, resolveTask, taskRef } from "../task/repo.ts";
import { lockLeads, mergeLeadsIntoTask } from "./merge.ts";
import { mergeNeedsProposal, proposeLeadMerge } from "./propose.ts";
import { similarLeads, similarTasks, type SimilarLead, type SimilarTask } from "./similar.ts";

/**
 * 线索：原话 + 来源，不加工、不查代码；不进待确认。
 * gix#10011：录之前查重（相似的待立项线索 / 进行中任务），线索 = 原话 + 当前结论（lead_amend 改结论、lead_get 看历史），
 * 线索能正式并入进行中的任务（lead_merge）。
 */

const Proj = z.string().optional().describe("项目 key，如 h5player；只登记一个项目时可省");

/**
 * 第三轮 S5：智能体标「已决定做」必须带人的原话（任务 A 的失误：没人说过就标了 decided，立项跳过了立项卡）。
 * 人自己调（界面 / CLI）不用带；旧写法 decided: false / 不带照收。
 */
export function assertDecidedQuote(actor: { kind: string }, i: { decided?: boolean; decided_quote?: string | null }): void {
  if (!i.decided || actor.kind !== "agent" || i.decided_quote?.trim()) return;
  throw new GixError(
    "bad_input",
    "标「已决定做」要带人的原话（decided_quote）",
    "decided: true 时把人在对话里明说要做的那句原样放进 decided_quote；人没明说就别标 decided（立项会照常出卡问人）",
  );
}
const DecidedQuote = z.string().min(1).optional().describe("decided: true 时必带（智能体调用）：人明说要做的那句原话，照抄");

const STATUS_LABEL: Record<string, string> = { pending: "待立项", merged: "已并入", parked: "先放着", withdrawn: "已撤回", rejected: "不做" };

/** L-98：线索被待定的卡占着（判据同 intake_draft / lead_merge 挡人的那一步），看线索时就写明卡号，智能体写草稿前就知道 */
export interface LeadHolder {
  code: string;
  type: "intake" | "back";
  status_label: string;
}
export async function leadHolders(q: Queryable, projectId: string, codes: string[]): Promise<Map<string, LeadHolder>> {
  const out = new Map<string, LeadHolder>();
  if (codes.length === 0) return out;
  const r = await q.query<{ code: string; type: "intake" | "back"; status: string; leads: string[] | null }>(
    `select code, type, status,
            case when type = 'intake' then payload->'draft'->'lead_codes' else payload->'lead'->'leads' end as leads
       from card
      where project_id = $1
        and ((type = 'intake' and status in ('pending','revise') and payload->'draft'->'lead_codes' ?| $2::text[])
          or (type = 'back' and status = 'pending' and payload->'lead'->'leads' ?| $2::text[]))
      order by no`,
    [projectId, codes],
  );
  for (const c of r.rows)
    for (const l of c.leads ?? []) {
      if (!codes.includes(l) || out.has(l)) continue;
      out.set(l, {
        code: c.code,
        type: c.type,
        status_label:
          c.type === "back"
            ? `在回开始门的提案 ${c.code} 里（等人授权并入）`
            : `在立项卡 ${c.code} 里（${c.status === "revise" ? "被退回重写" : "等人确认"}）`,
      });
    }
  return out;
}
const pendingLabel = (h: LeadHolder | undefined) => (h ? `待立项 · ${h.status_label}` : STATUS_LABEL.pending);

export async function insertLead(
  w: WriteScope,
  projectId: string,
  i: { kind: "requirement" | "defect"; text: string; conclusion?: string | null; source_type: z.infer<typeof LeadSourceType>; source_ref?: string | null; decided?: boolean; decided_quote?: string | null },
): Promise<Lead> {
  const { no, code } = await allocNo(w.tx, projectId, "L");
  const r = await w.tx.query(
    `insert into lead(project_id, no, code, kind, text, conclusion, source_type, source_ref, recorder, decided) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
    [projectId, no, code, i.kind, i.text, i.conclusion ?? null, i.source_type, i.source_ref ?? null, actorText(w.actor), i.decided ?? false],
  );
  const lead = Lead.parse(r.rows[0]);
  w.emit({ action: "lead.record", projectId, subjectType: "lead", subjectId: lead.id, payload: { lead: code, kind: i.kind, source_type: i.source_type, decided: lead.decided, ...(lead.decided && i.decided_quote?.trim() ? { decided_quote: i.decided_quote.trim() } : {}) } });
  return lead;
}

const pendingOnly = (l: Lead, what: string) => {
  if (l.status !== "pending")
    throw new GixError(
      "lead_not_pending",
      `${l.code} 状态是「${STATUS_LABEL[l.status]}」，不能${what}`,
      l.status === "merged" ? "已并入任务的线索不再改：新结论 / 新范围另录一条线索再 lead_merge 并进那个任务" : "只有待立项的线索能改",
    );
};

const similarText = (leads: SimilarLead[], tasks: SimilarTask[]) =>
  [...leads.map((l) => `${l.code}（${l.conclusion ?? l.text}）`), ...tasks.map((t) => `${t.ref}「${t.title}」（进行中）`)].join("；");

export const leadRecord = defineTool({
  name: "lead_record",
  description:
    "录一条线索：原话 + 来源，不加工、不查代码（可另带 conclusion 当前结论）。对话里冒出的需求 / 缺陷、会议纪要、客户反馈、审核里范围外的问题都录这里。人明说「就做」时 decided=true（一批线索全部已决定做，立项才不出卡；混批里没决定的照样出卡）。" +
    "录之前 GIX 先查重：本项目相似的待立项线索和进行中的任务列在 similar 里。智能体调用时有相似的就先不记（recorded=false），由你选：同一件事有新结论 → lead_amend 改那条的结论；该并进在做的任务 → lead_merge；确认是新的事 → 带 new: true 再录。人调用照记，也列 similar。",
  input: z.object({
    project: Proj,
    kind: TaskKind.describe("requirement 需求 / defect 缺陷"),
    text: z.string().min(1).describe("原话，照抄不改写"),
    conclusion: z.string().min(1).optional().describe("当前结论（讨论已有结论时写；以后有新结论用 lead_amend 覆盖）"),
    source_type: LeadSourceType.describe("来源：conversation 对话 / meeting 会议 / document 文档 / gitlab_issue / github_issue / customer_feedback 客户反馈 / mr_review 合入请求审核 / during_work 执行中发现"),
    source_ref: z.string().optional().describe("来源链接或会话 id"),
    decided: z.boolean().optional().describe("人已明说要做（一批线索全部已决定做时立项才不出卡）；要同时带 decided_quote"),
    decided_quote: DecidedQuote,
    new: z.boolean().optional().describe("看过 similar、确认是新的一件事：照记（智能体有相似候选时必须带才会记）"),
  }),
  http: { method: "POST", path: "/api/leads" },
  // 瘦身 S3：MCP 只回编号、状态和查重结果，不回显原话（HTTP 不变）
  mcpResult: (d) => ((d as Obj).recorded === false ? d : pickKeys(d as Obj, ["code", "kind", "status", "decided", "recorded", "similar"])),
  async handler(ctx, i) {
    assertDecidedQuote(ctx.actor, i);
    const p = await resolveProject(ctx.deps.db, i.project);
    const probe = `${i.text}\n${i.conclusion ?? ""}`;
    const similar = { leads: await similarLeads(ctx.deps.db, p.id, probe), tasks: await similarTasks(ctx.deps.db, p.id, p.key, probe) };
    const any = similar.leads.length + similar.tasks.length > 0;
    if (any && ctx.actor.kind === "agent" && !i.new) {
      const first = similar.leads[0]?.code ?? null;
      const task = similar.tasks[0]?.ref ?? null;
      return {
        data: { recorded: false, code: null as string | null, similar } as Record<string, unknown>,
        next: {
          text:
            `没记：可能已有 ${similarText(similar.leads, similar.tasks)}。先看是不是同一件事：` +
            `${first ? `同一件事、有新结论 → lead_amend 改 ${first} 的 conclusion；` : ""}` +
            `${task ? `该并进在做的任务 → lead_merge（task: ${task}）；` : ""}` +
            "确认是新的事 → 带 new: true 再调 lead_record",
          waiting_on: "agent",
        },
      };
    }
    const lead = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.record", projectId: p.id, requestId: ctx.requestId }, (w) => insertLead(w, p.id, i));
    return {
      data: { ...lead, recorded: true, similar } as Record<string, unknown>,
      next: {
        text: `已记 ${lead.code}${any ? `（相似的：${similarText(similar.leads, similar.tasks)}，立项时可一起并）` : ""}。要立项时让智能体：在 GIX 上给线索 ${lead.code} 立项`,
        waiting_on: "none",
        command: `在 GIX 上给线索 ${lead.code} 立项`,
      },
    };
  },
});

export const leadAmend = defineTool({
  name: "lead_amend",
  description:
    "改一条待立项线索：讨论有了新结论用 conclusion 覆盖「当前结论」（原话 text 保留，不要把结论写进原话）；也可补充 / 更正原话、改类型、补来源链接、标「已决定做」。" +
    "改前的内容记在线索历史里（lead_get 看）。和另一条线索结论冲突时改结论，不留两条互相矛盾的；已并入任务的线索不能改。",
  input: z.object({
    project: Proj,
    lead: z.string().describe("线索编号 L-n"),
    conclusion: z.string().min(1).optional().describe("当前结论：覆盖旧结论，原话保留"),
    text: z.string().min(1).optional().describe("原话（补充 / 更正原话时才改）"),
    kind: TaskKind.optional(),
    source_ref: z.string().optional(),
    decided: z.boolean().optional(),
    decided_quote: DecidedQuote,
  }),
  // 瘦身 S3：MCP 只回编号和状态，不回显改后的全文（HTTP 不变）
  mcpResult: (d) => pickKeys(d as unknown as Obj, ["code", "kind", "status", "decided", "merged_into", "duplicate_of"]),
  async handler(ctx, i) {
    assertDecidedQuote(ctx.actor, i);
    const lead0 = await resolveLead(ctx.deps.db, i.lead, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.amend", projectId: lead0.project_id, requestId: ctx.requestId }, async (w) => {
      // 锁住线索再复核（出卡也先锁线索），并发下不会出现卡面是旧结论、确认时写进新结论（Codex RV-18c38571 5c95d08f）
      const [lead] = await lockLeads(w, [lead0.id]);
      pendingOnly(lead!, "修改");
      // 在等人确认的立项卡里：卡上是当时的快照，改了会让确认时建的 issue 和卡上看到的不一致（Codex RV-efa4919b 9ea07a47）
      const inCard = (await w.tx.query<{ code: string }>(
        "select code from card where project_id = $1 and type = 'intake' and status = 'pending' and payload->'draft'->'lead_codes' ? $2 limit 1",
        [lead!.project_id, lead!.code],
      )).rows[0];
      if (inCard) throw new GixError("lead_not_pending", `${lead!.code} 在等人确认的立项卡 ${inCard.code} 里，不能改`, `先改线索会让 ${inCard.code} 上的内容过时：等人拍板；或改完后带 card: ${inCard.code} 重写立项草稿（intake_draft）`);
      return amendLocked(w, lead!, i);
    });
    return { data: out, next: { text: `已改 ${out.code}${i.conclusion ? "（当前结论已更新，原话保留；改前内容：lead_get 看历史）" : ""}${out.decided ? "（已决定做：一批全部已决定做时立项才不出卡）" : ""}`, waiting_on: "none" } };
  },
});

async function amendLocked(w: WriteScope, lead: Lead, i: { text?: string; conclusion?: string; kind?: "requirement" | "defect"; source_ref?: string; decided?: boolean; decided_quote?: string }): Promise<Lead> {
  const r = await w.tx.query(
    `update lead set text = coalesce($2, text), kind = coalesce($3, kind), source_ref = coalesce($4, source_ref), decided = coalesce($5, decided), conclusion = coalesce($6, conclusion), updated_at = now()
     where id = $1 returning *`,
    [lead.id, i.text ?? null, i.kind ?? null, i.source_ref ?? null, i.decided ?? null, i.conclusion ?? null],
  );
  w.emit({
    action: "lead.amend",
    projectId: lead.project_id,
    subjectType: "lead",
    subjectId: lead.id,
    payload: {
      lead: lead.code,
      before: { text: lead.text, conclusion: lead.conclusion, kind: lead.kind, source_ref: lead.source_ref, decided: lead.decided },
      changes: { text: i.text, conclusion: i.conclusion, kind: i.kind, source_ref: i.source_ref, decided: i.decided },
      ...(i.decided && i.decided_quote?.trim() ? { decided_quote: i.decided_quote.trim() } : {}),
    },
  });
  return Lead.parse(r.rows[0]);
}

export const leadWithdraw = defineTool({
  name: "lead_withdraw",
  description: "撤回一条待立项线索（必填理由，如「业务已改需求」）。",
  input: z.object({ project: Proj, lead: z.string(), reason: z.string().min(1).describe("撤回理由（必填）") }),
  // 第三轮 S5：MCP 只回编号和状态，不回显原话、结论（HTTP 不变）
  mcpResult: (d) => pickKeys(d as unknown as Obj, ["code", "status"]),
  async handler(ctx, i) {
    const lead0 = await resolveLead(ctx.deps.db, i.lead, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.withdraw", projectId: lead0.project_id, requestId: ctx.requestId }, async (w) => {
      // 锁住线索再复核：不会把刚并入 / 刚出卡的线索改成撤回（Codex RV-4902afc2 b132d6cb）
      const [lead] = (await lockLeads(w, [lead0.id])) as [Lead];
      pendingOnly(lead, "撤回");
      const inCard = (await w.tx.query<{ code: string }>(
        "select code from card where project_id = $1 and type = 'intake' and status in ('pending','revise') and payload->'draft'->'lead_codes' ? $2 limit 1",
        [lead.project_id, lead.code],
      )).rows[0];
      if (inCard) throw new GixError("lead_not_pending", `${lead.code} 在立项卡 ${inCard.code} 里，不能撤回`, `等 ${inCard.code} 拍板，或带 card: ${inCard.code} 重写时去掉它`);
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
  description: "列线索（可按状态、类型、来源筛），带去向（已并入哪个任务；被待定的立项卡 / 回开始门提案占着时 in_card 写卡号）与「可能重复 · 同一件事 N 处来源」标记。",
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
    const holders = await leadHolders(ctx.deps.db, p.id, r.rows.filter((x) => x.status === "pending").map((x) => x.code as string));
    const leads = r.rows.map((x) => ({
      ...Lead.parse(x),
      status_label: x.status === "merged" && x.merged_into_code ? `已并入 ${x.merged_into_code}` : x.status === "pending" ? pendingLabel(holders.get(x.code)) : STATUS_LABEL[x.status],
      in_card: holders.get(x.code) ?? null,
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

/** lead_get 的 MCP 摘要：线索本身照给（原话不截，智能体读线索就是为了它），历史去掉改前 / 改后全文和事件原文 */
export function leadGetSlim(d: Obj): Obj {
  const hist = (d.history as Obj[] | undefined) ?? [];
  return {
    ...pickKeys(d, ["code", "kind", "status", "status_label", "text", "conclusion", "decided", "source_type", "source_ref", "merged_into", "duplicate_of", "withdraw_reason", "in_card"]),
    history: hist.map((h) => ({ at: h.at, by: h.by, label: h.label, ...(h.changes ? { changed: Object.keys(h.changes as Obj).filter((k) => (h.changes as Obj)[k] !== undefined) } : {}) })),
    history_note: "历史只列谁、何时、做了什么；改前改后的全文带 detail: \"full\" 再看",
  };
}

const HISTORY_ACTIONS = ["lead.record", "lead.amend", "lead.mark_duplicate", "lead.withdraw", "lead.merge"];
const HISTORY_LABEL: Record<string, string> = { "lead.record": "录入", "lead.amend": "改写", "lead.mark_duplicate": "标可能重复", "lead.withdraw": "撤回", "lead.merge": "并入任务" };

export const leadGet = defineTool({
  name: "lead_get",
  description: "看一条线索：原话、当前结论、状态 / 去向（被待定的立项卡 / 回开始门提案占着时 in_card 写卡号），以及历史（录入、每次改写的改前内容和改了什么、标重复、并入、撤回，按时间）。",
  input: z.object({ project: Proj, lead: z.string().describe("线索编号 L-n") }),
  readOnly: true,
  http: { method: "GET", path: "/api/leads/:lead" },
  // 第三轮 S5：MCP 默认给原话、当前结论、状态和历史摘要（每条只写谁、何时、做了什么、改了哪几项），不回显每次改前改后的全文；带 detail: "full" 给全量（HTTP 不变）
  mcpResult: (d, raw) => (raw.detail === "full" ? d : leadGetSlim(d as unknown as Obj)),
  async handler(ctx, i) {
    const lead = await resolveLead(ctx.deps.db, i.lead, i.project);
    const into = lead.merged_into ? (await ctx.deps.db.query<{ code: string; key: string }>("select t.code, p.key from task t join project p on p.id = t.project_id where t.id = $1", [lead.merged_into])).rows[0] : null;
    const ev = await ctx.deps.db.query<{ at: string; actor: string; action: string; payload: Record<string, unknown> }>(
      "select at, actor, action, payload from event where subject_type = 'lead' and subject_id = $1 and action = any($2) order by id",
      [lead.id, HISTORY_ACTIONS],
    );
    const history = ev.rows.map((e) => ({ at: e.at, by: e.actor, action: e.action, label: HISTORY_LABEL[e.action] ?? e.action, before: (e.payload.before as Record<string, unknown> | undefined) ?? null, changes: (e.payload.changes as Record<string, unknown> | undefined) ?? null, payload: e.payload }));
    const holder = lead.status === "pending" ? (await leadHolders(ctx.deps.db, lead.project_id, [lead.code])).get(lead.code) : undefined;
    return {
      data: {
        ...lead,
        status_label: lead.status === "merged" && into ? `已并入 ${into.code.startsWith("#") ? into.key + into.code : into.code}` : lead.status === "pending" ? pendingLabel(holder) : STATUS_LABEL[lead.status],
        in_card: holder ?? null,
        history,
      },
      next: holder
        ? { text: `${lead.code} ${holder.status_label}：要立项先 card_get ${holder.code} 看是不是同一件事，是就带 card: ${holder.code} 重写，不要另写一份`, waiting_on: "none" }
        : { text: `${lead.code}：${history.length} 条历史`, waiting_on: "none" },
    };
  },
});

export const leadMerge = defineTool({
  name: "lead_merge",
  description:
    "把待立项线索并入一个进行中的任务（不另立任务）：线索标「已并入」、任务范围「做什么」追加（不给 scope_do 用线索结论或原话首句）、任务页过程时间线留痕、领过这个任务的智能体在 updates 里收到。" +
    "只并进行中的任务（已合入 / 完成 / 不做 / 先放着报 task_closed）；在立项卡里的线索不能并。" +
    "第 17 版 M3：任务已有开工约定（开工了）时，并入等于扩大它的范围——GIX 不直接并，而是在那个任务上发一笔回开始门的提案（③ 范围或内容变了），人授权「并入」后才并；授权前那个任务照原约定做，没答就按原约定合入时提案作废、线索回到待立项。",
  input: z.object({
    project: Proj,
    leads: z.array(z.string()).min(1).describe("要并入的线索 L-n"),
    task: z.string().describe("并进哪个任务：项目#号 / #号"),
    scope_do: z.array(z.string().min(1)).optional().describe("追加到任务范围「做什么」的条目（人话）；不给按线索生成"),
  }),
  http: { method: "POST", path: "/api/leads/merge" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const p = (await ctx.deps.db.query("select * from project where id = $1", [t.project_id])).rows[0] as Parameters<typeof mergeLeadsIntoTask>[1];
    const leads: Lead[] = [];
    for (const c of i.leads) leads.push(await resolveLead(ctx.deps.db, c, p.key));
    // P2：已开工（有开工约定、不在开始门里）的任务——并入要回开始门授权
    if (await mergeNeedsProposal(ctx.deps.db, t)) {
      const ref = taskRef(p.key, t);
      const card = await runWrite(ctx.deps.db, ctx.actor, { action: "back.open", projectId: p.id, requestId: ctx.requestId }, async (w) =>
        proposeLeadMerge(w, ctx.deps, p, t, await lockLeads(w, leads.map((l) => l.id)), { scopeDo: i.scope_do, askedBy: actorText(ctx.actor) }),
      );
      return {
        data: { task: ref, leads: leads.map((l) => l.code), added: [] as string[], scope: t.scope, active_round: null as { n: number; actor: string } | null, back: card.code as string | null, pending_authorization: true } as Record<string, unknown>,
        next: { text: `${ref} 已开工：并入会扩大它的范围，已发回开始门 ${card.code} 等人授权；授权「并入」后线索才并进去，授权前 ${ref} 照原约定做`, waiting_on: "human", command: `gix3 card ${card.code}` },
      };
    }
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "lead.merge", projectId: p.id, requestId: ctx.requestId }, (w) => mergeLeadsIntoTask(w, p, t, leads, i.scope_do));
    return {
      data: { task: out.ref, leads: out.leads, added: out.added, scope: out.task.scope, active_round: out.active_round },
      next: {
        text: `已把 ${out.leads.join("、")} 并入 ${out.ref}，范围追加 ${out.added.length} 条${out.active_round ? `；正在做的 ${out.active_round.actor}（第 ${out.active_round.n} 段）会在新动静里收到` : "；下次领取的人在任务包里看得到"}`,
        waiting_on: out.active_round ? "agent" : "none",
      },
    };
  },
});

export const module = defineModule({ name: "lead", owner: "W1", tools: [leadRecord, leadAmend, leadWithdraw, leadMarkDuplicate, leadList, leadGet, leadMerge] });
