import type { ServiceDeps } from "../../context.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import type { CardSubjectType, DecideVia, Stage } from "../../domain/enums.ts";
import { setStage } from "../../repo/task.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { closeIntake, confirmIntake } from "../intake/service.ts";
import { latestPlan, latestVerify, lockPlan, lockVerify } from "../plan/service.ts";
import { applyRuleChange, applyScenarioChange, type RuleChange, type ScenarioChange } from "../rule/service.ts";
import { CardRow, lockTask } from "../task/repo.ts";

/** 人拍板（G7）：校验入口与原话 → 记答案 → 按卡类型落实（G2 推进阶段）。 */

export type Decision = "confirm" | "revise" | "shelve" | "reject";

export interface DecideInput {
  decision: Decision;
  answers?: Record<string, string>;
  reason?: string | null;
  via: DecideVia;
  humanQuote?: string | null;
}

/** 外部模块（W3 归因 / 豁免、W2 绕过）挂自己的落实逻辑：按卡锁定对象登记 */
export type CardHandler = (w: WriteScope, deps: ServiceDeps, card: CardRow, input: DecideInput) => Promise<void>;
const handlers = new Map<CardSubjectType, CardHandler[]>();
export function registerCardHandler(subject: CardSubjectType, fn: CardHandler): void {
  handlers.set(subject, [...(handlers.get(subject) ?? []), fn]);
}

