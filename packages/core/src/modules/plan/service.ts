import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import { actorText } from "../../domain/actor.ts";
import { PlanDoc } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { lockTask, projectById, type TaskRow } from "../task/repo.ts";
import { ensureRuleChecks } from "./checks.ts";
import { explainUrl, firstSentence, saveExplain, taskSlug } from "./explain.ts";
import { lintForTask } from "../explain/service.ts";
import type { LintResult } from "../explain/lint.ts";

/**
 * 方案档案（K1，X3）：plan_submit = 上报 / 更新方案，可多次调，每次追加一版（只追加、不锁定、不出卡）。
 * 合入审阅取最新版；历次版本在过程里看。
 */

export const Rejected = z.object({ option: z.string().min(1).describe("放弃的方案"), why: z.string().min(1).describe("为什么放弃") });

export const latestPlanDoc = async (q: Queryable, taskId: string): Promise<PlanDoc | null> => {
  const r = await q.query("select * from plan_doc where task_id = $1 order by version desc limit 1", [taskId]);
  return r.rows[0] ? PlanDoc.parse(r.rows[0]) : null;
};

export const planHistory = async (q: Queryable, taskId: string): Promise<PlanDoc[]> =>
  (await q.query("select * from plan_doc where task_id = $1 order by version", [taskId])).rows.map((x) => PlanDoc.parse(x));

/** 对外的方案档案一版 */
export function planDocView(cfg: ServiceDeps["config"], projectKey: string, t: Pick<TaskRow, "issue_iid" | "code">, d: PlanDoc, full = true) {
  const base = {
    version: d.version,
    summary: d.summary,
    explain_url: d.explain_path ? explainUrl(cfg, projectKey, taskSlug(t), d.version) : null,
    explain_sha256: d.explain_sha256,
    impact_paths: d.impact_paths,
    created_by: d.created_by,
    created_at: d.created_at,
  };
  const lint = (d.explain_lint ?? null) as LintResult | null;
  const check = lint ? { ok: lint.ok, size: lint.size, words: lint.words, limit: lint.limit, problems: lint.problems.length } : null;
  return full ? { ...base, explain_lint: lint, body: d.body, rejected: d.rejected, ask_codes: d.ask_codes, legacy: d.legacy } : { ...base, explain_check: check };
}

export interface PlanSubmitInput {
  body: string;
  impact_paths: string[];
  summary?: string;
  rejected?: Array<z.infer<typeof Rejected>>;
  asks?: string[];
  explain_html?: string;
  explain_sha256?: string;
  /** K3：核对篇幅下限用的改动规模（handler 在事务外取开着的合入请求的；没有为 null） */
  lint_changes?: { files: number; lines: number | null } | null;
}

export async function submitPlan(w: WriteScope, deps: ServiceDeps, taskId: string, i: PlanSubmitInput): Promise<{ doc: PlanDoc; rule_added: string[]; lint: LintResult | null }> {
  const task = await lockTask(w.tx, taskId);
  if (["done", "dropped", "shelved"].includes(task.status))
    throw new GixError("task_closed", `${task.code} 已是「${task.status}」，不再收方案`, "要接着做先让人把任务改回进行中（task_set_status）");
  const project = await projectById(w.tx, task.project_id);
  const asks: string[] = [];
  for (const a of i.asks ?? []) {
    const code = a.trim().toUpperCase();
    const c = await w.tx.query("select 1 from card where task_id = $1 and code = $2 and type = 'ask'", [task.id, code]);
    if (!c.rows[0]) throw new GixError("bad_input", `${code} 不是 ${task.code} 的发问卡`, "asks 填这个任务上 ask_human 返回的卡号 K-n");
    asks.push(code);
  }
  const n = ((await w.tx.query<{ v: number }>("select coalesce(max(version), 0)::int as v from plan_doc where task_id = $1", [task.id])).rows[0]!.v) + 1;
  const explainPath = i.explain_html ? await saveExplain(deps.config, project.key, taskSlug(task), n, i.explain_html) : null;
  const summary = i.summary?.trim() || (i.explain_html ? firstSentence(i.explain_html) : null);
  const r = await w.tx.query(
    `insert into plan_doc(task_id, version, body, summary, explain_path, explain_sha256, impact_paths, rejected, ask_codes, created_by, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [task.id, n, i.body, summary, explainPath, i.explain_sha256 ?? null, i.impact_paths, JSON.stringify(i.rejected ?? []), asks, actorText(w.actor), deps.now().toISOString()],
  );
  const doc = PlanDoc.parse(r.rows[0]);
  w.emit({
    action: "plan.submit",
    projectId: task.project_id,
    subjectType: "plan_doc",
    subjectId: doc.id,
    payload: { task_id: task.id, task: task.code, version: n, impact_paths: i.impact_paths, rejected: (i.rejected ?? []).length, asks, explain_sha256: i.explain_sha256 ?? null },
  });
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  const rule_added = await ensureRuleChecks(w, task);
  // K3（X7）：规则要求项补上后再核图解（引用的检查项要存在），结果回填进这一版（plan_doc 唯一允许的一次更新）
  let lint: LintResult | null = null;
  if (i.explain_html) {
    lint = await lintForTask(w.tx, task, i.explain_html, i.lint_changes ?? null);
    await w.tx.query("update plan_doc set explain_lint = $2 where id = $1", [doc.id, JSON.stringify(lint)]);
    doc.explain_lint = lint as unknown as Record<string, unknown>;
    w.emit({ action: "explain.lint", projectId: task.project_id, subjectType: "plan_doc", subjectId: doc.id, payload: { task: task.code, version: n, ok: lint.ok, size: lint.size, words: lint.words, limit: lint.limit, problems: lint.problems.map((p) => p.kind) } });
  }
  return { doc, rule_added, lint };
}
