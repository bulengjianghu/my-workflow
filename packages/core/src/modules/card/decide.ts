import type { ServiceDeps } from "../../context.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import type { CardSubjectType, DecideVia } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { closeIntake, confirmIntake } from "../intake/service.ts";
import { applyRuleChange, applyScenarioChange, type RuleChange, type ScenarioChange } from "../rule/service.ts";
import { CardRow } from "../task/repo.ts";
import { confirmStartCard, type Revision } from "../plan/contract.ts";
import { authorizeBack } from "../plan/back.ts";
import type { ReviewPlan } from "../review/plan.ts";

/**
 * 人拍板（G7）：校验入口与原话 → 记答案 → 按卡类型落实。
 * K1：没有阶段推进；发问卡（ask）的回答 = 选项和 / 或人写的话，原话原样记下，智能体下次查看时看到。
 */

export type Decision = "confirm" | "revise" | "shelve" | "reject";

export interface DecideInput {
  decision: Decision;
  answers?: Record<string, string>;
  reason?: string | null;
  via: DecideVia;
  humanQuote?: string | null;
  /** 发问卡：人写的回答 / 补充（ui / cli 时就是人的原话） */
  text?: string | null;
  /** 开始门卡 / 立项卡：人逐条标的修订（删掉 / 改成）；确认时按修订生效，退回重写时交给智能体 */
  revisions?: Revision[];
  /** gix#10016：开始门卡 / 立项卡上人配的「怎么审」；不给 = 按卡上预填的 */
  review?: ReviewPlan | null;
  /** 第三轮 S3：退回重写时人点了「改成标准档」（只认 revise） */
  tier?: "standard" | null;
}

/** 外部模块（W3 归因 / 豁免、W2 绕过）挂自己的落实逻辑：按卡对象登记 */
export type CardHandler = (w: WriteScope, deps: ServiceDeps, card: CardRow, input: DecideInput) => Promise<void>;
const handlers = new Map<CardSubjectType, CardHandler[]>();
export function registerCardHandler(subject: CardSubjectType, fn: CardHandler): void {
  handlers.set(subject, [...(handlers.get(subject) ?? []), fn]);
}

/**
 * 事务提交之后的动作（融合 W4 G10：说明书卡人决定后让执行机落盘——跑命令不能占着写事务）。
 * card_decide 在写事务提交后按卡对象依次调；只发起，不等；抛错只记日志，不影响拍板结果。
 */
export type CardAfterCommit = (deps: ServiceDeps, card: CardRow) => void;
const afterCommit = new Map<CardSubjectType, CardAfterCommit[]>();
export function registerCardAfterCommit(subject: CardSubjectType, fn: CardAfterCommit): void {
  afterCommit.set(subject, [...(afterCommit.get(subject) ?? []), fn]);
}
export function runCardAfterCommit(deps: ServiceDeps, card: CardRow): void {
  for (const h of afterCommit.get(card.subject_type) ?? [])
    try {
      h(deps, card);
    } catch (e) {
      console.error(`[card.after_commit] ${card.code}: ${(e as Error).message}`);
    }
}

const STATUS_OF: Record<Decision, string> = { confirm: "confirmed", revise: "revise", shelve: "parked", reject: "rejected" };
const ALLOWED: Record<string, Decision[]> = {
  intake: ["confirm", "revise", "shelve", "reject"],
  ask: ["confirm"],
  approval: ["confirm", "reject"],
  bypass: ["confirm", "reject"],
  // P1 开始门卡：确认（含按修订确认）/ 退回重写；issue 已有人决定要做，没有先放着 / 不做
  start: ["confirm", "revise"],
  // P2 回开始门：只有授权（选一个选项）；不答就按原约定做，合入时自动作废
  back: ["confirm"],
  // 融合 W4 G10 说明书卡：选一个选项（同意 / 不同意，或议题的方向）；不同意也是一个选项，不走驳回
  arch: ["confirm"],
};
const DECISION_LABEL: Record<Decision, string> = { confirm: "确认 / 回答", revise: "要改 / 退回重写", shelve: "先放着", reject: "不做 / 驳回" };

/** 入口校验（不碰库）：chat 必须带人原话；智能体只能经对话内确认；系统不能拍板 */
export function checkDecideCaller(actor: Actor, i: DecideInput): void {
  if (actor.kind === "system") throw new GixError("forbidden", "系统任务不能拍板", "卡只能由人确认");
  if (actor.kind === "agent" && i.via !== "chat")
    throw new GixError("forbidden", `智能体不能经 ${i.via} 拍板`, "智能体只能在人对话里明确回答后，用 via=chat 并附人的原话（humanQuote）");
  if (i.via === "chat" && !i.humanQuote?.trim())
    throw new GixError("need_human_quote", "对话内确认必须附人的原话", "把人在对话里的回答原样放进 humanQuote；人没明确回答就不要调 card_decide");
}

