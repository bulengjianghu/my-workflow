import type { ServiceDeps } from "../context.ts";
import { Project as ProjectSchema, type Project } from "../domain/entities.ts";
import type { GitLabPort } from "../ports/gitlab.ts";
import { LocalForge } from "./local.ts";

export { LocalForge, LOCAL_IID_BASE, localBaseUrl, type LocalMrRow } from "./local.ts";
export { resolveMrPipeline, isMergeResultOf, mergeResultMismatch, isMrMergeRef, type MrPipelinePick } from "./mr-pipeline.ts";

/**
 * 按项目选托管端（决策 LF-D1）：project.forge = local → 本地托管；否则 GitLab（原行为）。
 * 只看项目配置，不按「GitLab 通不通」自动切换——gitlab 项目 GitLab 不通照样报错，不回退到本地（media-platform 另有 local_forbidden 兜底）。
 * 访问 issue / 合入请求 / 流水线的地方一律经这里取端口，不直接用 deps.ports.gitlab。
 */
export function forgeOf(deps: ServiceDeps, project: Project): GitLabPort {
  return project.forge === "local" ? new LocalForge(deps, project) : deps.ports.gitlab;
}

export const isLocalForge = (project: Pick<Project, "forge">): boolean => project.forge === "local";

/**
 * 目标分支写成本机 git 能直接用的引用（融合 W1 收尾 G-8；W2 裁决「本地托管的目标分支口径」）：
 * 本地托管 = 本机分支名；GitLab = `origin/<分支>`。执行机注入的 `$GIX_TARGET_REF` 和门回退到本机算改动文件都用它，口径一致。
 */
export const targetRefFor = (project: Pick<Project, "forge">, branch: string | null | undefined): string | null =>
  branch ? (isLocalForge(project) ? branch : `origin/${branch}`) : null;

/** 给人看的托管端名字（提示文字用） */
export const forgeName = (project: Pick<Project, "forge">): string => (project.forge === "local" ? "GIX 本地托管" : "GitLab");

/** 「人在哪里合入」的提示（门绿时给智能体 / 写进 issue 评论） */
export const mergeWhere = (project: Pick<Project, "forge" | "key">, mrIid: number): string =>
  project.forge === "local" ? `人在审阅页点合入，或运行 gix3 mr merge ${project.key} ${mrIid}（GIX 在本机仓库合入）` : "在 GitLab 点合入";

/** 按项目 id 取托管端（只有 id 的地方用） */
export async function forgeById(deps: ServiceDeps, projectId: string): Promise<GitLabPort> {
  const r = await deps.db.query("select * from project where id = $1", [projectId]);
  if (!r.rows[0]) return deps.ports.gitlab;
  return forgeOf(deps, ProjectSchema.parse(r.rows[0]));
}

/**
 * 本地托管项目领任务时给的做法约定（LF-D5：多智能体并发，各任务各用自己的分支和 worktree，不碰别人的、不碰目标分支）。
 * gitlab 项目返回 null。
 */
export function localWorkGuide(project: Project, task: { issue_iid: number | null; no: number }, existingBranch?: string | null) {
  if (project.forge !== "local" || !project.local_repo_path) return null;
  const n = task.issue_iid ?? task.no;
  const repo = project.local_repo_path.replace(/\/$/, "");
  // 融合 W1 收尾 G-5：分支名带项目 key（<项目 key>/<号>，不再写死 gix/）；已经建过合入请求的任务沿用它登记的分支，不让「继续做」换分支
  const branch = existingBranch || `${project.key}/${n}`;
  const worktree = `${repo.replace(/\/[^/]+$/, "")}/gix-wt/${project.key}-${n}`;
  return {
    kind: "local" as const,
    repo,
    target_branch: project.default_branch,
    branch,
    worktree,
    setup: `git -C ${repo} worktree add ${worktree} -b ${branch} ${project.default_branch}`,
    rules: [
      `本项目本地托管（不连内网也能走流程）：不推送 GitLab；在自己的 worktree（${worktree}）和分支（${branch}）里改，不要切换 / 改动 ${project.default_branch} 或别的任务的分支`,
      `提交后 mr_open(project: ${project.key}, task, source_branch: ${branch}) 建本地合入请求，之后再提交不用重新登记`,
      `没有 CI：单测类检查项要 checks_upsert 带 run（命令），再 check_run 让 GIX 在本机 runner 里跑`,
      `门绿后由人合入（审阅页点合入或 gix3 mr merge ${project.key} <mr_iid>），合入有冲突时在自己分支里合进 ${project.default_branch} 解决再 gate_check`,
    ],
  };
}
