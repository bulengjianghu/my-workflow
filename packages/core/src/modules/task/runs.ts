import type { Queryable } from "../../db/pool.ts";

/**
 * 检查结果绑到实际运行记录（原型定稿验收项，codex）：每条检查项的结果按「提交 + 流水线 / 运行 + 检查项」读证据记录，
 * 当前头提交没有结果时说「运行中」或「当前提交尚无验证记录」，旧记录保留它自己的提交号和真实结果（失败的不会被说成通过）；
 * 回归：以前在别的提交上通过过（或审核时修过），当前头提交上失败了。纯函数 + 一次取数，view.ts 调。
 */

export type Outcome = "pass" | "fail" | "incomplete" | "env_error";
export interface RunRec {
  evidence_id: string;
  /** 这条记录验的提交（CI 是源头提交；没有为 null） */
  commit: string | null;
  /** 哪次运行：流水线 #id / 本机 runner RN-… / 人工 / 取证来源 */
  run: string;
  outcome: Outcome;
  at: string;
  source: string;
}
export interface HeadRun {
  commit: string | null;
  /** none = 当前提交尚无验证记录；running = 当前提交在跑、还没结果 */
  status: Outcome | "running" | "none";
  run: string | null;
  evidence_id: string | null;
}
export interface Regression {
  check: string;
  name: string;
  /** 上次通过的提交（只因审核修过而判回归时为 null） */
  passed_commit: string | null;
  passed_at: string | null;
  head: string;
  /** 当前提交上失败的那条证据 */
  fail_evidence: string | null;
  fail_run: string | null;
  /** 审核时修过这条（意见原文提到检查项编号且结论是「改了」） */
  fixed: { finding: string; commit: string | null; text: string } | null;
}

export const runLabel = (e: { source: string; job_ref: string | null; facts: Record<string, unknown> | null }): string => {
  const pid = e.facts?.pipeline_id;
  if (e.source === "ci" || pid) return pid ? `流水线 #${pid}` : (e.job_ref ?? "CI");
  if (e.source === "runner") return `本机 runner ${String(e.job_ref ?? "").replace(/^runner:/, "")}`.trim();
  if (e.source === "manual") return "人工";
  if (e.source === "remote") return `Remote ${e.job_ref ?? ""}`.trim();
  if (e.source === "local_smoke") return `本机冒烟 ${e.job_ref ?? ""}`.trim();
  return e.job_ref ?? e.source;
};

/** 每条检查项最近的运行记录（新在前，最多 8 条） */
export async function runsOf(q: Queryable, checkIds: string[]): Promise<Map<string, RunRec[]>> {
  const out = new Map<string, RunRec[]>();
  if (!checkIds.length) return out;
  const r = await q.query<{ id: string; check_id: string; commit_sha: string | null; source: string; job_ref: string | null; facts: Record<string, unknown> | null; outcome: Outcome; fetched_at: string }>(
    `select id, check_id, commit_sha, source, job_ref, facts, outcome, fetched_at from evidence where check_id = any($1::uuid[]) order by fetched_at desc, id desc`,
    [checkIds],
  );
  for (const e of r.rows) {
    const l = out.get(e.check_id) ?? [];
    if (l.length < 8) l.push({ evidence_id: e.id, commit: e.commit_sha ? e.commit_sha.toLowerCase() : null, run: runLabel(e), outcome: e.outcome, at: e.fetched_at, source: e.source });
    out.set(e.check_id, l);
  }
  return out;
}

/** 当前头提交在跑的检查项（本机 runner 在跑；或最近一次判这个头提交的门里流水线还在跑、该项走 CI） */
export async function runningOf(q: Queryable, taskId: string, head: string | null): Promise<{ runner: Set<string>; pipeline: boolean }> {
  if (!head) return { runner: new Set(), pipeline: false };
  const rr = await q.query<{ check_id: string }>(`select check_id from runner_run where task_id = $1 and lower(commit_sha) = lower($2) and status = 'running'`, [taskId, head]);
  const g = (await q.query<{ pipeline: { state?: string } | null }>(`select pipeline from gate_decision where task_id = $1 and lower(head_sha) = lower($2) order by created_at desc limit 1`, [taskId, head])).rows[0];
  return { runner: new Set(rr.rows.map((x) => x.check_id)), pipeline: g?.pipeline?.state === "running" };
}

/** 当前头提交上的结果：有记录按记录；没有时在跑 → running，否则 none（不拿旧提交的结果顶替） */
export function headRunOf(runs: RunRec[], head: string | null, running: boolean): HeadRun {
  const h = head?.toLowerCase() ?? null;
  const on = h ? runs.find((r) => r.commit === h) : undefined;
  if (on) return { commit: h, status: on.outcome, run: on.run, evidence_id: on.evidence_id };
  return { commit: h, status: running ? "running" : "none", run: null, evidence_id: null };
}

/** 审核意见里提到这个检查项编号（C3 不会匹配 C31） */
export const mentionsCheck = (text: string, code: string) => new RegExp(`(^|[^A-Za-z0-9])${code}(?![0-9])`).test(text);

/** 回归：当前头提交上失败，且以前在别的提交上通过过，或审核时修过 */
export function regressionOf(
  c: { code: string; name: string },
  runs: RunRec[],
  hr: HeadRun,
  findings: Array<{ id: string; text: string; conclusion: string; conclusion_detail: string | null; fix_commit: string | null }>,
): Regression | null {
  if (hr.status !== "fail" || !hr.commit) return null;
  const pass = runs.find((r) => r.outcome === "pass" && r.commit && r.commit !== hr.commit);
  const f = findings.find((x) => x.conclusion === "fixed" && (mentionsCheck(x.text, c.code) || mentionsCheck(x.conclusion_detail ?? "", c.code)));
  if (!pass && !f) return null;
  return {
    check: c.code,
    name: c.name,
    passed_commit: pass?.commit ?? null,
    passed_at: pass?.at ?? null,
    head: hr.commit,
    fail_evidence: hr.evidence_id,
    fail_run: hr.run,
    fixed: f ? { finding: f.id, commit: f.fix_commit, text: f.text } : null,
  };
}
