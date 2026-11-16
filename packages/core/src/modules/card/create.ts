import { allocNo } from "../../db/numbering.ts";
import type { CardQuestion } from "../../domain/entities.ts";
import type { CardReason, CardSubjectType, CardType } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { CardRow, type TaskRow } from "../task/repo.ts";
import { CARD_TYPE_LABEL } from "../task/next.ts";

/**
 * 出卡（通用）。K1 只剩四种：立项（没 issue 的线索）、发问（智能体 ask_human）、审批（规则变更 / 豁免 / 归因）、绕过。
 * 规矩：建议不预选。
 * 必须在 runWrite 的写事务里调；记事件 card.create（payload 带 task_id / card 编号 / 类型 / 原因）。
 */
export interface CreateCardInput {
  projectId: string;
  taskId?: string | null;
  releaseId?: string | null;
  type: CardType;
  subjectType: CardSubjectType;
  subjectId?: string | null;
  reason?: CardReason;
  reasonText?: string | null;
  title: string;
  explainUrl?: string | null;
  questions?: CardQuestion[];
  missingByRule?: unknown[];
  /** 出卡时间（不给用库里 now()；发问卡传服务时钟，保证过程时间线顺序） */
  createdAt?: string;
  /** 卡的附带数据（立项草稿、发问的背景与阻塞标记、审批改前改后、归因溯源链…） */
  payload?: Record<string, unknown>;
}

export async function createCard(w: WriteScope, input: CreateCardInput): Promise<CardRow> {
  const qs = input.questions ?? [];
  const ids = new Set<string>();
  for (const q of qs) {
    if (ids.has(q.id)) throw new GixError("bad_input", `拍板问题 id 重复：${q.id}`, "每题给不同的 id，如 q1、q2");
    ids.add(q.id);
    if (q.suggestion && !q.options.some((o) => o.id === q.suggestion!.option))
      throw new GixError("bad_input", `拍板问题 ${q.id} 的建议项 ${q.suggestion.option} 不在选项里`, "suggestion.option 填某个选项的 id");
  }
  const { no, code } = await allocNo(w.tx, input.projectId, "K");
  const r = await w.tx.query(
    `insert into card(project_id, task_id, release_id, no, code, type, subject_type, subject_id, reason, reason_text, title, explain_url,
                      questions, missing_by_rule, payload, created_by, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, coalesce($17::timestamptz, now())) returning *`,
    [
      input.projectId, input.taskId ?? null, input.releaseId ?? null, no, code, input.type, input.subjectType, input.subjectId ?? null,
      input.reason ?? "first", input.reasonText ?? null, input.title, input.explainUrl ?? null,
      JSON.stringify(qs), JSON.stringify(input.missingByRule ?? []), JSON.stringify(input.payload ?? {}),
      `${w.actor.kind}:${w.actor.id}`,
      input.createdAt ?? null,
    ],
  );
  const card = CardRow.parse(r.rows[0]);
  w.emit({
    action: "card.create",
    projectId: input.projectId,
    subjectType: "card",
    subjectId: card.id,
    payload: { card: code, type: input.type, reason: card.reason, task_id: input.taskId ?? null, release_id: input.releaseId ?? null, questions: qs.length, missing_by_rule: (input.missingByRule ?? []).length },
  });
  return card;
}

/** 作废任务上某几种待确认卡 */
export async function voidPendingCards(w: WriteScope, task: Pick<TaskRow, "id" | "project_id">, types: CardType[], why: string): Promise<string[]> {
  const r = await w.tx.query<{ id: string; code: string }>(
    "update card set status = 'void' where task_id = $1 and status = 'pending' and type = any($2) returning id, code",
    [task.id, types],
  );
  for (const c of r.rows)
    w.emit({ action: "card.void", projectId: task.project_id, subjectType: "card", subjectId: c.id, payload: { card: c.code, task_id: task.id, why } });
  return r.rows.map((c) => c.code);
}

export const cardLabel = (type: string) => CARD_TYPE_LABEL[type] ?? type;
