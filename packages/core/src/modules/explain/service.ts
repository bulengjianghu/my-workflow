import { readFile } from "node:fs/promises";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { glossaryOf } from "./glossary.ts";
import { lintExplain, type LintResult } from "./lint.ts";
import { forgeById } from "../../forge/index.ts";

/** 图解核对的任务上下文（K3）：检查项编号、名词表；改动规模只回显（S5 起不再核篇幅下限）。 */

export const activeCheckCodes = async (q: Queryable, taskId: string): Promise<string[]> =>
  (await q.query<{ code: string }>(`select code from "check" where task_id = $1 and status = 'active' order by code`, [taskId])).rows.map((r) => r.code);

/**
 * 任务当前开着的 MR 的改动规模；没有 MR 或取不到返回 null。
 * S5 起图解核对不再用它（不核篇幅下限）；plan_submit 仍在调用，只为把改动规模回显进核对结果，可以去掉。
 */
export async function openMrChanges(deps: ServiceDeps, taskId: string): Promise<{ files: number; lines: number | null } | null> {
  const r = await deps.db.query<{ mr_iid: number; gitlab_path: string; project_id: string }>(
    `select m.mr_iid, p.gitlab_path, m.project_id from task_mr m join project p on p.id = m.project_id where m.task_id = $1 and m.state = 'opened' order by m.mr_iid desc limit 1`,
    [taskId],
  );
  const m = r.rows[0];
  if (!m) return null;
  try {
    return await (await forgeById(deps, m.project_id)).getMrDiffStat(m.gitlab_path, m.mr_iid);
  } catch {
    return null;
  }
}

export async function lintForTask(q: Queryable, task: { id: string; project_id: string }, html: string, changes: { files: number; lines: number | null } | null): Promise<LintResult> {
  const { entries } = await glossaryOf(q, task.project_id);
  return lintExplain(html, { glossary: entries, checks: await activeCheckCodes(q, task.id), changes });
}

/** 存档的图解文件读回来（读不到返回 null） */
export const readExplainFile = (file: string): Promise<string | null> => readFile(file, "utf8").catch(() => null);
