import type { Queryable } from "../../db/pool.ts";

/**
 * 过程时间线（第 17 版放行门「时间线从统一的事件来源生成」；P3-D11 留下的尾巴；决策 P4-D*）。
 *
 * 人和门上发生的事——开始门确认 / 退回重写 / 撤销确认、回开始门发起 / 授权 / 作废、旧发问卡作废、追问 / 回复、打回 / 撤销打回、
 * 合入、对话里等人 / 继续、免审、状态改动（叫停 / 不做 / 先放着）、线索并入、自建留着、本机 runner——
 * 一律从 event 表（只追加、禁止改删）按写入顺序生成：一条事件一个节点，事件没有就不出现。
 * 细节（谁、改了几条、打回了哪一处）从事件 payload 读；payload 不够的老事件按同一个键回查那一条记录补齐，不另起节点。
 * 时间：payload 带业务时间（at / merged_at）用它，否则用记录里的时间，最后才用事件写入时间——测试里的可控时钟与库时间不一致时也排得对。
 *
 * 智能体干活的记录（节点 milestone、方案各版、开始档案各版、审核轮次、门判、旧发问卡的问答）仍按它们自己的只追加表给出，由调用方传进来一起排序。
 */

export type TimelineItem = { at: string; kind: string; text: string; [k: string]: unknown };

/** 时间线从 event 表读的动作 */
export const TIMELINE_ACTIONS = [
  "start.confirm", "start.revoke", "card.decide", "card.void",
  "back.open", "back.authorize", "back.void",
  "question.ask", "question.reply", "review.reject", "review.reject_withdraw",
  "mr.merged", "chat.wait", "review.skip",
  "task.status", "task.scope_append", "task.self_made_ack",
  "check.run_set", "runner.run", "runner.consent_ask",
] as const;

const RUN_OUTCOME: Record<string, string> = { pass: "通过", fail: "未通过", env_error: "环境异常", incomplete: "证据不完整" };
const STATUS_TEXT: Record<string, string> = { dropped: "不做", shelved: "先放着", open: "改回进行中" };

type Ev = { id: string; at: string | Date; actor: string; action: string; subject_id: string | null; payload: Record<string, unknown> };

const iso = (x: unknown): string | null => (x == null || x === "" ? null : x instanceof Date ? x.toISOString() : new Date(String(x)).toISOString());

export interface TimelineRefs {
  contractHistory: Array<{ seq: number; kind: string; card: string | null; by: string; at: string; doc_version: number | null; revised: number; reason: string | null }>;
  backs: Array<{ code: string; title: string; case_label: string; asked_at: string; asked_by: string; answer: { option: string; label: string | null; by: string | null; at: string | null } | null; void: { at: string | null; why: string | null } | null }>;
  chatHistory: Array<{ session_id: string; from: string; to: string | null; question: { text: string; quoted: boolean } | null; answer: { text: string; quoted: boolean } | null; who: string | null; executor: string | null; session: string | null }>;
  voidAsks: Array<{ code: string; voided_at: string | null; why: string | null; replaced_by: string | null }>;
  rejects: Array<{ id: string; scope: string; reason: string; text: string; anchor: { kind?: string; ref?: string; what?: string } | null; consequence: string | null; mr_iid: number | null; at: string; by: string; withdrawn: { at: string; by: string; note: string | null } | null }>;
  questions: Array<{ code: string; at: string; by: string; anchor: unknown }>;
}

