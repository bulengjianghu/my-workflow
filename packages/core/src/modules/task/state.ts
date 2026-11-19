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
  /** 还在生效的整单打回（第 17 版：整单打回 = 本轮结束、任务回到执行中，不再算审阅中） */
  whole_rejects?: number;
  /** P2：停在对话里等人的会话数（chat_wait） */
  chat_waits?: number;
}

export function stateOf(f: StateFacts): TaskState {
  if (f.status !== "open") return f.status;
  if (f.pending_asks > 0 || (f.chat_waits ?? 0) > 0) return "waiting_human";
  if (f.open_mrs > 0 && !f.whole_rejects) return "in_review";
  return "open";
}

export async function stateFactsOf(q: Queryable, taskId: string, status: TaskStatus): Promise<StateFacts> {
  const r = await q.query<{ asks: number; mrs: number; scoped: boolean; chat: boolean }>(
    `select (select count(*)::int from card where task_id = $1 and type in ('ask', 'start') and status = 'pending') as asks,
            exists (select 1 from information_schema.tables where table_schema = current_schema() and table_name = 'chat_wait') as chat,
            (select count(*)::int from task_mr where task_id = $1 and state = 'opened') as mrs,
            exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'feedback_reject' and column_name = 'scope') as scoped`,
    [taskId],
  );
  const { asks, mrs, scoped, chat } = r.rows[0]!;
  // 停在对话里等人：每个会话最后一条 wait / resume 是 wait（迁移 1030 之前的库没有这张表）
  const chats = chat
    ? (
        await q.query<{ n: number }>(
          `select count(*)::int as n from (select distinct on (session_id) kind from chat_wait where task_id = $1 and kind in ('wait', 'resume') order by session_id, at desc, n desc) x where kind = 'wait'`,
          [taskId],
        )
      ).rows[0]!.n
    : 0;
  // 整单打回只在有开着的合入请求时才影响事实态；迁移 1020 之前的库（迁移测试停在旧版本）没有这一列
  const rejs =
    mrs > 0 && scoped
      ? (
          await q.query<{ n: number }>(
            `select count(*)::int as n from feedback_reject r join review_finding f on f.id = r.finding_id
              where r.task_id = $1 and r.scope = 'whole' and r.withdrawn_at is null and f.conclusion = 'open'`,
            [taskId],
          )
        ).rows[0]!.n
      : 0;
  return { status, pending_asks: asks, open_mrs: mrs, whole_rejects: rejs, chat_waits: chats };
}

export async function taskStateOf(q: Queryable, t: { id: string; status: TaskStatus }): Promise<{ state: TaskState; state_label: string }> {
  const s = stateOf(await stateFactsOf(q, t.id, t.status));
  return { state: s, state_label: STATE_LABEL[s] };
}
