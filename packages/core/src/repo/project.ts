import { Project } from "../domain/entities.ts";
import type { Queryable } from "../db/pool.ts";
import type { WriteScope } from "../write/run-write.ts";
import { GixError, notFound } from "../tools/result.ts";

/** 共享读写：项目。W1/W2/W3 都只经这里查项目，不各写一份。 */

export async function findProject(q: Queryable, key: string): Promise<Project | null> {
  const r = await q.query("select * from project where key = $1", [key]);
  return r.rows[0] ? Project.parse(r.rows[0]) : null;
}

export async function getProject(q: Queryable, key: string): Promise<Project> {
  const p = await findProject(q, key);
  if (!p) throw notFound(`项目 ${key}`, "项目 key 如 h5player；用 gix3 doctor 看已登记项目");
  return p;
}

export interface ProjectInput {
  key: string;
  name?: string;
  gitlab_path: string;
  default_branch?: string;
  local_repo_path?: string | null;
  /** 不给 = 不改（新项目 gitlab） */
  forge?: "gitlab" | "local";
  /** 不给 = 不改（新项目 false） */
  local_forbidden?: boolean;
}

/** 托管端设置的核对（LF-D1）：禁止本地托管的项目不能改成 local；local 必须有本机仓库 */
export function checkForge(p: { key: string; forge: string; local_forbidden: boolean; local_repo_path: string | null }): void {
  if (p.forge === "local" && p.local_forbidden)
    throw new GixError("forbidden", `项目 ${p.key} 禁止本地托管（必须连内网走 GitLab）`, "这个项目只能用 GitLab；要改先由人解除 local_forbidden");
  if (p.forge === "local" && !p.local_repo_path)
    throw new GixError("bad_input", `项目 ${p.key} 设成本地托管但没登记本机仓库`, "本地托管的合入请求是本机仓库里的分支：同时给 local_repo_path");
}

/** 登记或更新项目（按 key）。 */
export async function upsertProject(w: WriteScope, input: ProjectInput): Promise<Project> {
  const cur = (await w.tx.query("select forge, local_forbidden from project where key = $1 for update", [input.key])).rows[0] as { forge: "gitlab" | "local"; local_forbidden: boolean } | undefined;
  const forge = input.forge ?? cur?.forge ?? "gitlab";
  const localForbidden = input.local_forbidden ?? cur?.local_forbidden ?? false;
  checkForge({ key: input.key, forge, local_forbidden: localForbidden, local_repo_path: input.local_repo_path ?? null });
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
