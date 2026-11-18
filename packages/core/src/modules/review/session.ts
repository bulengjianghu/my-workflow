import type { Queryable } from "../../db/pool.ts";
import type { ReviewerKind } from "../../ports/reviewer.ts";
import { GixError } from "../../tools/result.ts";

/**
 * GIX 分配的审核会话号（review_run.session_id，形如 review-<run 前 8 位>）。
 * 精简改造审核第 1 轮 F4 / F5：一期只防出错不防伪造（R-D9），但会话号一旦属于某次 review_run，
 * 就只能给那次审核用：只能写那个任务、只能在那次审核还在跑时写、只能调只读工具和审核者要写的两个工具。
 */

/** GIX 拉起的审核者要写的 gix3 工具（与 server/src/adapters/local-reviewer.ts 的 REVIEW_WRITE_TOOLS 同一份） */
export const REVIEWER_WRITE_TOOLS = ["review_finding_add", "review_done"] as const;

export interface ReviewSessionRun {
  id: string;
  task_id: string;
  status: string;
  prompt: string;
  reviewer: ReviewerKind;
}

/** 会话号 → GIX 分配它的那次 review_run（不论状态）；不是 GIX 分配的返回 null */
export async function runBySession(q: Queryable, sessionId: string, lock = false): Promise<ReviewSessionRun | null> {
  if (!sessionId) return null;
  const r = await q.query<ReviewSessionRun>(`select id, task_id, status, prompt, reviewer from review_run where session_id = $1${lock ? " for update" : ""}`, [sessionId]);
  return r.rows[0] ?? null;
}

/**
 * 会话号属于某次 review_run 时，要求目标任务就是那次审核的任务、且那次审核还在跑；否则拒（不退回普通自报路径）。
 * 不是 GIX 分配的会话号返回 null（走普通自报路径）。
 * 在写事务里调：锁住那次 review_run 行，与 GIX 收尾（execute 里同样 for update）排队——收尾先提交的，这里重读到已结束而拒；
 * 这里先提交的，收尾再数意见时数得到它（回执随后要改这一行，用 for update 免得两次回执互相升级锁死锁）。
 */
export async function requireLiveReviewSession(q: Queryable, sessionId: string, taskId: string, taskCode: string): Promise<ReviewSessionRun | null> {
  const run = await runBySession(q, sessionId, true);
  if (!run) return null;
  const code = `RV-${run.id.slice(0, 8)}`;
  if (run.task_id !== taskId)
    throw new GixError("review_session_mismatch", `审核会话号 ${sessionId} 是 ${code} 的，不是 ${taskCode} 的审核`, "审核者只给拉起自己的那个任务记意见 / 交回执；别的任务的问题写进自己的回复里，由执行者转成线索");
  if (run.status !== "running")
    throw new GixError("review_session_closed", `审核会话 ${sessionId}（${code}）已结束（${run.status}），不再收意见和回执`, "这次审核已经收尾；要补意见请执行者重调 review_run 审下一轮，或由人用人工意见记下");
  return run;
}

/**
 * F5：会话号属于某次 review_run 的调用方（GIX 拉起的审核者）只许调只读工具和 REVIEWER_WRITE_TOOLS；其他写工具一律拒。
 * 返回拒绝原因；放行返回 null。
 */
export async function reviewerToolDenied(q: Queryable, sessionIds: string[], tool: { name: string; readOnly?: boolean }): Promise<GixError | null> {
  if (tool.readOnly || (REVIEWER_WRITE_TOOLS as readonly string[]).includes(tool.name)) return null;
  for (const sid of new Set(sessionIds.filter(Boolean))) {
    const run = await runBySession(q, sid);
    if (run)
      return new GixError(
        "forbidden",
        `审核会话 ${sid}（RV-${run.id.slice(0, 8)}）是 GIX 拉起的只读审核者，不能调 ${tool.name}`,
        `审核者只能读（task_get 等只读工具）、记意见（review_finding_add）、交完成回执（review_done）；下结论、汇报等由执行者做`,
        undefined,
        "unsupported",
      );
  }
  return null;
}