export async function decideCard(w: WriteScope, deps: ServiceDeps, card0: CardRow, i: DecideInput): Promise<{ card: CardRow; effects: Record<string, unknown> }> {
  checkDecideCaller(w.actor, i);
  const cr = await w.tx.query("select * from card where id = $1 for update", [card0.id]);
  const card = CardRow.parse(cr.rows[0]);
  if (card.status !== "pending") throw new GixError("card_not_pending", `${card.code} 已是「${card.status}」`, "只能拍板待确认的卡；用 card_list 看待确认");
  const allowed = ALLOWED[card.type] ?? ["confirm", "reject"];
  if (!allowed.includes(i.decision)) throw new GixError("bad_input", `${card.code} 不能「${DECISION_LABEL[i.decision]}」`, `可选：${allowed.map((d) => DECISION_LABEL[d]).join(" / ")}`);
  const revisions = i.revisions ?? [];
  if (revisions.length && !["start", "intake"].includes(card.type)) throw new GixError("bad_input", `${card.code} 不收逐条修订`, "revisions 只用于开始门卡和立项卡");
  if (i.review && !["start", "intake"].includes(card.type)) throw new GixError("bad_input", `${card.code} 没有「怎么审」`, "review 只用于开始门卡和立项卡；开工后要改审法走回开始门（start_back）");
  // 退回重写：写一句理由，或至少标错一条（开始门卡 / 立项卡）
  if ((i.decision === "reject" || (i.decision === "revise" && !revisions.length)) && !i.reason?.trim())
    throw new GixError("need_reason", `「${DECISION_LABEL[i.decision]}」必须写理由`, "带 reason：为什么不做 / 要改什么；开始门卡和立项卡也可以用 revisions 逐条标错");
  const answers: Record<string, string> = { ...(i.answers ?? {}) };
  for (const [k, v] of Object.entries(answers)) {
    const q = card.questions.find((x) => x.id === k);
    if (!q) throw new GixError("bad_input", `${card.code} 没有问题 ${k}`, `问题 id：${card.questions.map((x) => x.id).join("、") || "（无）"}`);
    if (!q.options.some((o) => o.id === v)) throw new GixError("bad_input", `问题 ${k} 没有选项 ${v}`, `选项：${q.options.map((o) => `${o.id}=${o.label}`).join("、")}`);
  }
  const text = i.text?.trim() || null;
  if (card.type === "ask") {
    // 发问卡：选一个选项，或写一句话（没有选项的开放问题必须写）
    if (!Object.keys(answers).length && !text)
      throw new GixError("need_answer", `${card.code} 还没回答`, card.questions[0]?.options.length ? `answers.${card.questions[0].id} = ${card.questions[0].options.map((o) => o.id).join(" | ")}，或 text 写回答` : "text 写人的回答");
  } else if (i.decision === "confirm")
    for (const q of card.questions)
      if (answers[q.id] === undefined) throw new GixError("need_answer", `${card.code} 的问题「${q.text}」还没回答`, `每题都要人选：answers.${q.id} = ${q.options.map((o) => o.id).join(" | ")}`);

  const effects: Record<string, unknown> = {};
  const by = actorText(w.actor);

  switch (card.type) {
    case "intake":
      if (i.decision === "confirm") Object.assign(effects, await confirmIntake(w, deps, card, { answers, revisions, via: i.via, quote: i.humanQuote ?? null, review: i.review ?? null }));
      else if (i.decision !== "revise") await closeIntake(w, card, i.decision, i.reason ?? null);
      break;
    case "start":
      if (i.decision === "confirm") Object.assign(effects, await confirmStartCard(w, deps, card, { answers, revisions, via: i.via, quote: i.humanQuote ?? null, review: i.review ?? null }));
      break;
    case "back":
      Object.assign(effects, await authorizeBack(w, deps, card, { option: answers.q!, via: i.via, quote: i.humanQuote ?? null }));
      break;
    case "approval":
      // 归因来的规则变更由 trace 模块的 handler 一并落实（先补回归场景再改规则）
      if (card.subject_type === "rule_change" && i.decision === "confirm" && !card.payload.attribution) {
        if (card.payload.scenario_change) {
          const sc = await applyScenarioChange(w, card.project_id, card.payload.scenario_change as ScenarioChange, (card.payload.reason as string | null) ?? null, { cardId: card.id });
          effects.scenario = sc.code;
        } else {
          const rule = await applyRuleChange(w, card.project_id, card.payload.change as RuleChange, { cardId: card.id, sourceKind: "human" });
          effects.rule_id = rule.id;
        }
      }
      break;
  }

  const quote = i.humanQuote ?? (card.type === "ask" ? text : null);
  const ur = await w.tx.query(
    "update card set status = $2, answers = $3, decided_by = $4, decided_at = $5, via = $6, quote = $7 where id = $1 returning *",
    [
      card.id, STATUS_OF[i.decision],
      JSON.stringify({ ...answers, ...(i.reason ? { _reason: i.reason } : {}), ...(text ? { _text: text } : {}), ...(revisions.length ? { _revisions: revisions } : {}), ...(i.review ? { _review: i.review } : {}), ...(i.tier === "standard" && i.decision === "revise" ? { _tier: "standard" } : {}) }),
      by, deps.now().toISOString(), i.via, quote ?? null,
    ],
  );
  const decided = CardRow.parse(ur.rows[0]);
  w.emit({
    action: "card.decide",
    projectId: card.project_id,
    subjectType: "card",
    subjectId: card.id,
    payload: {
      card: card.code, type: card.type, reason: card.reason, decision: i.decision, status: decided.status, task_id: card.task_id, via: i.via,
      answers, text, revisions: revisions.length, decide_reason: i.reason ?? null, quote: quote ?? null, mode: card.payload.mode ?? null, created_at: card.created_at, decided_at: decided.decided_at,
      wait_ms: Date.parse(decided.decided_at!) - Date.parse(card.created_at),
    },
  });
  for (const h of handlers.get(card.subject_type) ?? []) await h(w, deps, decided, i);
  return { card: decided, effects };
}
