import { z } from "zod";
import { CardStatus, CardType, DecideVia, AskMode } from "../../domain/enums.ts";
import type { Queryable } from "../../db/pool.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { roundActor } from "../round/service.ts";
import { CARD_TYPE_LABEL, computeNext } from "../task/next.ts";
import { projectById, resolveCard, resolveTask, taskById, taskRef, type CardRow } from "../task/repo.ts";
import { taskStateOf } from "../task/state.ts";
import { resolveExplain } from "../plan/explain.ts";
import { intentCounts, type StoredIntent } from "../plan/start.ts";
import { normalizeIntent } from "../plan/intent-lint.ts";
import { AskOption, AskReversible, askTemplateHint, createAsk, type OptionNote } from "./ask.ts";
import { checkDecideCaller, decideCard } from "./decide.ts";

/**
 * 卡（K1）：card_list / card_get / card_decide / ask_human。
 * 「等你」排序（原型第 4 版 Z2）：发问 · 停着等 → 发问 · 先按建议做 → 立项 → 审批 / 绕过；同类按等待时长。
 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省（卡号全局唯一时也可省）");

/** 排序键：数字越小越靠前 */
export function waitRank(c: Pick<CardRow, "type" | "payload">): number {
  if (c.type === "ask") return c.payload.mode === "proceeding" ? 3 : 1;
  if (c.type === "intake") return 4;
  return 5;
}

export function intakeBlocks(payload: Record<string, unknown>) {
  const leads = (payload.leads as Array<Record<string, unknown>> | undefined) ?? [];
  const draft = (payload.draft as { depends_on?: string[] } | undefined) ?? {};
  const authorize = (payload.authorize as Record<string, unknown> | undefined) ?? {
    leads: leads.map((l) => ({ code: l.code, kind: l.kind, text: l.text, source_type: l.source_type, decided: null })),
    priority: payload.priority ?? null,
    severity: payload.severity ?? null,
    depends_on: draft.depends_on ?? [],
  };
  // 任务模型：旧数据兼容（「智能体定」→ agent），按归一后的结果重算推断 / 智能体定的 / 待补到行条数（IQ-D1）
  const pi = (payload.intent as (StoredIntent & Record<string, unknown>) | null | undefined) ?? null;
  const intent = pi && Array.isArray(pi.statements) ? { ...normalizeIntent(pi), ...intentCounts(pi), lint: pi.lint ?? null } : pi;
  return { authorize, intent };
}

async function cardView(q: Queryable, c: CardRow, now: Date) {
  const t = c.task_id ? await taskById(q, c.task_id) : null;
  const p = await projectById(q, c.project_id);
  const ask = c.type === "ask";
  const q0 = c.questions[0];
  return {
    code: c.code,
    type: c.type,
    type_label: CARD_TYPE_LABEL[c.type],
    status: c.status,
    reason: c.reason,
    reason_text: c.reason_text,
    title: c.title,
    project: p.key,
    task: t ? { ref: taskRef(p.key, t), code: t.code, title: t.title, kind: t.kind, ...(await taskStateOf(q, t)) } : null,
    /** 发问卡：blocking 智能体停着等 / proceeding 智能体先按建议做；其余卡 null */
    mode: ask ? ((c.payload.mode as string | undefined) ?? "blocking") : null,
    wait_rank: waitRank(c),
    ask: ask
      ? {
          question: q0?.text ?? c.title,
          context: (c.payload.context as string | null) ?? null,
          /** 选项带业务说明（effect 业务上会看到什么 / change_cost 以后改的代价）；旧卡没有就是 null */
          options: (q0?.options ?? []).map((o) => {
            const n = ((c.payload.option_notes as Record<string, OptionNote> | undefined) ?? {})[o.id];
            return { ...o, effect: n?.effect ?? null, change_cost: n?.change_cost ?? null };
          }),
          /** 能否回退（卡级）；旧卡 null */
          reversible: (c.payload.reversible as AskReversible | null | undefined) ?? null,
          suggestion: q0?.suggestion ?? null,
          why_human: (c.payload.why_human as string | null) ?? null,
          before_mr: (c.payload.before_mr as boolean | undefined) ?? null,
          legacy_type: (c.payload.legacy_type as string | undefined) ?? null,
        }
      : null,
    /** 立项卡第一层两块（开始门 S3）：authorize 要不要做 + 轻重缓急；intent 任务模型（没带为 null）。旧卡从 payload 里补 authorize */
    intake: c.type === "intake" ? intakeBlocks(c.payload) : null,
    explain_url: c.explain_url,
    questions: c.questions,
    missing_by_rule: c.missing_by_rule,
    payload: c.payload,
    created_at: c.created_at,
    waited_minutes: Math.max(0, Math.round(((c.decided_at ? Date.parse(c.decided_at) : now.getTime()) - Date.parse(c.created_at)) / 60000)),
    decided:
      c.status === "pending"
        ? null
        : {
            answers: c.answers,
            answer_label: q0 && c.answers?.[q0.id] ? (q0.options.find((o) => o.id === c.answers![q0.id])?.label ?? null) : null,
            text: (c.answers?._text as string | undefined) ?? null,
            by: c.decided_by,
            at: c.decided_at,
            via: c.via,
            quote: c.quote,
          },
  };
}

