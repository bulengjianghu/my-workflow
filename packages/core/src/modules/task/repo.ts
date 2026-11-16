import { Card, Lead, Project, Task } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Tier } from "../../domain/enums.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { z } from "zod";

/**
 * W1 各模块共用的查找：项目可省略（编号在全部项目里唯一时直接用），任务 / 线索 / 卡按编号查。
 * 只放读；写在各模块 service。
 */

/** 任务行（0001 + 0101 加的列） */
export const TaskRow = Task.extend({
  summary: z.string().nullable(),
  scope: z.object({ do: z.array(z.string()).optional(), not: z.array(z.string()).optional() }).passthrough(),
  priority: z.enum(["high", "medium", "low"]).nullable(),
  priority_reason: z.string().nullable(),
  rule_tier: z.enum(["large", "medium", "small", "tiny"]).nullable(),
});
export type TaskRow = z.infer<typeof TaskRow>;

export const CardRow = Card.extend({ payload: z.record(z.string(), z.unknown()) });
export type CardRow = z.infer<typeof CardRow>;

export const TIER_RANK: Record<Tier, number> = { tiny: 0, small: 1, medium: 2, large: 3 };
export const TIER_LABEL: Record<Tier, string> = { large: "大", medium: "中", small: "小", tiny: "极小" };
export const maxTier = (a: Tier, b: Tier): Tier => (TIER_RANK[a] >= TIER_RANK[b] ? a : b);

export async function projectById(q: Queryable, id: string): Promise<Project> {
  const r = await q.query("select * from project where id = $1", [id]);
  return Project.parse(r.rows[0]);
}

/** 按 key 找项目；不给 key 且只登记了一个项目时用它。 */
export async function resolveProject(q: Queryable, key?: string | null): Promise<Project> {
  if (key) {
    const r = await q.query("select * from project where key = $1", [key]);
    if (!r.rows[0]) throw notFound(`项目 ${key}`, "项目 key 如 h5player；用 gix3 doctor 看已登记项目");
    return Project.parse(r.rows[0]);
  }
  const r = await q.query("select * from project order by created_at limit 2");
  if (r.rows.length === 1) return Project.parse(r.rows[0]);
  if (r.rows.length === 0) throw new GixError("no_project", "还没有登记项目", "先登记项目：gix3 project add <key> <gitlab_path> [--repo <本机仓库路径>]（或 deploy/gix3.sh project …）");
  throw new GixError("bad_input", "没给项目，且登记了不止一个项目", "入参加 project（如 h5player）；gix3 project list 看已登记的");
}

/** 按编号在项目内（或全部项目里唯一地）找一行；table 只取本文件内的常量。 */
async function byCode<T>(q: Queryable, table: "task" | "lead" | "card", code: string, projectKey: string | null | undefined, what: string, hint: string, parse: (row: unknown) => T): Promise<T> {
  const c = code.trim().toUpperCase();
  const r = projectKey
    ? await q.query(`select t.* from ${table} t join project p on p.id = t.project_id where p.key = $1 and t.code = $2`, [projectKey, c])
    : await q.query(`select t.* from ${table} t where t.code = $1 limit 2`, [c]);
  if (r.rows.length === 0) throw notFound(`${what} ${c}`, hint);
  if (r.rows.length > 1) throw new GixError("bad_input", `${what} ${c} 在多个项目里都有`, "入参加 project（如 h5player）");
  return parse(r.rows[0]);
}

export const resolveTask = (q: Queryable, code: string, projectKey?: string | null) =>
  byCode(q, "task", code, projectKey, "任务", "用 task_list 查任务编号（R-n / B-n）", (x) => TaskRow.parse(x));
export const resolveLead = (q: Queryable, code: string, projectKey?: string | null) =>
  byCode(q, "lead", code, projectKey, "线索", "用 lead_list 查线索编号（L-n）", (x) => Lead.parse(x));
export const resolveCard = (q: Queryable, code: string, projectKey?: string | null) =>
  byCode(q, "card", code, projectKey, "卡", "用 card_list 查待确认卡（K-n）", (x) => CardRow.parse(x));

export async function taskById(q: Queryable, id: string): Promise<TaskRow> {
  const r = await q.query("select * from task where id = $1", [id]);
  if (!r.rows[0]) throw notFound(`任务 ${id}`);
  return TaskRow.parse(r.rows[0]);
}

/** 加行锁读任务（写事务里推进阶段前用，防并发确认两张卡） */
export async function lockTask(q: Queryable, id: string): Promise<TaskRow> {
  const r = await q.query("select * from task where id = $1 for update", [id]);
  if (!r.rows[0]) throw notFound(`任务 ${id}`);
  return TaskRow.parse(r.rows[0]);
}

export async function pendingCards(q: Queryable, taskId: string): Promise<CardRow[]> {
  const r = await q.query("select * from card where task_id = $1 and status = 'pending' order by no", [taskId]);
  return r.rows.map((x) => CardRow.parse(x));
}

/** 依赖状态：被依赖任务的编号、阶段、是否已合入（阶段到 merge 及以后算合入） */
export async function dependencies(q: Queryable, taskId: string) {
  const r = await q.query<{ code: string; title: string; stage: string }>(
    `select t.code, t.title, t.stage from task_dependency d join task t on t.id = d.depends_on where d.task_id = $1 order by t.code`,
    [taskId],
  );
  return r.rows.map((d) => ({ ...d, merged: ["merge", "accept", "done"].includes(d.stage) }));
}

export async function issuesOf(q: Queryable, taskId: string) {
  const r = await q.query<{ role: string; issue_iid: number; issue_url: string | null }>(
    "select role, issue_iid, issue_url from task_issue where task_id = $1 order by role, issue_iid",
    [taskId],
  );
  return r.rows;
}