const STATUS_OF: Record<Decision, string> = { confirm: "confirmed", revise: "revise", shelve: "parked", reject: "rejected" };
const ALLOWED: Record<string, Decision[]> = {
  intake: ["confirm", "revise", "shelve", "reject"],
  plan: ["confirm", "revise", "shelve", "reject"],
  verify: ["confirm", "revise", "shelve", "reject"],
  plan_verify: ["confirm", "revise", "shelve", "reject"],
  attribution: ["confirm", "revise", "reject"],
  approval: ["confirm", "reject"],
  bypass: ["confirm", "reject"],
};
const DECISION_LABEL: Record<Decision, string> = { confirm: "确认", revise: "要改", shelve: "先放着", reject: "不做 / 驳回" };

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
  // F1-7：改动卡（方案有改动 / 测试有改动 / 验证设计有改动）：驳回 = 驳回这次改动，不是不做任务；不许「先放着」
  const isChange = ["plan", "verify", "plan_verify"].includes(card.type) && card.reason !== "first";
  if (isChange && i.decision === "shelve")
    throw new GixError("bad_input", `${card.code} 是改动卡，不能「先放着」`, "确认改动，或驳回改动（保持原锁定版本、任务回原阶段）；要停整个任务另行处理");
  const allowed = ALLOWED[card.type] ?? ["confirm", "reject"];
  if (!allowed.includes(i.decision)) throw new GixError("bad_input", `${card.code} 不能「${DECISION_LABEL[i.decision]}」`, `可选：${allowed.map((d) => DECISION_LABEL[d]).join(" / ")}`);
  if ((i.decision === "reject" || i.decision === "revise") && !i.reason?.trim())
    throw new GixError("need_reason", `「${DECISION_LABEL[i.decision]}」必须写理由`, "带 reason：为什么不做 / 要改什么");
  const answers: Record<string, string> = { ...(i.answers ?? {}) };
  for (const [k, v] of Object.entries(answers)) {
    const q = card.questions.find((x) => x.id === k);
    if (!q) throw new GixError("bad_input", `${card.code} 没有问题 ${k}`, `问题 id：${card.questions.map((x) => x.id).join("、") || "（无）"}`);
    if (!q.options.some((o) => o.id === v)) throw new GixError("bad_input", `问题 ${k} 没有选项 ${v}`, `选项：${q.options.map((o) => `${o.id}=${o.label}`).join("、")}`);
  }
  if (i.decision === "confirm")
    for (const q of card.questions) {
      if (answers[q.id] !== undefined) continue;
      if (q.preselected !== undefined) answers[q.id] = q.preselected;
      else throw new GixError("need_answer", `${card.code} 的问题「${q.text}」还没回答`, `每题都要人选：answers.${q.id} = ${q.options.map((o) => o.id).join(" | ")}`);
    }

  const effects: Record<string, unknown> = {};
  const task = card.task_id ? await lockTask(w.tx, card.task_id) : null;
  const by = actorText(w.actor);
  const toStage = async (to: Stage, why: string) => {
    if (!task) return;
    const cur = await lockTask(w.tx, task.id);
    await setStage(w, cur, to, why);
    effects.stage = to;
  };
  const decisionText = `${card.code} ${DECISION_LABEL[i.decision]}${i.reason ? ` · ${i.reason}` : ""}`;

  if (task && !isChange && (i.decision === "shelve" || i.decision === "reject") && ["plan", "verify", "plan_verify"].includes(card.type))
    await toStage(i.decision === "shelve" ? "shelved" : "dropped", decisionText);

  if (task && isChange && i.decision === "reject") {
    // 驳回改动：新提交的版本作废，原锁定版本照旧；任务回到出卡前的那一格；测试指纹冲突保留（合入门照样判冲突）
    const ret = (card.payload.return_stage as Stage | undefined) ?? "implement";
    const back: Stage = card.reason === "test_changed" && ret === "verify_design" ? "implement" : ret;
    const voided: string[] = [];
    for (const [table, key] of [["plan_version", "plan_version_id"], ["verify_design", "verify_design_id"]] as const) {
      const id = card.payload[key];
      if (typeof id === "string" && card.reason !== "test_changed") {
        const r = await w.tx.query(`update ${table} set status = 'void' where id = $1 and status = 'pending' returning version`, [id]);
        if (r.rows[0]) voided.push(`${table === "plan_version" ? "方案" : "验证设计"} v${r.rows[0].version}`);
      }
    }
    w.emit({
      action: card.reason === "test_changed" ? "verify.test_change_rejected" : "card.change_rejected",
      projectId: card.project_id, subjectType: "task", subjectId: task.id,
      payload: { task_id: task.id, card: card.code, reason: card.reason, voided, return_stage: back, check_ids: card.payload.check_ids ?? [], decide_reason: i.reason ?? null },
    });
    effects.voided = voided;
    await toStage(back, `${decisionText}（驳回改动，保持原锁定版本）`);
  }

  switch (card.type) {
    case "intake":
      if (i.decision === "confirm") {
        Object.assign(effects, await confirmIntake(w, deps, card, answers, i.reason ?? null));
        effects.stage = "plan";
      } else if (i.decision !== "revise") await closeIntake(w, card, i.decision, i.reason ?? null);
      break;
    case "plan": {
      const pvId = String(card.payload.plan_version_id);
      if (i.decision === "confirm") {
        const pv = await lockPlan(w, task!, pvId, by);
        effects.locked = { plan: pv.version };
        const lockedVerify = await latestVerify(w.tx, task!.id, "locked");
        const ret = card.payload.return_stage as Stage | undefined;
        if (lockedVerify && ret && ["implement", "review_verify"].includes(ret)) await toStage("implement", `${decisionText}；验证设计 v${lockedVerify.version} 仍有效`);
        else await toStage("verify_design", decisionText);
      } else if (i.decision === "revise") await w.tx.query("update plan_version set status = 'draft' where id = $1 and status = 'pending'", [pvId]);
      break;
    }
    case "verify": {
      const ret = (card.payload.return_stage as Stage | undefined) ?? "implement";
      if (card.reason === "test_changed") {
        if (i.decision === "reject") break; // 驳回改动已在上面处理：指纹不改、冲突保留
        w.emit({
          action: i.decision === "confirm" ? "verify.test_change_confirmed" : "verify.test_change_revise",
          projectId: card.project_id, subjectType: "task", subjectId: task!.id,
          payload: { task_id: task!.id, card: card.code, check_ids: card.payload.check_ids ?? [], fingerprints: card.payload.fingerprints ?? [], reason: i.reason ?? null },
        });
        if (i.decision === "confirm") {
          // 人接受测试改动：已锁测试指纹改写成新指纹（G5），合入门的「冲突」随之解除
          const fps = (card.payload.fingerprints as Array<{ checkId: string; newFingerprint: string }> | undefined) ?? [];
          for (const f of fps)
            await w.tx.query(`update "check" set test_fingerprint = $2, fingerprint_locked_at = now(), updated_at = now() where id = $1 and task_id = $3`, [f.checkId, f.newFingerprint, task!.id]);
          effects.fingerprints = fps.map((f) => ({ check_id: f.checkId, test_fingerprint: f.newFingerprint }));
        }
        if (i.decision === "confirm" || i.decision === "revise") await toStage(ret === "verify_design" ? "implement" : ret, decisionText);
        break;
      }
      const vdId = String(card.payload.verify_design_id);
      if (i.decision === "confirm") {
        const vd = await lockVerify(w, task!, vdId, by);
        effects.locked = { verify: vd.version };
        await toStage("implement", decisionText);
      } else if (i.decision === "revise") await w.tx.query("update verify_design set status = 'draft' where id = $1 and status = 'pending'", [vdId]);
      break;
    }
    case "plan_verify": {
      const pvId = String(card.payload.plan_version_id);
      const vdId = String(card.payload.verify_design_id);
      if (i.decision === "confirm") {
        const curPlan = await latestPlan(w.tx, task!.id, "locked");
        const curVerify = await latestVerify(w.tx, task!.id, "locked");
        const pv = curPlan?.id === pvId ? curPlan : await lockPlan(w, task!, pvId, by);
        const vd = curVerify?.id === vdId ? curVerify : await lockVerify(w, task!, vdId, by);
        // F2-4：卡里带着的已锁验证设计是极小档时自动锁的 → 人这次确认了，记成人锁定
        if (curVerify?.id === vdId && curVerify.locked_by?.startsWith("system:"))
          await w.tx.query("update verify_design set locked_by = $2, locked_at = now() where id = $1", [vdId, by]);
        effects.locked = { plan: pv.version, verify: vd.version };
        await toStage("implement", decisionText);
      } else if (i.decision === "revise") {
        await w.tx.query("update plan_version set status = 'draft' where id = $1 and status = 'pending'", [pvId]);
        await w.tx.query("update verify_design set status = 'draft' where id = $1 and status = 'pending'", [vdId]);
      }
      break;
    }
    case "approval":
      if (card.subject_type === "rule_change" && i.decision === "confirm" && card.payload.scenario_change) {
        // F1-10：回归场景改动（智能体提的）人确认后生效，留历史
        const sc = await applyScenarioChange(w, card.project_id, card.payload.scenario_change as ScenarioChange, (card.payload.reason as string | null) ?? null, { cardId: card.id });
        effects.scenario = sc.code;
      } else if (card.subject_type === "rule_change" && i.decision === "confirm") {
        const rule = await applyRuleChange(w, card.project_id, card.payload.change as RuleChange, {
          cardId: card.id,
          sourceKind: (card.payload.source_kind as "human" | "attribution" | undefined) ?? "human",
        });
        effects.rule_id = rule.id;
      }
      break;
  }

  const ur = await w.tx.query(
    "update card set status = $2, answers = $3, decided_by = $4, decided_at = now(), via = $5, quote = $6, reason_text = coalesce(reason_text, $7) where id = $1 returning *",
    [card.id, STATUS_OF[i.decision], JSON.stringify({ ...answers, ...(i.reason ? { _reason: i.reason } : {}) }), by, i.via, i.humanQuote ?? null, null],
  );
  const decided = CardRow.parse(ur.rows[0]);
  w.emit({
    action: "card.decide",
    projectId: card.project_id,
    subjectType: "card",
    subjectId: card.id,
    payload: {
      card: card.code, type: card.type, reason: card.reason, decision: i.decision, status: decided.status, task_id: card.task_id, via: i.via,
      answers, decide_reason: i.reason ?? null, quote: i.humanQuote ?? null, created_at: card.created_at, decided_at: decided.decided_at,
      wait_ms: Date.parse(decided.decided_at!) - Date.parse(card.created_at),
    },
  });
  for (const h of handlers.get(card.subject_type) ?? []) await h(w, deps, decided, i);
  return { card: decided, effects };
}
