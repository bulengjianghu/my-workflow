import { allocNo } from "../../db/numbering.ts";
import type { CardQuestion } from "../../domain/entities.ts";
import type { CardReason, CardSubjectType, CardType } from "../../domain/enums.ts";
import { setStage } from "../../repo/task.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import type { CoreConfig } from "../../context.ts";
import { explainUrl } from "../plan/explain.ts";
import { CardRow, lockTask, type TaskRow } from "../task/repo.ts";
import { CARD_TYPE_LABEL } from "../task/next.ts";

/**
 * 出卡（通用）。W1 的立项 / 方案 / 验证 / 方案与验证卡，W3 的归因 / 审批 / 绕过卡都经这里建。
 * 规矩：建议不预选；唯一可预选的是立项卡的档位题（id = "tier"，预选规则档）。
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
  /** 卡的附带数据（立项说明、锁定的版本、审批改前改后、回退前阶段…） */
  payload?: Record<string, unknown>;
}

export async function createCard(w: WriteScope, input: CreateCardInput): Promise<CardRow> {
  const qs = input.questions ?? [];
  const ids = new Set<string>();
  for (const q of qs) {
    if (ids.has(q.id)) throw new GixError("bad_input", `拍板问题 id 重复：${q.id}`, "每题给不同的 id，如 q1、q2");
    ids.add(q.id);
    if (q.preselected !== undefined && !(input.type === "intake" && q.id === "tier"))
      throw new GixError("bad_input", `拍板问题 ${q.id} 不能预选`, "建议写在 suggestion 里，不预选；只有立项卡的档位题可预选规则档");
    if (q.suggestion && !q.options.some((o) => o.id === q.suggestion!.option))
      throw new GixError("bad_input", `拍板问题 ${q.id} 的建议项 ${q.suggestion.option} 不在选项里`, "suggestion.option 填某个选项的 id");
  }
  const { no, code } = await allocNo(w.tx, input.projectId, "K");
  const r = await w.tx.query(
    `insert into card(project_id, task_id, release_id, no, code, type, subject_type, subject_id, reason, reason_text, title, explain_url,
                      questions, missing_by_rule, payload, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
    [
      input.projectId, input.taskId ?? null, input.releaseId ?? null, no, code, input.type, input.subjectType, input.subjectId ?? null,
      input.reason ?? "first", input.reasonText ?? null, input.title, input.explainUrl ?? null,
      JSON.stringify(qs), JSON.stringify(input.missingByRule ?? []), JSON.stringify(input.payload ?? {}),
      `${w.actor.kind}:${w.actor.id}`,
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

/** 作废任务上某几种待确认卡（新版本顶掉旧版本时） */
export async function voidPendingCards(w: WriteScope, task: Pick<TaskRow, "id" | "project_id">, types: CardType[], why: string): Promise<string[]> {
  const r = await w.tx.query<{ id: string; code: string }>(
    "update card set status = 'void' where task_id = $1 and status = 'pending' and type = any($2) returning id, code",
    [task.id, types],
  );
  for (const c of r.rows)
    w.emit({ action: "card.void", projectId: task.project_id, subjectType: "card", subjectId: c.id, payload: { card: c.code, task_id: task.id, why } });
  return r.rows.map((c) => c.code);
}

/** 测试指纹变化：确认「测试有改动」卡时把 check.test_fingerprint 改写成 newFingerprint */
export interface FingerprintChange {
  checkId: string;
  checkCode?: string;
  oldFingerprint?: string;
  newFingerprint: string;
  commit?: string;
}

/** 与 W2 evidence/hooks.ts 的 TestChangedInfo 同形（结构类型，不 import W2） */
export interface TestChangedInfoLike {
  projectId: string;
  taskId: string;
  checkId: string;
  checkCode: string;
  oldFingerprint: string;
  newFingerprint: string;
  commit: string;
  files?: Array<{ path: string; content_sha256: string | null }>;
}

/**
 * 给 W2 的 setW2Hooks({ onTestChanged }) 用：makeTestChangedHook(deps.config) → (w, info) => 出 / 并入「测试有改动」验证卡。
 */
export const makeTestChangedHook = (cfg: Pick<CoreConfig, "publicUrl">) => async (w: WriteScope, info: TestChangedInfoLike): Promise<void> => {
  await createVerifyChangedCard(w, cfg, info.taskId, `${info.checkCode} 的测试有改动：${info.oldFingerprint.slice(0, 6)} → ${info.newFingerprint.slice(0, 6)}（提交 ${info.commit.slice(0, 8)}）`, {
    fingerprints: [{ checkId: info.checkId, checkCode: info.checkCode, oldFingerprint: info.oldFingerprint, newFingerprint: info.newFingerprint, commit: info.commit }],
  });
};

/**
 * 「测试有改动」验证卡（G2 / G5）：W2 发现已锁测试指纹变了时调。
 * 对象 = 当前锁定的验证设计；只重看验证图解（0 个问题）；任务回到验证设计格，确认后回原阶段。
 * 同一任务已有待确认的「测试有改动」卡时不重复出，返回那张。
 */
export async function createVerifyChangedCard(
  w: WriteScope,
  cfg: Pick<CoreConfig, "publicUrl">,
  taskId: string,
  reason: string,
  opts: { checkIds?: string[]; fingerprints?: FingerprintChange[] } = {},
): Promise<CardRow> {
  const task = await lockTask(w.tx, taskId);
  const dup = await w.tx.query("select * from card where task_id = $1 and status = 'pending' and type = 'verify' and reason = 'test_changed' limit 1", [taskId]);
  if (dup.rows[0]) {
    // 已有待确认的「测试有改动」卡：把这次的检查项 / 新指纹并进去（同一检查项取最新）
    const c = CardRow.parse(dup.rows[0]);
    const ids = [...new Set([...((c.payload.check_ids as string[] | undefined) ?? []), ...(opts.checkIds ?? []), ...(opts.fingerprints ?? []).map((f) => f.checkId)])];
    const fps = [...((c.payload.fingerprints as FingerprintChange[] | undefined) ?? []).filter((f) => !(opts.fingerprints ?? []).some((n) => n.checkId === f.checkId)), ...(opts.fingerprints ?? [])];
    const r = await w.tx.query("update card set payload = payload || $2::jsonb where id = $1 returning *", [c.id, JSON.stringify({ check_ids: ids, fingerprints: fps })]);
    return CardRow.parse(r.rows[0]);
  }
  const vd = await w.tx.query<{ id: string; version: number }>("select id, version from verify_design where task_id = $1 and status = 'locked'", [taskId]);
  const v = vd.rows[0];
  if (!v) throw new GixError("no_locked_verify", `${task.code} 还没有锁定的验证设计`, "测试有改动卡只针对已锁定的验证设计");
  const card = await createCard(w, {
    projectId: task.project_id,
    taskId,
    type: "verify",
    subjectType: "verify_design",
    subjectId: v.id,
    reason: "test_changed",
    reasonText: reason,
    title: `${task.code} ${task.title} · 测试有改动 · 验证设计 v${v.version}`,
    explainUrl: explainUrl(cfg, task.code, "verify", v.version),
    payload: {
      verify_design_id: v.id, verify_version: v.version, return_stage: task.stage,
      check_ids: [...new Set([...(opts.checkIds ?? []), ...(opts.fingerprints ?? []).map((f) => f.checkId)])],
      fingerprints: opts.fingerprints ?? [],
    },
  });
  await setStage(w, task, "verify_design", `测试有改动：${reason}（${card.code}）`);
  return card;
}

export const cardLabel = (type: string) => CARD_TYPE_LABEL[type] ?? type;
