import type { Queryable } from "../../db/pool.ts";

/**
 * 运行固化（验收项 b；决策 P3-D*）：每次检查运行开始时（GIX 第一次看到这次运行：判门选中流水线、取证、本机 runner 写证据），
 * 记下当时的验收集合、每项定义和取证方式。只插不改：之后的授权、撤销、检查项增删都不改写已经发生的运行。
 * 当前这一版缺结果的检查项，按实际原因说：「那次运行时还没有这一项」（not_in_run）或「这次没跑到」（not_run）。
 */

const HOW: Record<string, string> = {
  unit: "GitLab 自动测试报告（GIX 自己取）",
  local_smoke: "本机冒烟封存报告",
  iphone: "真机平台原始报告（按作业号取）",
  android: "真机平台原始报告（按作业号取）",
  manual: "人工勾选",
  regression: "回归场景报告",
  architecture: "本机替跑架构检查（arch gate）的原始输出",
};

export interface ScopeCheck {
  code: string;
  name: string;
  category: string;
  when: string;
  criteria: unknown;
  required_level: string | null;
  source: string;
  how: string;
}
export interface RunScope {
  commit: string;
  run: string;
  via: string;
  started_at: string;
  checks: ScopeCheck[];
}

/** 记一次运行的验收集合；同一运行（任务 + 提交 + 运行号）只记第一次 */
export async function recordRunScope(q: Queryable, taskId: string, commit: string | null | undefined, run: string, via: "gate" | "evidence" | "runner", at: string): Promise<void> {
  if (!commit) return;
  const cs = (
    await q.query<{ code: string; name: string; category: string; when: string; criteria: unknown; required_level: string | null; source: string; has_run: boolean }>(
      `select code, name, category, run_when as "when", criteria, required_level, source, (criteria ? 'run') as has_run
         from "check" where task_id = $1 and status = 'active' order by code`,
      [taskId],
    )
  ).rows;
  const checks: ScopeCheck[] = cs.map((c) => ({
    code: c.code, name: c.name, category: c.category, when: c.when, criteria: c.criteria, required_level: c.required_level, source: c.source,
    how: c.has_run ? "本机 runner 执行登记的命令" : (HOW[c.category] ?? c.category),
  }));
  await q.query(
    `insert into check_run_scope(task_id, commit_sha, run_ref, seen_via, started_at, checks) values ($1, lower($2), $3, $4, $5, $6)
     on conflict (task_id, commit_sha, run_ref) do nothing`,
    [taskId, commit, run, via, at, JSON.stringify(checks)],
  );
}

export async function runScopesOf(q: Queryable, taskId: string): Promise<RunScope[]> {
  const r = await q.query<{ commit_sha: string; run_ref: string; seen_via: string; started_at: string; checks: ScopeCheck[] }>(
    "select commit_sha, run_ref, seen_via, started_at, checks from check_run_scope where task_id = $1 order by started_at, id",
    [taskId],
  );
  return r.rows.map((x) => ({ commit: x.commit_sha, run: x.run_ref, via: x.seen_via, started_at: x.started_at, checks: x.checks }));
}

/** 当前头提交上没有结果的检查项为什么没有：那次运行时还没有这一项 / 这次没跑到；头提交上还没看到运行时为 null */
export function missingReasonOf(code: string, head: string | null, scopes: RunScope[], running: boolean): { reason: "not_in_run" | "not_run"; text: string; run: string } | null {
  if (!head || running) return null;
  const on = scopes.filter((s) => s.commit === head.toLowerCase());
  if (!on.length) return null;
  const last = on[on.length - 1]!;
  if (on.some((s) => s.checks.some((c) => c.code === code))) return { reason: "not_run", text: "这次没跑到", run: last.run };
  return { reason: "not_in_run", text: "那次运行时还没有这一项", run: last.run };
}
