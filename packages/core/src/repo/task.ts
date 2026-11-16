import { Task } from "../domain/entities.ts";
import type { TaskStatus } from "../domain/enums.ts";
import type { Queryable } from "../db/pool.ts";
import type { WriteScope } from "../write/run-write.ts";
import { notFound } from "../tools/result.ts";

/**
 * 共享读写：任务按编号查找、存的事实改动（K1：没有阶段，只有事实；open / merged / done / dropped / shelved）。
 * 事实只经 setTaskStatus 改（统一记 task.status 事件，统计靠它）。
 */

export async function findTaskByCode(q: Queryable, projectId: string, code: string): Promise<Task | null> {
  const r = await q.query("select * from task where project_id = $1 and code = $2", [projectId, code]);
  return r.rows[0] ? Task.parse(r.rows[0]) : null;
}

export async function getTaskByCode(q: Queryable, projectId: string, code: string): Promise<Task> {
  const t = await findTaskByCode(q, projectId, code);
  if (!t) throw notFound(`任务 ${code}`, "任务号就是 issue 号，如 #104；用 task_list 查");
  return t;
}

/** 改存的事实并记事件 task.status（payload: from / to / reason）。相同不记。 */
export async function setTaskStatus(w: WriteScope, task: Pick<Task, "id" | "project_id" | "status">, to: TaskStatus, reason: string): Promise<void> {
  if (task.status === to) return;
  await w.tx.query("update task set status = $2, updated_at = now() where id = $1", [task.id, to]);
  w.emit({ action: "task.status", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, from: task.status, to, reason } });
}
