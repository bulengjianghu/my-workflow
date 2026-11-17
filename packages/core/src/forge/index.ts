import type { ServiceDeps } from "../context.ts";
import { Project as ProjectSchema, type Project } from "../domain/entities.ts";
import type { GitLabPort } from "../ports/gitlab.ts";
import { LocalForge } from "./local.ts";

export { LocalForge, LOCAL_IID_BASE, localBaseUrl, type LocalMrRow } from "./local.ts";

/**
 * 按项目选托管端（决策 LF-D1）：project.forge = local → 本地托管；否则 GitLab（原行为）。
 * 只看项目配置，不按「GitLab 通不通」自动切换——gitlab 项目 GitLab 不通照样报错，不回退到本地（media-platform 另有 local_forbidden 兜底）。
 * 访问 issue / 合入请求 / 流水线的地方一律经这里取端口，不直接用 deps.ports.gitlab。
 */
export function forgeOf(deps: ServiceDeps, project: Project): GitLabPort {
  return project.forge === "local" ? new LocalForge(deps, project) : deps.ports.gitlab;
}

export const isLocalForge = (project: Pick<Project, "forge">): boolean => project.forge === "local";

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
