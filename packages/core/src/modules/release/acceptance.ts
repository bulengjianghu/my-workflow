import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Stage, VerdictState } from "../../domain/enums.ts";
import { setStage } from "../../repo/task.ts";
import { runWrite } from "../../write/run-write.ts";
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

/**
 * F1-8 合入后的阶段推进（对账同步到 MR 已合入后、round_report / evidence_fetch 之后都调一次）：
 * - 有已合入的合入请求（task_mr.state = 'merged'）且任务还在实现 / 审核与验证 → merge；
 * - 在 merge / accept 且「合入后验收」检查项全部通过（W2 六状态；没有合入后项也算通过）→ accept → done。
 * 判定对象：合入时的头提交；包指纹 = 任务所在发版的候选包，没有发版用最近登记的包。
 */
export async function advanceAfterMerge(deps: ServiceDeps, taskId: string): Promise<string[]> {
  const t = (
    await deps.db.query<{ id: string; code: string; project_id: string; stage: Stage; mr_iid: number | null }>(
      `select t.id, t.code, t.project_id, t.stage,
              (select m.mr_iid from task_mr m where m.task_id = t.id and m.state = 'merged' order by m.merged_at desc nulls last limit 1) as mr_iid
         from task t where t.id = $1`,
      [taskId],
    )
  ).rows[0];
  if (!t || t.mr_iid === null || !["implement", "review_verify", "merge", "accept"].includes(t.stage)) return [];
  const rel = await deps.db.query<{ candidate_fingerprint: string | null }>(
    `select r.candidate_fingerprint from release_task rt join release r on r.id = rt.release_id where rt.task_id = $1 and r.candidate_fingerprint is not null order by r.created_at desc limit 1`,
    [taskId],
  );
  const g = await taskGateVerdicts(deps.db, deps, taskId, rel.rows[0] ? { packageFp: rel.rows[0].candidate_fingerprint } : {});
  const accepted = g.post_merge.every((v) => v.state === "pass");
  return runWrite(deps.db, { kind: "system", id: "advance" }, { action: "task.advance", projectId: t.project_id }, async (w) => {
    const moved: string[] = [];
    let cur = (await w.tx.query<{ id: string; project_id: string; stage: Stage }>("select id, project_id, stage from task where id = $1 for update", [taskId])).rows[0]!;
    const go = async (to: Stage, why: string) => {
      await setStage(w, cur, to, why);
      cur = { ...cur, stage: to };
      moved.push(to);
    };
    if (cur.stage === "implement" || cur.stage === "review_verify") await go("merge", `合入请求 !${t.mr_iid} 已合入`);
    if (accepted && (cur.stage === "merge" || cur.stage === "accept")) {
      const why = g.post_merge.length ? `合入后验收 ${g.post_merge.length} 项全部通过` : "没有合入后验收项";
      if (cur.stage === "merge") await go("accept", why);
      await go("done", why);
    }
    return moved;
  });
}

/** 某项目所有「有已合入 MR、还没完」的任务各推进一次（对账调） */
export async function advanceMergedTasks(deps: ServiceDeps, projectId: string): Promise<Array<{ task: string; moved: string[] }>> {
  const r = await deps.db.query<{ id: string; code: string }>(
    `select t.id, t.code from task t where t.project_id = $1 and t.stage in ('implement','review_verify','merge','accept')
        and exists(select 1 from task_mr m where m.task_id = t.id and m.state = 'merged') order by t.code`,
    [projectId],
  );
  const out = [];
  for (const t of r.rows) {
    const moved = await advanceAfterMerge(deps, t.id);
    if (moved.length) out.push({ task: t.code, moved });
  }
  return out;
}