export const cardList = defineTool({
  name: "card_list",
  description: "列卡（默认只列待确认，即「等你」）。可按类型、任务筛。排序：发问 · 停着等 → 发问 · 先按建议做 → 立项 → 审批 / 绕过；同类等得久的在前。",
  input: z.object({ project: Proj, status: z.array(CardStatus).optional(), type: z.array(CardType).optional(), task: z.string().optional().describe("任务：项目#号 / #号") }),
  readOnly: true,
  http: { method: "GET", path: "/api/cards" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    const taskId = i.task ? (await resolveTask(q, i.task, i.project)).id : null;
    const r = await q.query(
      `select c.* from card c join project p on p.id = c.project_id
       where ($1::text is null or p.key = $1) and c.status = any($2) and ($3::text[] is null or c.type = any($3)) and ($4::uuid is null or c.task_id = $4)
       order by c.created_at, c.no`,
      [i.task ? null : (i.project ?? null), i.status ?? ["pending"], i.type ?? null, taskId],
    );
    const now = ctx.deps.now();
    const cards = [];
    for (const row of r.rows) {
      const v = await cardView(q, row as CardRow, now);
      cards.push({
        code: v.code, type: v.type, type_label: v.type_label, status: v.status, title: v.title, project: v.project, task: v.task?.ref ?? null, task_title: v.task?.title ?? null,
        mode: v.mode, wait_rank: v.wait_rank, question: v.ask?.question ?? null, explain_url: v.explain_url, waited_minutes: v.waited_minutes,
      });
    }
    cards.sort((a, b) => a.wait_rank - b.wait_rank || b.waited_minutes - a.waited_minutes);
    return { data: { cards, count: cards.length } };
  },
});

export const cardGet = defineTool({
  name: "card_get",
  description: "看一张卡的详情：发问卡的问题背景、选项、建议与理由、为什么要人、阻塞标记，以及人的回答原话；立项卡的立项草稿；审批卡的改前改后与「为什么」（归因溯源链）。对话内确认时把这些原样摆给人。",
  input: z.object({ project: Proj, card: z.string().describe("卡号 K-n") }),
  readOnly: true,
  async handler(ctx, i) {
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    return { data: await cardView(ctx.deps.db, c, ctx.deps.now()) };
  },
});

export const cardDecideTool = defineTool({
  name: "card_decide",
  description:
    "拍板一张卡（G7）。只在人明确回答后调：智能体必须 via=chat 并把人的原话原样放进 humanQuote，不得替人选；人用 CLI / 客户端时 via=cli / ui。" +
    "发问卡：decision=confirm，answers.q = 选项 id 和 / 或 text = 人写的回答（原话原样记，进过程时间线）。" +
    "立项卡：confirm 确认（建 issue、建任务）/ revise 要改（必填理由）/ shelve 先放着 / reject 不做（必填理由）。审批 / 绕过卡：confirm / reject（必填理由）。",
  input: z.object({
    project: Proj,
    card: z.string(),
    decision: z.enum(["confirm", "revise", "shelve", "reject"]),
    answers: z.record(z.string(), z.string()).optional().describe("问题 id → 选项 id（发问卡的问题 id 是 q）"),
    text: z.string().optional().describe("发问卡：人写的回答 / 补充"),
    reason: z.string().optional().describe("理由：要改 / 不做必填"),
    via: DecideVia,
    humanQuote: z.string().optional().describe("via=chat 时必填：人在对话里的原话"),
  }),
  http: { method: "POST", path: "/api/cards/:card/decide" },
  async handler(ctx, i) {
    checkDecideCaller(ctx.actor, i);
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "card.decide", projectId: c.project_id, requestId: ctx.requestId }, (w) => decideCard(w, ctx.deps, c, i));
    const taskId = c.task_id ?? (out.effects.task_id as string | undefined) ?? null;
    const task = taskId ? await taskById(ctx.deps.db, taskId) : null;
    const p = await projectById(ctx.deps.db, c.project_id);
    let next = task ? await computeNext(ctx.deps.db, task) : { text: "已处理", waiting_on: "none" as const };
    if (c.type === "ask") next = { text: `已回答 ${c.code} · 智能体下次查看时会看到（card_get / updates / task_claim）`, waiting_on: "agent", command: task ? `继续做 ${taskRef(p.key, task)}` : undefined };
    else if (task && i.decision === "confirm") next = { ...next, text: `已确认 ${c.code} · ${next.text}` };
    return { data: { card: c.code, status: out.card.status, task: task ? taskRef(p.key, task) : null, effects: out.effects }, next };
  },
});

