import { Task } from "../domain/entities.ts";
import type { Stage } from "../domain/enums.ts";
import type { Queryable } from "../db/pool.ts";
import type { WriteScope } from "../write/run-write.ts";
import { notFound } from "../tools/result.ts";

/** 共享读写：任务按编号查找、阶段推进。阶段只经 setStage 改（统一记 task.stage 事件，统计靠它）。 */

export async function findTaskByCode(q: Queryable, projectId: string, code: string): Promise<Task | null> {
  const r = await q.query("select * from task where project_id = $1 and code = $2", [projectId, code]);
  return r.rows[0] ? Task.parse(r.rows[0]) : null;
}

export async function getTaskByCode(q: Queryable, projectId: string, code: string): Promise<Task> {
  const t = await findTaskByCode(q, projectId, code);
  if (!t) throw notFound(`任务 ${code}`, "用 task_list 查任务编号（R-n / B-n）");
  return t;
}

/** 改阶段并记事件 task.stage（payload: from / to / reason）。同阶段不记。 */
export async function setStage(w: WriteScope, task: Pick<Task, "id" | "project_id" | "stage">, to: Stage, reason: string): Promise<void> {
  if (task.stage === to) return;
  await w.tx.query("update task set stage = $2, updated_at = now() where id = $1", [task.id, to]);
  w.emit({ action: "task.stage", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { from: task.stage, to, reason } });
}
