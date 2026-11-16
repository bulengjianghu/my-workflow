import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { VerdictState } from "../../domain/enums.ts";
import { listChecks } from "../evidence/repo.ts";
import { judgeCheck, latestPackageFp, type CheckVerdict } from "../verdict/service.ts";

/**
 * 任务的「合入前」「任务验收」两道关口按 W2 六状态判（W1 遗留 3，W3 接线）。task_get 与 release_status 共用。
 * - 合入前：合入前检查项 × 判定对象（MR 头提交 / 包指纹）；
 * - 验收：合入后检查项 × 合入时的头提交 / 包指纹（发版时传候选包指纹）。
 * 只读：不去取证，不调 GitLab 以外的端口；GitLab 取 MR 头提交失败时退回 task_mr 记的头提交。
 */

export interface GateSubject {
  mr_iid: number | null;
  mr_state: string | null;
  head_sha: string | null;
  package_fingerprint: string | null;
}

export interface GateSummary {
  state: VerdictState | "none";
  total: number;
  passed: number;
  /** 不通过的检查项编号 + 状态 */
  not_passed: Array<{ code: string; state: VerdictState; reason: string }>;
}

export const summarize = (vs: CheckVerdict[]): GateSummary => {
  const bad = vs.filter((v) => v.state !== "pass");
  const order: VerdictState[] = ["conflict", "fail", "env_error", "incomplete", "missing"];
  const worst = order.find((s) => bad.some((v) => v.state === s));
  return {
    state: vs.length === 0 ? "none" : (worst ?? "pass"),
    total: vs.length,
    passed: vs.length - bad.length,
    not_passed: bad.map((v) => ({ code: v.code, state: v.state, reason: v.reason })),
  };
};

/** 任务的判定对象：优先已合入的 MR，其次最近登记的；头提交优先问 GitLab */
export async function taskSubject(q: Queryable, deps: ServiceDeps, taskId: string, opts: { packageFp?: string | null } = {}): Promise<GateSubject> {
  const m = (
    await q.query<{ mr_iid: number; head_sha: string | null; state: string; gitlab_path: string }>(
      `select m.mr_iid, m.head_sha, m.state, p.gitlab_path from task_mr m join project p on p.id = m.project_id
        where m.task_id = $1 order by (m.state = 'merged') desc, m.updated_at desc, m.mr_iid desc limit 1`,
      [taskId],
    )
  ).rows[0];
  let head = m?.head_sha ?? null;
  let state = m?.state ?? null;
  if (m) {
    try {
      const mr = await deps.ports.gitlab.getMr(m.gitlab_path, m.mr_iid);
      if (mr) [head, state] = [mr.sha, mr.state];
    } catch {
      /* 端口不可用：用 task_mr 记的头提交 */
    }
  }
  if (!head) {
    // 还没汇报 MR：用本任务最近一次 CI 证据的提交
    const e = await q.query<{ commit_sha: string }>(
      `select e.commit_sha from evidence e join "check" c on c.id = e.check_id where c.task_id = $1 and e.source = 'ci' and e.commit_sha is not null order by e.fetched_at desc, (select max(v.id) from event v where v.action = 'evidence.fetch' and v.payload->>'evidence_id' = e.id::text) desc nulls last limit 1`,
      [taskId],
    );
    head = e.rows[0]?.commit_sha ?? null;
  }
  return { mr_iid: m?.mr_iid ?? null, mr_state: state, head_sha: head, package_fingerprint: opts.packageFp ?? (await latestPackageFp(q, taskId)) };
}

export async function taskGateVerdicts(q: Queryable, deps: ServiceDeps, taskId: string, opts: { packageFp?: string | null } = {}) {
  const subject = await taskSubject(q, deps, taskId, opts);
  const checks = await listChecks(q, taskId);
  const pre: CheckVerdict[] = [];
  const post: CheckVerdict[] = [];
  for (const c of checks) {
    const v = await judgeCheck(q, c, { headSha: subject.head_sha, packageFp: subject.package_fingerprint });
    (c.run_when === "pre_merge" ? pre : post).push(v);
  }
  return { subject, pre_merge: pre, post_merge: post, pre_merge_summary: summarize(pre), accept_summary: summarize(post) };
}
