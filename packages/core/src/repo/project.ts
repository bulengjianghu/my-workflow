import { Project } from "../domain/entities.ts";
import { actorText } from "../domain/actor.ts";
import type { Queryable } from "../db/pool.ts";
import type { WriteScope } from "../write/run-write.ts";
import { GixError, notFound } from "../tools/result.ts";

/** 共享读写：项目。W1/W2/W3 都只经这里查项目，不各写一份。 */

const PROJECT_HINT = "用 gix3 project list 看已登记的项目 key（默认不列已归档的，加 --all）";

export async function findProject(q: Queryable, key: string): Promise<Project | null> {
  const r = await q.query("select * from project where key = $1", [key]);
  return r.rows[0] ? Project.parse(r.rows[0]) : null;
}

export async function getProject(q: Queryable, key: string): Promise<Project> {
  const p = await findProject(q, key);
  if (!p) throw notFound(`项目 ${key}`, PROJECT_HINT);
  return p;
}

export interface ProjectInput {
  key: string;
  name?: string;
  /** 托管端的项目路径：GitLab 如 lsst/lss/frontend/h5player；GitHub 是 owner/repo */
  gitlab_path: string;
  default_branch?: string;
  local_repo_path?: string | null;
  /** 不给 = 不改（新项目 gitlab） */
  forge?: Project["forge"];
  /** 不给 = 不改（新项目 false） */
  local_forbidden?: boolean;
}

/** GitHub 仓库路径：owner/repo（GH-D1） */
export const GITHUB_PATH = /^[\w.-]+\/[\w.-]+$/;

/** 托管端设置的核对（LF-D1、GH-D1）：禁止本地托管的项目不能改成 local；local 必须有本机仓库；github 的路径是 owner/repo */
export function checkForge(p: { key: string; forge: string; local_forbidden: boolean; local_repo_path: string | null; gitlab_path: string }): void {
  if (p.forge === "local" && p.local_forbidden)
    throw new GixError("forbidden", `项目 ${p.key} 禁止本地托管（必须连内网走 GitLab）`, "这个项目只能用 GitLab；要改先由人解除 local_forbidden");
  if (p.forge === "local" && !p.local_repo_path)
    throw new GixError("bad_input", `项目 ${p.key} 设成本地托管但没登记本机仓库`, "本地托管的合入请求是本机仓库里的分支：同时给 local_repo_path");
  if (p.forge === "github" && !GITHUB_PATH.test(p.gitlab_path))
    throw new GixError("bad_input", `GitHub 托管的项目路径要写成 owner/repo，现在是「${p.gitlab_path}」`, "如 bulengjianghu/archdeck");
}

/** 登记或更新项目（按 key）。 */
export async function upsertProject(w: WriteScope, input: ProjectInput): Promise<Project> {
  const cur = (await w.tx.query("select forge, local_forbidden, gitlab_path from project where key = $1 for update", [input.key])).rows[0] as { forge: Project["forge"]; local_forbidden: boolean; gitlab_path: string } | undefined;
  const forge = input.forge ?? cur?.forge ?? "gitlab";
  const localForbidden = input.local_forbidden ?? cur?.local_forbidden ?? false;
  checkForge({ key: input.key, forge, local_forbidden: localForbidden, local_repo_path: input.local_repo_path ?? null, gitlab_path: input.gitlab_path });
  const r = await w.tx.query(
    `insert into project(key, name, gitlab_path, default_branch, local_repo_path, forge, local_forbidden)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (key) do update set name = excluded.name, gitlab_path = excluded.gitlab_path,
       default_branch = excluded.default_branch, local_repo_path = excluded.local_repo_path,
       forge = excluded.forge, local_forbidden = excluded.local_forbidden, updated_at = now()
     returning *`,
    [input.key, input.name ?? input.key, input.gitlab_path, input.default_branch ?? "main", input.local_repo_path ?? null, forge, localForbidden],
  );
  const p = Project.parse(r.rows[0]);
  w.emit({ action: "project.upsert", projectId: p.id, subjectType: "project", subjectId: p.id, payload: { ...input } });
  return p;
}

/* ───────── 归档（决策 PA-D1）：只打标记不删数据；读不限、写拒绝 ───────── */

export const isArchived = (p: Pick<Project, "archived_at">): boolean => !!p.archived_at;

/** 归档项目的写一律拒绝。runWrite 里有兜底；写工具的入口也先调它，好在动手之前就给清楚的提示。 */
export function assertProjectActive(p: Pick<Project, "key" | "archived_at">): void {
  if (!p.archived_at) return;
  throw new GixError("project_archived", `项目 ${p.key} 已归档（${p.archived_at}），只读`, `历史照常查；要继续用先恢复：gix3 project unarchive ${p.key}`, undefined, "unsupported");
}

export interface ArchiveResult {
  project: Project;
  /** false = 本来就是这个状态，什么都没改 */
  changed: boolean;
}

/** 归档项目。必须在写事务里调，调用方的 runWrite 要带 allowArchived（兜底检查才不会拦这条 project.archive 事件）。 */
export async function archiveProject(w: WriteScope, key: string): Promise<ArchiveResult> {
  const cur = (await w.tx.query("select id, archived_at from project where key = $1 for update", [key])).rows[0] as { id: string; archived_at: string | null } | undefined;
  if (!cur) throw notFound(`项目 ${key}`, PROJECT_HINT);
  if (cur.archived_at) return { project: (await findProject(w.tx, key))!, changed: false };
  await w.tx.query("update project set archived_at = now(), archived_by = $2, updated_at = now() where id = $1", [cur.id, actorText(w.actor)]);
  w.emit({ action: "project.archive", projectId: cur.id, subjectType: "project", subjectId: cur.id, payload: { key } });
  return { project: (await findProject(w.tx, key))!, changed: true };
}

/** 恢复归档的项目（同 archiveProject：写事务里调，runWrite 带 allowArchived）。 */
export async function unarchiveProject(w: WriteScope, key: string): Promise<ArchiveResult> {
  const cur = (await w.tx.query("select id, archived_at from project where key = $1 for update", [key])).rows[0] as { id: string; archived_at: string | null } | undefined;
  if (!cur) throw notFound(`项目 ${key}`, PROJECT_HINT);
  if (!cur.archived_at) return { project: (await findProject(w.tx, key))!, changed: false };
  await w.tx.query("update project set archived_at = null, archived_by = null, updated_at = now() where id = $1", [cur.id]);
  w.emit({ action: "project.unarchive", projectId: cur.id, subjectType: "project", subjectId: cur.id, payload: { key } });
  return { project: (await findProject(w.tx, key))!, changed: true };
}
