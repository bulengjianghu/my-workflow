import type { ServiceDeps } from "../context.ts";
import { Project as ProjectSchema, type Project } from "../domain/entities.ts";
import type { GitLabPort } from "../ports/gitlab.ts";
import { LocalForge } from "./local.ts";

export { LocalForge, LOCAL_IID_BASE, localBaseUrl, type LocalMrRow } from "./local.ts";
export { resolveMrPipeline, isMergeResultOf, mergeResultMismatch, isMrMergeRef, type MrPipelinePick } from "./mr-pipeline.ts";

/**
 * 按项目选托管端（决策 LF-D1、GH-D1）：project.forge = local → 本地托管；github → GitHub 适配器；否则 GitLab（原行为）。
 * 只看项目配置，不按「托管端通不通」自动切换——GitLab 项目 GitLab 不通照样报错，不回退到本地（media-platform 另有 local_forbidden 兜底）。
 * 访问 issue / 合入请求 / 流水线的地方一律经这里取端口，不直接用 deps.ports.gitlab / deps.ports.github。
 */
export function forgeOf(deps: ServiceDeps, project: Project): GitLabPort {
  if (project.forge === "local") return new LocalForge(deps, project);
  if (project.forge === "github") return deps.ports.github;
  return deps.ports.gitlab;
}

export const isLocalForge = (project: Pick<Project, "forge">): boolean => project.forge === "local";
export const isGithubForge = (project: Pick<Project, "forge">): boolean => project.forge === "github";

/**
 * 托管端给不给 CI 证据（流水线 / 作业 / 测试报告）。本地托管没有（LF-D6）；GitHub 本期没接 Actions 取证（GH-D3）。
 * 没有 CI 的托管端上单测类检查项靠本机 runner。给 GitHub 接上 CI 取证时只改这里（和 GitHubHttp 的流水线方法）。
 */
export const forgeHasCi = (project: Pick<Project, "forge">): boolean => project.forge === "gitlab";

/** 给人看的托管端名字（提示文字用） */
export const forgeName = (project: Pick<Project, "forge">): string => (project.forge === "local" ? "GIX 本地托管" : project.forge === "github" ? "GitHub" : "GitLab");

/** 合入请求的引用写法（提示文字、缺项清单里用）：GitLab / 本地托管 `!307`，GitHub 是 PR，写 `#307` */
export const mrRef = (project: Pick<Project, "forge">, mrIid: number | string): string => (project.forge === "github" ? `#${mrIid}` : `!${mrIid}`);

/** 「人在哪里合入」的提示（门绿时给智能体 / 写进 issue 评论） */
export const mergeWhere = (project: Pick<Project, "forge" | "key">, mrIid: number): string =>
  project.forge === "local" ? `人在审阅页点合入，或运行 gix3 mr merge ${project.key} ${mrIid}（GIX 在本机仓库合入）` : `在 ${forgeName(project)} 点合入`;

/** 本机缺合入请求头提交时执行机兜底 fetch 的远端引用：GitLab `refs/merge-requests/<n>/head`，GitHub `refs/pull/<n>/head` */
export const mrHeadRef = (project: Pick<Project, "forge">, mrIid: number): string => (project.forge === "github" ? `refs/pull/${mrIid}/head` : `refs/merge-requests/${mrIid}/head`);

/** 本地托管没有 CI 时，单测类检查项怎么办（LF-D6） */
export const LOCAL_CI_HINT = "本地托管项目没有 CI：给这条检查项登记执行命令（checks_upsert 带 run，命令同 CI 里跑的），再 check_run 让 GIX 在本机 runner 里按合入请求头提交跑，runner 证据算数";
/** GitHub 托管没接 CI 取证时同上（GH-D3） */
export const GITHUB_CI_HINT = "GitHub 托管还没接 CI 取证：给这条检查项登记执行命令（checks_upsert 带 run，命令同 CI 里跑的），再 check_run 让 GIX 在本机 runner 里按合入请求头提交跑，runner 证据算数";

