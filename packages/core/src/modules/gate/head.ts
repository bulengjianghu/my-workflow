import type { ServiceDeps } from "../../context.ts";
import type { Project } from "../../domain/entities.ts";
import { PortError, type GlPipeline } from "../../ports/index.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { forgeName, forgeOf, mrRef } from "../../forge/index.ts";

/**
 * 合入请求头提交（决策 R-D12）：先问托管端（GitLab / GitHub）；不通（PortError：403 / 断网 / 超时）时退回 GIX 自己记下的头提交——
 * 优先最近一次「从托管端实时核对过」的门判（gate_decision.head_source 为空），没有再用 task_mr.head_sha（round_report 登记 / 对账回写）。
 * 回退的提交必须在本机仓库里存在。调用方不能指定提交号。托管端明确说没有这个合入请求（404）不回退。
 */

export interface HeadSource {
  /**
   * gitlab = 托管端实时（枚举值沿用旧名，GitLab 和 GitHub 实时读到都是它）；gix_record = 托管端不通时用 GIX 记录回退；
   * local = 本地托管（本机仓库实时，融合 W1 收尾 G-4）
   */
  source: "gitlab" | "gix_record" | "local";
  /** 回退时：取自哪条记录 */
  record?: "gate_decision" | "task_mr";
  recorded_at?: string | null;
  /** 回退原因（托管端的报错） */
  reason?: string;
  /** 两处记录不一致时另一处的值（给人看） */
  other_record?: { record: "task_mr" | "gate_decision"; sha: string } | null;
  /** 回退提交在本机仓库里存在（gitlab 来源不核） */
  local_present?: boolean;
}

export interface MrHead {
  sha: string;
  state: "opened" | "merged" | "closed";
  source: HeadSource;
  /** 实时核对时合入请求详情里的 head_pipeline（合并结果流水线挂在这里；回退时没有） */
  head_pipeline?: GlPipeline | null;
}

/** where = 托管端名字；只有回退记录时才有话 */
export const headNote = (s: HeadSource | null | undefined, where: string = "GitLab"): string =>
  s && s.source === "gix_record" ? `头提交未经 ${where} 实时核对（${where} 不通，用 GIX 记录的${s.record === "gate_decision" ? "上次门判核对过的" : "汇报登记的"}头提交）` : "";

export async function resolveMrHead(deps: ServiceDeps, project: Project, mrIid: number): Promise<MrHead> {
  const where = forgeName(project);
  const what = mrRef(project, mrIid);
  /** 「等托管端恢复」怎么说：GitLab 要切内网，GitHub 不用 */
  const reach = project.forge === "github" ? `等 ${where} 可达后重试` : `等 ${where} 可达（切内网）后重试`;
  let err: PortError;
  try {
    const mr = await forgeOf(deps, project).getMr(project.gitlab_path, mrIid);
    if (!mr) throw notFound(`合入请求 ${what}`, "核对合入请求编号");
    return { sha: mr.sha.toLowerCase(), state: mr.state, source: { source: "gitlab" }, head_pipeline: mr.head_pipeline ?? null };
  } catch (e) {
    if (!(e instanceof PortError)) throw e;
    err = e;
  }
  const g = (
    await deps.db.query<{ head_sha: string; created_at: string }>(
      `select head_sha, created_at from gate_decision where project_id = $1 and mr_iid = $2 and head_source is null order by created_at desc limit 1`,
      [project.id, mrIid],
    )
  ).rows[0];
  const m = (await deps.db.query<{ head_sha: string | null; state: string; updated_at: string }>(`select head_sha, state, updated_at from task_mr where project_id = $1 and mr_iid = $2`, [project.id, mrIid])).rows[0];
  const pick = g ? { sha: g.head_sha, record: "gate_decision" as const, at: g.created_at } : m?.head_sha ? { sha: m.head_sha, record: "task_mr" as const, at: m.updated_at } : null;
  if (!pick) throw new GixError("port_error", `${err.message}；GIX 也没记下合入请求 ${what} 的头提交，没法回退`, `${reach}；或先 round_report 登记 head_sha`);
  const other = g && m?.head_sha && m.head_sha.toLowerCase() !== g.head_sha.toLowerCase() ? { record: "task_mr" as const, sha: m.head_sha } : null;
  const sha = pick.sha.toLowerCase();
  let present = false;
  if (project.local_repo_path)
    try {
      const r = await deps.ports.gitLocal.revParse(project.local_repo_path, sha);
      present = !!r && r.toLowerCase().startsWith(sha.slice(0, 7));
    } catch {
      present = false;
    }
  if (!present)
    throw new GixError(
      "env_error",
      `${where} 不通（${err.message}），GIX 记录的头提交 ${sha.slice(0, 8)} 在本机仓库${project.local_repo_path ? "里不存在" : "没登记"}，没法回退`,
      project.local_repo_path ? `在 ${project.local_repo_path} 里 git fetch 到这个提交，或${reach}` : `用 gix3.sh project add 登记本机仓库，或${reach}`,
    );
  return {
    sha,
    state: ((m?.state as MrHead["state"]) ?? "opened"),
    source: { source: "gix_record", record: pick.record, recorded_at: pick.at, reason: err.message, other_record: other, local_present: true },
  };
}