/** 从 event 表生成人和门上的时间线节点（按事件写入顺序；调用方再和干活记录一起按时间排） */
export async function eventTimeline(q: Queryable, taskId: string, refs: TimelineRefs): Promise<TimelineItem[]> {
  const evs = (
    await q.query<Ev>(
      `select id::text, at, actor, action, subject_id, payload from event
        where ((subject_type = 'task' and subject_id = $1) or payload->>'task_id' = $1) and action = any($2::text[])
        order by id`,
      [taskId, [...TIMELINE_ACTIONS]],
    )
  ).rows;
  const out: TimelineItem[] = [];
  const hist = new Map(refs.contractHistory.map((h) => [h.seq, h]));
  const backOf = new Map(refs.backs.map((b) => [b.code, b]));
  const voidAsk = new Map(refs.voidAsks.map((a) => [a.code, a]));
  const rejOf = new Map(refs.rejects.map((r) => [r.id, r]));
  // 对话里等人：同一会话的第 k 次 wait / resume 事件 ↔ 第 k 次等人（两边都只追加、同序）
  const chatBy = new Map<string, TimelineRefs["chatHistory"]>();
  for (const h of refs.chatHistory) chatBy.set(h.session_id, [...(chatBy.get(h.session_id) ?? []), h]);
  const waitN = new Map<string, number>();
  const resumeN = new Map<string, number>();

  for (const e of evs) {
    const p = e.payload ?? {};
    const evAt = iso(e.at)!;
    const at = (x?: unknown) => iso(p.at) ?? iso(x) ?? evAt;
    switch (e.action) {
      case "start.confirm": {
        const h = hist.get(Number(p.seq));
        const card = (p.card as string | undefined) ?? h?.card ?? null;
        const revised = Number(p.revised ?? h?.revised ?? 0);
        const dv = p.doc_version ?? h?.doc_version;
        out.push({ at: at(h?.at), kind: "start_confirm", by: h?.by ?? e.actor, card, event: e.id, text: `开始门确认${card ? ` ${card}` : ""}${revised ? `（按修订，改了 ${revised} 条）` : ""}：成为开工约定 v${dv}` });
        break;
      }
      case "start.revoke": {
        const h = hist.get(Number(p.seq));
        const reason = (p.reason as string | undefined) ?? h?.reason ?? null;
        out.push({ at: at(h?.at), kind: "start_revoke", by: h?.by ?? e.actor, card: (p.card as string | null) ?? h?.card ?? null, new_card: p.new_card ?? null, event: e.id, text: `撤销开工约定的确认${reason ? `：${reason}` : ""}` });
        break;
      }
      case "card.decide": {
        // 开始门卡被整张退回重写（S5）；其它卡的拍板由各自的专门事件记
        if (p.type === "start" && p.decision === "revise")
          out.push({ at: at(p.decided_at), kind: "start_revise", by: e.actor, card: p.card, event: e.id, text: `开始门 ${p.card} 整张退回重写${p.decide_reason ? `：${p.decide_reason}` : ""}` });
        break;
      }
      case "card.void": {
        const a = voidAsk.get(String(p.card));
        if (!a || p.type === "back") break; // 回开始门的作废由 back.void 记
        out.push({ at: at(a.voided_at), kind: "ask_void", card: p.card, replaced_by: (p.replaced_by as string | undefined) ?? a.replaced_by, event: e.id, text: p.why ? `${p.card} 作废：${p.why}` : `${p.card} 作废` });
        break;
      }
      case "back.open": {
        const b = backOf.get(String(p.card));
        out.push({ at: at(b?.asked_at), kind: "back_open", card: p.card, by: b?.asked_by ?? e.actor, event: e.id, text: `回开始门（${b?.case_label ?? p.case ?? ""}）：${(p.title as string | undefined) ?? b?.title ?? ""}` });
        break;
      }
      case "back.authorize": {
        const b = backOf.get(String(p.card));
        const label = (p.label as string | null | undefined) ?? b?.answer?.label ?? "";
        out.push({ at: at(b?.answer?.at), kind: "back_authorize", card: p.card, option: p.option, by: b?.answer?.by || e.actor, event: e.id, text: `你授权了 ${p.card}：选 ${p.option}「${label}」` });
        break;
      }
      case "back.void": {
        const b = backOf.get(String(p.card));
        const why = (p.why as string | undefined) ?? b?.void?.why ?? null;
        out.push({ at: at(b?.void?.at), kind: "back_void", card: p.card, event: e.id, text: `${p.card} 已作废${why ? `：${why}` : ""}` });
        break;
      }
      case "question.ask": {
        out.push({ at: at(), kind: "human_question", text: String(p.text ?? ""), question: p.question, anchor: p.anchor ?? null, by: e.actor, event: e.id });
        break;
      }
      case "question.reply": {
        out.push({ at: at(), kind: "question_reply", text: String(p.text ?? ""), question: p.question, refs: (p.refs as string[] | undefined) ?? [], again: !!p.again, by: e.actor, event: e.id });
        break;
      }
      case "review.reject": {
        const r = rejOf.get(String(e.subject_id ?? ""));
        const anchor = (p.anchor as TimelineRefs["rejects"][number]["anchor"]) ?? r?.anchor ?? null;
        const what = anchor?.what ?? anchor?.ref ?? null;
        const scope = String(p.scope ?? r?.scope ?? "whole");
        out.push({
          at: at(r?.at), kind: "reject", reason: p.reason ?? r?.reason, scope, anchor, consequence: p.consequence ?? r?.consequence ?? null, mr_iid: p.mr_iid ?? r?.mr_iid ?? null, by: r?.by ?? e.actor, id: r?.id ?? null, event: e.id,
          text: scope === "part" ? `打回这一处「${what ?? ""}」：${p.text ?? r?.text ?? ""}` : `整单打回（${p.reason ?? r?.reason ?? ""}）：${p.text ?? r?.text ?? ""}`,
        });
        break;
      }
      case "review.reject_withdraw": {
        const anchor = (p.anchor as TimelineRefs["rejects"][number]["anchor"]) ?? null;
        const r = rejOf.get(String(e.subject_id ?? ""));
        const what = anchor?.what ?? anchor?.ref ?? null;
        out.push({ at: at(r?.withdrawn?.at), kind: "reject_withdraw", scope: p.scope, by: r?.withdrawn?.by ?? e.actor, id: r?.id ?? null, event: e.id, text: p.scope === "part" ? `撤销打回「${what ?? ""}」` : "撤销整单打回" });
        break;
      }
      case "mr.merged": {
        out.push({ at: at(p.merged_at), kind: "merge", text: `合入 !${p.mr_iid}`, mr_iid: p.mr_iid, by: e.actor, event: e.id });
        break;
      }
      case "chat.wait": {
        const sid = String(p.session_id ?? "");
        const rec = (p.recorded as string[] | undefined) ?? [];
        const list = chatBy.get(sid) ?? [];
        if (rec.includes("wait")) {
          const k = waitN.get(sid) ?? 0;
          waitN.set(sid, k + 1);
          const h = list[k];
          const qn = (p.question as string | undefined) ? { text: String(p.question), quoted: !!p.quoted } : (h?.question ?? null);
          out.push({ at: at(h?.from), kind: "chat_wait", text: `停在对话里等人回答${qn ? `：${qn.text}` : ""}`, quoted: qn?.quoted ?? null, session_id: sid, who: h?.who ?? null, executor: h?.executor ?? null, session: h?.session ?? null, event: e.id });
        }
        if (rec.includes("resume")) {
          const k = resumeN.get(sid) ?? 0;
          resumeN.set(sid, k + 1);
          const h = list.filter((x) => x.to)[k];
          const ans = (p.answer as string | undefined) ? { text: String(p.answer), quoted: !!p.quoted } : (h?.answer ?? null);
          out.push({ at: at(h?.to), kind: "chat_resume", text: `已继续${ans ? `：${ans.text}` : ""}`, quoted: ans?.quoted ?? null, session_id: sid, event: e.id });
        }
        break;
      }
      case "review.skip": {
        out.push({ at: at(), kind: "review_skip", text: `智能体判断任务很简单，免了换模型审核：${p.reason ?? ""}`, by: e.actor, event: e.id });
        break;
      }
      case "task.status": {
        const to = String(p.to ?? "");
        if (!["dropped", "shelved", "open"].includes(to)) break;
        const label = to === "dropped" && /叫停/.test(String(p.reason ?? "")) ? "叫停" : (STATUS_TEXT[to] ?? to);
        out.push({ at: at(), kind: "status", text: `${label}：${p.reason ?? ""}`, to, by: e.actor, event: e.id });
        break;
      }
      case "task.scope_append": {
        const leads = (p.leads as string[] | undefined) ?? [];
        out.push({ at: at(), kind: "scope_append", text: `并入线索 ${leads.join("、")}，范围追加：${((p.added as string[] | undefined) ?? []).join("；")}`, leads, added: p.added, by: e.actor, event: e.id });
        break;
      }
      case "task.self_made_ack": {
        if (p.decision && p.decision !== "keep") break;
        out.push({ at: at(), kind: "self_made_ack", text: "智能体自建的任务：人看过，留着", by: e.actor, event: e.id });
        break;
      }
      case "check.run_set": {
        const run = p.run as { commands?: string[] } | null;
        out.push({ at: at(), kind: "check_run_set", text: run ? `${p.check} 执行命令${p.from ? "改为" : "登记为"}：${(run.commands ?? []).join(" && ")}` : `${p.check} 去掉了执行命令`, check: p.check, run, by: e.actor, event: e.id });
        break;
      }
      case "runner.consent_ask": {
        out.push({ at: at(), kind: "runner_consent", text: `${p.check} 的命令有副作用（${(p.side_effects as string[] | undefined)?.join("、") ?? ""}），发问 ${p.card} 等人同意`, check: p.check, card: p.card, event: e.id });
        break;
      }
      case "runner.run": {
        out.push({ at: at(), kind: "runner_run", text: `本机 runner ${p.run} 跑 ${p.check} @ ${String(p.commit).slice(0, 8)}：${RUN_OUTCOME[String(p.outcome)] ?? p.outcome}（${p.reason}）`, check: p.check, run: p.run, outcome: p.outcome, evidence_id: p.evidence_id, head_unverified: !!p.head_note, event: e.id });
        break;
      }
    }
  }
  return out;
}

/** 合并干活记录与事件节点：按时间排，时间相同保持各自原来的先后（干活记录在前、事件按写入顺序） */
export function mergeTimeline(work: TimelineItem[], events: TimelineItem[]): TimelineItem[] {
  const all = [...work.map((x, i) => ({ x, i })), ...events.map((x, i) => ({ x, i: work.length + i }))];
  all.sort((a, b) => Date.parse(a.x.at) - Date.parse(b.x.at) || a.i - b.i);
  return all.map((a) => a.x);
}
