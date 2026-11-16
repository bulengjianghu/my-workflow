import { z } from "zod";
import { CardStatus, CardType, DecideVia } from "../../domain/enums.ts";
import type { Queryable } from "../../db/pool.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { CATEGORY_LABEL } from "../rule/match.ts";
import { CARD_TYPE_LABEL, computeNext } from "../task/next.ts";
import { resolveCard, taskById, TIER_LABEL, type CardRow } from "../task/repo.ts";
import { checkDecideCaller, decideCard } from "./decide.ts";

/** 待确认卡：card_list / card_get / card_decide（G7）。 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省（卡号全局唯一时也可省）");
const BLOCKING = new Set(["intake", "plan", "verify", "plan_verify"]);

async function cardView(q: Queryable, c: CardRow, now: Date) {
  const t = c.task_id ? await taskById(q, c.task_id) : null;
  const lockPreview =
    c.type === "plan" ? `确认后锁定方案 v${c.payload.plan_version}`
    : c.type === "verify" && c.reason === "test_changed" ? `确认后接受测试改动（验证设计 v${c.payload.verify_version} 不变）`
    : c.type === "verify" ? `确认后锁定验证设计 v${c.payload.verify_version}${c.payload.plan_locked ? ` · 方案 v${c.payload.plan_locked} · 已锁定` : ""}`
    : c.type === "plan_verify" ? `确认后锁定方案 v${c.payload.plan_version} · 验证设计 v${c.payload.verify_version}`
    : c.type === "intake" ? "确认后建 / 关联 issue，进方案格"
    : null;
  const checks = Array.isArray(c.payload.checks)
    ? (c.payload.checks as Array<Record<string, unknown>>).map((x) => ({
        code: x.code, name: x.name, category: x.category, category_label: CATEGORY_LABEL[x.category as keyof typeof CATEGORY_LABEL],
        scenario_ref: x.scenario_ref ?? null, when: x.when, required_level: x.required_level, criteria: x.criteria,
        needs_red_first: x.needs_red_first, from_rule: !!x.from_rule_id,
        test_draft: x.test_draft ?? null, test_draft_lines: typeof x.test_draft === "string" ? x.test_draft.split("\n").length : 0,
      }))
    : undefined;
  return {
    code: c.code,
    type: c.type,
    type_label: CARD_TYPE_LABEL[c.type],
    status: c.status,
    reason: c.reason,
    reason_text: c.reason_text,
    title: c.title,
    task: t ? { code: t.code, title: t.title, kind: t.kind, tier: t.tier, tier_label: `${TIER_LABEL[t.tier]}档`, stage: t.stage } : null,
    blocking: BLOCKING.has(c.type),
    explain_url: c.explain_url,
    explain_urls: { plan: (c.payload.plan_explain_url as string | undefined) ?? (c.type === "plan" ? c.explain_url : null), verify: (c.payload.verify_explain_url as string | undefined) ?? (c.type === "verify" ? c.explain_url : null) },
    questions: c.questions,
    missing_by_rule: c.missing_by_rule,
    checks,
    lock_preview: lockPreview,
    payload: c.payload,
    created_at: c.created_at,
    waited_minutes: Math.max(0, Math.round((now.getTime() - Date.parse(c.created_at)) / 60000)),
    decided: c.status === "pending" ? null : { answers: c.answers, by: c.decided_by, at: c.decided_at, via: c.via, quote: c.quote },
  };
}

export const cardList = defineTool({
  name: "card_list",
  description: "列卡（默认只列待确认）。可按类型、任务筛。阻塞推进的（立项 / 方案 / 验证 / 方案与验证）在前，再按等待时长。",
  input: z.object({ project: Proj, status: z.array(CardStatus).optional(), type: z.array(CardType).optional(), task: z.string().optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/cards" },
  async handler(ctx, i) {
    const q = ctx.deps.db;
    const r = await q.query(
      `select c.* from card c join project p on p.id = c.project_id left join task t on t.id = c.task_id
       where ($1::text is null or p.key = $1) and c.status = any($2) and ($3::text[] is null or c.type = any($3)) and ($4::text is null or t.code = $4)
       order by (c.type in ('intake','plan','verify','plan_verify')) desc, c.created_at, c.no`,
      [i.project ?? null, i.status ?? ["pending"], i.type ?? null, i.task?.toUpperCase() ?? null],
    );
    const now = ctx.deps.now();
    const cards = [];
    for (const row of r.rows) {
      const v = await cardView(q, row as CardRow, now);
      cards.push({ code: v.code, type: v.type, type_label: v.type_label, status: v.status, reason: v.reason, reason_text: v.reason_text, title: v.title, task: v.task?.code ?? null, tier: v.task?.tier ?? null, blocking: v.blocking, questions: v.questions.length, missing_by_rule: v.missing_by_rule.length, explain_url: v.explain_url, waited_minutes: v.waited_minutes });
    }
    return { data: { cards, count: cards.length } };
  },
});

export const cardGet = defineTool({
  name: "card_get",
  description: "看一张卡的详情：图解链接、拍板问题（选项 + 建议与理由，建议不预选）、验证清单（含测试草稿）、规则缺项（标红）、锁定预览、立项说明。对话内确认时把这些原样摆给人。",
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
    "decision：confirm 确认（每题都要有答案；立项卡档位题默认规则档）/ revise 要改（必填理由）/ shelve 先放着 / reject 不做或驳回（必填理由）。改动卡（方案有改动 / 验证设计有改动 / 测试有改动）的 reject = 驳回这次改动：新版本作废、保持原锁定版本、任务回原阶段、测试指纹冲突保留；改动卡不能 shelve。确认后按卡推进阶段并返回下一步（领取指令）。",
  input: z.object({
    project: Proj,
    card: z.string(),
    decision: z.enum(["confirm", "revise", "shelve", "reject"]),
    answers: z.record(z.string(), z.string()).optional().describe("问题 id → 选项 id"),
    reason: z.string().optional().describe("理由：要改 / 不做必填；档位高于规则档且不是智能体建议的档时必填"),
    via: DecideVia,
    humanQuote: z.string().optional().describe("via=chat 时必填：人在对话里的原话"),
  }),
  http: { method: "POST", path: "/api/cards/:card/decide" },
  async handler(ctx, i) {
    checkDecideCaller(ctx.actor, i);
    const c = await resolveCard(ctx.deps.db, i.card, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "card.decide", projectId: c.project_id, requestId: ctx.requestId }, (w) => decideCard(w, ctx.deps, c, i));
    const task = c.task_id ? await taskById(ctx.deps.db, c.task_id) : null;
    let next = task ? await computeNext(ctx.deps.db, task) : { text: "已处理", waiting_on: "none" as const };
    if (task && i.decision === "confirm") next = { ...next, text: `已确认 ${c.code} · ${next.text}` };
    return { data: { card: c.code, status: out.card.status, task: task?.code ?? null, stage: task?.stage ?? null, effects: out.effects }, next };
  },
});

export const module = defineModule({ name: "card", owner: "W1", tools: [cardList, cardGet, cardDecideTool] });
export { createCard, createVerifyChangedCard, makeTestChangedHook, voidPendingCards, type FingerprintChange, type TestChangedInfoLike } from "./create.ts";
export { registerCardHandler, decideCard } from "./decide.ts";
