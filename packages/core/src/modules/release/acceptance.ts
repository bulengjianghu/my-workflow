import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Project } from "../../domain/entities.ts";
import type { TaskStatus, VerdictState } from "../../domain/enums.ts";
import { setTaskStatus } from "../../repo/task.ts";
import { runWrite } from "../../write/run-write.ts";
import { listChecks } from "../evidence/repo.ts";
import { judgeCheck, latestPackageFp, type CheckVerdict } from "../verdict/service.ts";
import { forgeById, forgeHasCi } from "../../forge/index.ts";
import { isLegacyGate } from "../task/gate-legacy.ts";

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
    await q.query<{ mr_iid: number; head_sha: string | null; state: string; gitlab_path: string; project_id: string }>(
      `select m.mr_iid, m.head_sha, m.state, p.gitlab_path, m.project_id from task_mr m join project p on p.id = m.project_id
        where m.task_id = $1 order by (m.state = 'merged') desc, m.updated_at desc, m.mr_iid desc limit 1`,
      [taskId],
    )
  ).rows[0];
  let head = m?.head_sha ?? null;
  let state = m?.state ?? null;
  if (m) {
    try {
      const mr = await (await forgeById(deps, m.project_id)).getMr(m.gitlab_path, m.mr_iid);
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

/**
 * Codex r5 J4：合入前检查项与门判同一证据匹配规则——取判定对象 MR 最近一次门判，有效（新规则、判的是现在的头提交）时
 * 用它选中的流水线（gate_decision.pipeline 的 pipeline_sha / pipeline_id）核 CI 证据；那次没选出流水线 = null（CI 证据不算）。
 * 本地托管不核（与门判一致）；没有有效门判时不核（undefined，按源头 SHA 判，重判门后自然对上）。
 */
export async function gateCiMatch(q: Queryable, taskId: string, subject: GateSubject): Promise<{ ciTestedSha?: string | null; ciPipelineId?: number | null }> {
  if (subject.mr_iid === null || !subject.head_sha) return {};
  const r = (
    await q.query<{ head_sha: string; pipeline: { pipeline_id?: unknown; pipeline_sha?: unknown } | null; rules_version: number | null; missing: unknown; forge: Project["forge"] }>(
      `select d.head_sha, d.pipeline, d.rules_version, d.missing, p.forge from gate_decision d join task t on t.id = d.task_id join project p on p.id = t.project_id
        where d.task_id = $1 and d.mr_iid = $2 order by d.created_at desc, d.id desc limit 1`,
      [taskId, subject.mr_iid],
    )
  ).rows[0];
  // 没有 CI 的托管端（本地托管 / GitHub）门判不选流水线，没有可匹配的 CI 证据
  if (!r || !forgeHasCi(r) || isLegacyGate(r) || r.head_sha.toLowerCase() !== subject.head_sha.toLowerCase()) return {};
  const id = Number(r.pipeline?.pipeline_id);
  const sha = typeof r.pipeline?.pipeline_sha === "string" && r.pipeline.pipeline_sha ? r.pipeline.pipeline_sha : null;
  if (!Number.isInteger(id) || id <= 0 || !sha) return { ciTestedSha: null, ciPipelineId: null };
  return { ciTestedSha: sha, ciPipelineId: id };
}

export async function taskGateVerdicts(q: Queryable, deps: ServiceDeps, taskId: string, opts: { packageFp?: string | null; matchGate?: boolean } = {}) {
  const subject = await taskSubject(q, deps, taskId, opts);
  const checks = await listChecks(q, taskId);
  const ci = opts.matchGate ? await gateCiMatch(q, taskId, subject) : {};
  const pre: CheckVerdict[] = [];
  const post: CheckVerdict[] = [];
  for (const c of checks) {
    const pm = c.run_when === "pre_merge";
    const v = await judgeCheck(q, c, { headSha: subject.head_sha, packageFp: subject.package_fingerprint, ...(pm ? ci : {}) });
    (pm ? pre : post).push(v);
  }
  return { subject, pre_merge: pre, post_merge: post, pre_merge_summary: summarize(pre), accept_summary: summarize(post) };
}

/**
 * 合入后的事实更新（K1；原 F1-8 阶段推进）：对账同步到 MR 已合入后、round_report / evidence_fetch 之后都调一次。
 * - 有已合入的合入请求（task_mr.state = 'merged'）且任务还是 open → merged；
 * - merged 且「合入后验收」检查项全部通过（W2 六状态；没有合入后项也算通过）→ done。
 * 判定对象：合入时的头提交；包指纹 = 任务所在发版的候选包，没有发版用最近登记的包。
 */
export async function advanceAfterMerge(deps: ServiceDeps, taskId: string): Promise<string[]> {
  const t = (
    await deps.db.query<{ id: string; code: string; project_id: string; status: TaskStatus; mr_iid: number | null }>(
      `select t.id, t.code, t.project_id, t.status,
              (select m.mr_iid from task_mr m where m.task_id = t.id and m.state = 'merged' order by m.merged_at desc nulls last limit 1) as mr_iid
         from task t where t.id = $1`,
      [taskId],
    )
  ).rows[0];
  if (!t || t.mr_iid === null || !["open", "merged"].includes(t.status)) return [];
  const rel = await deps.db.query<{ candidate_fingerprint: string | null }>(
    `select r.candidate_fingerprint from release_task rt join release r on r.id = rt.release_id where rt.task_id = $1 and r.candidate_fingerprint is not null order by r.created_at desc limit 1`,
    [taskId],
  );
  const g = await taskGateVerdicts(deps.db, deps, taskId, rel.rows[0] ? { packageFp: rel.rows[0].candidate_fingerprint } : {});
  const accepted = g.post_merge.every((v) => v.state === "pass");
  return runWrite(deps.db, { kind: "system", id: "advance" }, { action: "task.advance", projectId: t.project_id }, async (w) => {
    const moved: string[] = [];
    let cur = (await w.tx.query<{ id: string; project_id: string; status: TaskStatus }>("select id, project_id, status from task where id = $1 for update", [taskId])).rows[0]!;
    const go = async (to: TaskStatus, why: string) => {
      await setTaskStatus(w, cur, to, why);
      cur = { ...cur, status: to };
      moved.push(to);
    };
    if (cur.status === "open") await go("merged", `合入请求 !${t.mr_iid} 已合入`);
    if (accepted && cur.status === "merged") await go("done", g.post_merge.length ? `合入后验收 ${g.post_merge.length} 项全部通过` : "没有合入后验收项");
    return moved;
  });
}

/** 某项目所有「有已合入 MR、还没完」的任务各更新一次（对账调） */
export async function advanceMergedTasks(deps: ServiceDeps, projectId: string): Promise<Array<{ task: string; moved: string[] }>> {
  const r = await deps.db.query<{ id: string; code: string }>(
    `select t.id, t.code from task t where t.project_id = $1 and t.status in ('open','merged')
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