/** 「为什么取不到 CI 证据」的一句话 + 怎么办；有 CI 的托管端不给 */
export function noCiOf(project: Pick<Project, "key" | "forge">): { reason: string; hint: string } | null {
  if (project.forge === "local") return { reason: `项目 ${project.key} 是本地托管，没有 CI 流水线`, hint: LOCAL_CI_HINT };
  if (project.forge === "github") return { reason: `项目 ${project.key} 是 GitHub 托管，还没接 CI 取证`, hint: GITHUB_CI_HINT };
  return null;
}

/**
 * 目标分支写成本机 git 能直接用的引用（融合 W1 收尾 G-8；W2 裁决「本地托管的目标分支口径」）：
 * 本地托管 = 本机分支名；GitLab / GitHub = `origin/<分支>`。执行机注入的 `$GIX_TARGET_REF` 和门回退到本机算改动文件都用它，口径一致。
 */
export const targetRefFor = (project: Pick<Project, "forge">, branch: string | null | undefined): string | null =>
  branch ? (isLocalForge(project) ? branch : `origin/${branch}`) : null;

/** 按项目 id 取托管端（只有 id 的地方用） */
export async function forgeById(deps: ServiceDeps, projectId: string): Promise<GitLabPort> {
  const r = await deps.db.query("select * from project where id = $1", [projectId]);
  if (!r.rows[0]) return deps.ports.gitlab;
  return forgeOf(deps, ProjectSchema.parse(r.rows[0]));
}

/** 任务自己的分支与 worktree（本地托管 / GitHub 托管同一个算法，融合 W1 收尾 G-5） */
function workPaths(project: Project, task: { issue_iid: number | null; no: number }, existingBranch?: string | null) {
  const n = task.issue_iid ?? task.no;
  const repo = project.local_repo_path!.replace(/\/$/, "");
  // 分支名带项目 key（<项目 key>/<号>，不再写死 gix/）；已经建过合入请求的任务沿用它登记的分支，不让「继续做」换分支
  const branch = existingBranch || `${project.key}/${n}`;
  return { n, repo, branch, worktree: `${repo.replace(/\/[^/]+$/, "")}/gix-wt/${project.key}-${n}` };
}

/**
 * 本地托管项目领任务时给的做法约定（LF-D5：多智能体并发，各任务各用自己的分支和 worktree，不碰别人的、不碰目标分支）。
 * 别的托管端返回 null。
 */
export function localWorkGuide(project: Project, task: { issue_iid: number | null; no: number }, existingBranch?: string | null) {
  if (project.forge !== "local" || !project.local_repo_path) return null;
  const { repo, branch, worktree } = workPaths(project, task, existingBranch);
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

/**
 * GitHub 托管项目领任务时给的做法约定（GH-D4）：分支 / worktree 和本地托管同一个算法，区别在要推送到 origin，
 * 合入请求（PR）由 mr_open 让 GIX 建——令牌在服务端，智能体不用 gh / glab，也不要自己合入。
 * 没登记本机仓库时 repo / worktree / setup 为空（仍能领任务、交方案；执行机替跑、交叉审核、合入后检查要本机仓库）。
 */
export function githubWorkGuide(project: Project, task: { issue_iid: number | null; no: number }, existingBranch?: string | null) {
  if (project.forge !== "github") return null;
  const w = project.local_repo_path ? workPaths(project, task, existingBranch) : null;
  const branch = w ? w.branch : existingBranch || `${project.key}/${task.issue_iid ?? task.no}`;
  return {
    kind: "github" as const,
    repo: w?.repo ?? null,
    target_branch: project.default_branch,
    branch,
    worktree: w?.worktree ?? null,
    setup: w ? `git -C ${w.repo} worktree add ${w.worktree} -b ${branch} ${project.default_branch}` : null,
    push: `git push -u origin ${branch}`,
    rules: [
      `本项目托管在 GitHub（${project.gitlab_path}）：在自己的 worktree 和分支（${branch}）里改，不要切换 / 改动 ${project.default_branch} 或别的任务的分支；提交后推送到 origin`,
      `推送后 mr_open(project: ${project.key}, task, source_branch: ${branch}) 让 GIX 建合入请求（PR）并登记，之后再提交不用重新登记；不要用 gh / glab 自己建`,
      `门绿后由人在 GitHub 点合入；不要 gh pr merge`,
      `还没接 CI 取证：单测类检查项要 checks_upsert 带 run（命令），再 check_run 让 GIX 在本机 runner 里跑`,
    ],
  };
}