export const askHuman = defineTool({
  name: "ask_human",
  description:
    "向人发问（出一张发问卡，进「等你」）。只在你自己认为必须找人时用：判断不了、或判断错了代价大。" +
    "写清题干、问题背景、选项、你的建议与理由（不预选）、为什么需要人；可附一屏图解。mode：blocking = 答之前我先停下；proceeding = 我先按建议做，人可以改。" +
    "让人看得懂（发问卡模板）：context 用业务语言讲背景（≤ 3 句）；每个选项带 effect（业务上会看到什么）和 change_cost（以后改的代价）；reversible 说能否回退、已做到哪、换选项要返工多少。blocking 卡缺这些不拒，但返回 hint 提示补。" +
    "要补齐或改写一张还没答的发问卡：带 replaces: \"K-n\" 重发，旧卡自动作废（不带 replaces 重发，旧卡会继续挡着等人）。" +
    "人的回答用 card_get(K-n) 或 updates 看；领取任务时任务包里也有。问答原话进合入审阅页的过程时间线。",
  input: z.object({
    project: Proj,
    task: z.string().describe("任务：项目#号 / #号 / issue 链接"),
    sessionId: z.string().optional().describe("智能体会话 id"),
    question: z.string().min(1).max(300).describe("题干：一句话"),
    context: z.string().max(4000).optional().describe("业务背景：用业务语言讲清这件事是什么、为什么现在要定，≤ 3 句，不用技术名词"),
    options: z.array(AskOption).max(6).optional().describe("选项；开放问题可不给。每项尽量带 effect（业务上会看到什么）与 change_cost（以后改的代价）"),
    reversible: AskReversible.optional().describe("能否回退：can 能否回头；done_so_far 已做到哪；rework_if_switch 之后换选项要返工多少"),
    suggestion: z.object({ option: z.string(), reason: z.string().min(1) }).optional().describe("你的建议（选项 id）与理由；不预选"),
    why_human: z.string().min(1).describe("为什么需要人拍板"),
    mode: AskMode.describe("blocking 我先停下等你 / proceeding 我先按建议做、你可以改"),
    explain_html: z.string().optional().describe("一屏小图解 HTML；与 explain_path 二选一"),
    explain_path: z.string().optional().describe("一屏小图解本机文件绝对路径"),
    replaces: z.string().regex(/^[Kk]-\d+$/).optional().describe("替换同任务一张还没回答的发问卡（K-n）：同一事务里作废旧卡、建这张新卡。补齐模板字段后重发、或改问法时用；人已答的卡不能替换"),
  }),
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const actor = roundActor(ctx.actor, i.sessionId);
    const ex = await resolveExplain(i);
    const card = await runWrite(ctx.deps.db, actor, { action: "ask.create", projectId: t.project_id, requestId: ctx.requestId }, (w) =>
      createAsk(w, ctx.deps, t.id, { ...i, explain_html: ex?.html }, `${actor.kind}:${actor.id}`),
    );
    const p = await projectById(ctx.deps.db, t.project_id);
    const ref = taskRef(p.key, t);
    const hint = askTemplateHint(i, card.code);
    return {
      data: { card: card.code, task: ref, mode: i.mode, explain_url: card.explain_url, ...(i.replaces ? { replaced: String(card.payload.replaces ?? i.replaces) } : {}), ...(hint ? { hint } : {}) },
      next:
        i.mode === "blocking"
          ? { text: `已发问 ${card.code}，你先停下等人回答（人回答后 card_get ${card.code} 看答案）`, waiting_on: "human", command: `gix3 card ${card.code}` }
          : { text: `已发问 ${card.code}；你先按建议 ${i.suggestion!.option} 继续做，人改了会在 updates / card_get 里看到`, waiting_on: "agent" },
    };
  },
});

export const module = defineModule({ name: "card", owner: "W1", tools: [cardList, cardGet, cardDecideTool, askHuman] });
export { createCard, voidPendingCards } from "./create.ts";
export { registerCardHandler, decideCard } from "./decide.ts";
