import { Project } from "../domain/entities.ts";
import type { Queryable } from "../db/pool.ts";
import type { WriteScope } from "../write/run-write.ts";
import { notFound } from "../tools/result.ts";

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
}

/** 登记或更新项目（按 key）。 */
export async function upsertProject(w: WriteScope, input: ProjectInput): Promise<Project> {
  const r = await w.tx.query(
    `insert into project(key, name, gitlab_path, default_branch, local_repo_path)
     values ($1, $2, $3, $4, $5)
     on conflict (key) do update set name = excluded.name, gitlab_path = excluded.gitlab_path,
       default_branch = excluded.default_branch, local_repo_path = excluded.local_repo_path, updated_at = now()
     returning *`,
    [input.key, input.name ?? input.key, input.gitlab_path, input.default_branch ?? "main", input.local_repo_path ?? null],
  );
  const p = Project.parse(r.rows[0]);
  w.emit({ action: "project.upsert", projectId: p.id, subjectType: "project", subjectId: p.id, payload: { ...input } });
  return p;
}
