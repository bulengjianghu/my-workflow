import type { Queryable } from "../../db/pool.ts";
import type { TaskState, TaskStatus } from "../../domain/enums.ts";

/**
 * 任务事实态（K1，X1）：不靠「推进」，从事实算。
 * - 存的事实 status：open / merged / done / dropped / shelved（合入、验收、人说不做 / 先放着时改）；
 * - status = open 时再看：有未答的发问卡 → waiting_human；有开着的合入请求 → in_review；否则 open。
 */
export const STATE_LABEL: Record<TaskState, string> = {
  open: "进行中",
  waiting_human: "等你",
  in_review: "审阅中",
  merged: "已合入",
  done: "完成",
  dropped: "不做",
  shelved: "先放着",
};

export const CLOSED_STATUSES: TaskStatus[] = ["done", "dropped", "shelved"];

export interface StateFacts {
  status: TaskStatus;
  /** 未答的发问卡数 */
  pending_asks: number;
  /** 开着的合入请求数 */
  open_mrs: number;
}

export function stateOf(f: StateFacts): TaskState {
  if (f.status !== "open") return f.status;
  if (f.pending_asks > 0) return "waiting_human";
  if (f.open_mrs > 0) return "in_review";
  return "open";
}

export async function stateFactsOf(q: Queryable, taskId: string, status: TaskStatus): Promise<StateFacts> {
  const r = await q.query<{ asks: number; mrs: number }>(
    `select (select count(*)::int from card where task_id = $1 and type in ('ask', 'start') and status = 'pending') as asks,
            (select count(*)::int from task_mr where task_id = $1 and state = 'opened') as mrs`,
    [taskId],
  );
  return { status, pending_asks: r.rows[0]!.asks, open_mrs: r.rows[0]!.mrs };
}

export async function taskStateOf(q: Queryable, t: { id: string; status: TaskStatus }): Promise<{ state: TaskState; state_label: string }> {
  const s = stateOf(await stateFactsOf(q, t.id, t.status));
  return { state: s, state_label: STATE_LABEL[s] };
}
