import picomatch from "picomatch";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Project } from "../../domain/entities.ts";
import { forgeOf, localBaseUrl } from "../../forge/index.ts";
import { PortError } from "../../ports/index.ts";
import { GixError } from "../../tools/result.ts";
import { sketchCheckOf } from "../evidence/sketch.ts";
import { startContractOf } from "../plan/contract.ts";
import { pathHits } from "../rule/match.ts";
import { taskPageUrl } from "../task/create.ts";
import { TaskRow, taskRef } from "../task/repo.ts";
import { iso } from "./common.ts";

/**
 * R2 履历（契约 X7；55 号 §2）：按仓库路径查改过它们的任务——当时的约定摘要、偏离数、方案里「动了哪里」。
 * 「改过」按合入请求实际改到的文件算（不按约定的范围）；文件清单从托管端取一次后缓存在 arch_mr_files，按头提交失效。
 * 路径由架构台从模块换算出来；GIX 只认路径：glob 按 AreaDecl.paths 同写法，不是 glob 的路径也当目录前缀（`a/b` 命中 `a/b/c.ts`）。
 */

export type HistoryState = "merged" | "open" | "closed";

export interface HistoryInput {
  project: Project;
  paths: string[];
  states: HistoryState[];
  since: string | null;
  limit: number;
}

export interface HistoryTask {
  task: string;
  title: string;
  state: HistoryState;
  /** E-8：任务怎么来的（open / claim / intake / card / post_merge）；post_merge = 合入后自建（架构台履历与图解来历标「合入后自建」） */
  created_via: string | null;
  mergedAt: string | null;
  updatedAt: string | null;
  /** 合入后自建、还没开合入请求的任务为 null（联调 64 G-3） */
  mr: { iid: number; url: string | null; head: string | null } | null;
  matched: string[];
  contract: { goal: string | null; done: string[]; items: number };
  deviations: { count: number; structural: number };
  areas: Array<{ name: string; anchor?: string }>;
  url: string;
}

export interface History {
  schemaVersion: 1;
  kind: "arch.history";
  tasks: HistoryTask[];
  truncated: boolean;
  /** 托管端取不到改动文件、没法判的任务数（只增字段） */
  unavailable: number;
}

/** 一条路径 / glob 是否命中一个改动文件 */
export function pathMatches(pattern: string, file: string): boolean {
  if (pathHits(pattern, file)) return true;
  if (picomatch.scan(pattern).isGlob) return false;
  const dir = pattern.replace(/\/+$/, "");
  return dir !== "" && file.startsWith(`${dir}/`);
}

interface Cand {
  id: string;
  mr_iid: number;
  mr_state: string;
  head_sha: string | null;
  merged_at: string | Date | null;
  mr_updated_at: string | Date;
}

/** 合入请求实际改到的文件：缓存命中（同头提交）直接用；否则问托管端并写缓存。取不到返回 null */
async function mrFiles(q: Queryable, deps: ServiceDeps, project: Project, c: Cand): Promise<string[] | null> {
  const r = await q.query<{ head_sha: string; files: string[] }>("select head_sha, files from arch_mr_files where project_id = $1 and mr_iid = $2", [project.id, c.mr_iid]);
  const hit = r.rows[0];
  if (hit && c.head_sha && hit.head_sha === c.head_sha) return hit.files;
  let files: string[] | null;
  try {
    files = await forgeOf(deps, project).getMrChanges(project.gitlab_path, c.mr_iid);
  } catch (e) {
    if (e instanceof PortError || e instanceof GixError) return hit?.files ?? null;
    throw e;
  }
  if (!files) return hit?.files ?? null;
  if (c.head_sha)
    await q.query(
      `insert into arch_mr_files(project_id, mr_iid, head_sha, files, fetched_at) values ($1,$2,$3,$4,$5)
       on conflict (project_id, mr_iid) do update set head_sha = excluded.head_sha, files = excluded.files, fetched_at = excluded.fetched_at`,
      [project.id, c.mr_iid, c.head_sha, files, deps.now().toISOString()],
    );
  return files;
}

export async function taskHistory(q: Queryable, deps: ServiceDeps, i: HistoryInput): Promise<History> {
  const p = i.project;
  // 每个任务取一个合入请求：有合入的取合入的，否则最近更新的
  const cands = (
    await q.query<Cand & Record<string, unknown>>(
      `select t.*, m.mr_iid, m.state as mr_state, m.head_sha, m.merged_at, m.updated_at as mr_updated_at
         from task t
         join lateral (select * from task_mr m where m.task_id = t.id order by (m.state = 'merged') desc, m.updated_at desc, m.mr_iid desc limit 1) m on true
        where t.project_id = $1
        order by coalesce(m.merged_at, m.updated_at) desc, t.no desc`,
      [p.id],
    )
  ).rows;
  const since = i.since ? Date.parse(i.since) : null;
  const out: HistoryTask[] = [];
  let truncated = false;
  let unavailable = 0;
  for (const raw of cands) {
    const t = TaskRow.parse(raw);
    const state: HistoryState = raw.mr_state === "merged" ? "merged" : t.status === "open" ? "open" : "closed";
    if (!i.states.includes(state)) continue;
    const at = raw.merged_at ?? raw.mr_updated_at;
    if (since !== null && at && Date.parse(String(at instanceof Date ? at.toISOString() : at)) < since) continue;
    const files = await mrFiles(q, deps, p, raw);
    if (!files) {
      unavailable++;
      continue;
    }
    const matched = files.filter((f) => i.paths.some((x) => pathMatches(x, f)));
    if (!matched.length) continue;
    if (out.length >= i.limit) {
      truncated = true;
      break;
    }
    out.push(await entryOf(q, deps, p, t, raw, state, matched));
  }
  // 联调 64 G-3：合入后自建（post_merge）、还没开合入请求的任务——它改的是架构台的描述，不在本仓库开合入请求，
  // 按合入后检查判过期的那几个模块改到的源码路径算「改过」，否则架构台履历永远看不到它（E-8「合入后自建」也就无从标起）
  if (!truncated) {
    const pms = (
      await q.query<Record<string, unknown> & { pm_result: { modules?: Array<{ paths?: string[] }> } | null; pm_at: string | Date | null }>(
        `select t.*, c.result as pm_result, c.finished_at as pm_at
           from task t join post_merge_check c on c.new_task_id = t.id
          where t.project_id = $1 and t.created_via = 'post_merge' and not exists (select 1 from task_mr m where m.task_id = t.id)
          order by t.no desc`,
        [p.id],
      )
    ).rows;
    for (const raw of pms) {
      const t = TaskRow.parse(raw);
      // 联调 64 收尾复走 G-11：凭描述提交收尾（65 号 C-1，status = done）的算做完了，归到 merged（mr 为 null 表示没有合入请求）；
      // 原来归 closed，缺省 states（merged,open）把它滤掉，收尾后履历里就看不到了
      const state: HistoryState = t.status === "open" ? "open" : t.status === "done" ? "merged" : "closed";
      if (!i.states.includes(state)) continue;
      const at = raw.pm_at ?? t.updated_at;
      if (since !== null && at && Date.parse(String(at instanceof Date ? at.toISOString() : at)) < since) continue;
      const files = [...new Set((raw.pm_result?.modules ?? []).flatMap((m) => m.paths ?? []))];
      const matched = files.filter((f) => i.paths.some((x) => pathMatches(x, f)));
      if (!matched.length) continue;
      if (out.length >= i.limit) {
        truncated = true;
        break;
      }
      out.push(await entryOf(q, deps, p, t, null, state, matched));
    }
  }
  return { schemaVersion: 1, kind: "arch.history", tasks: out, truncated, unavailable };
}

async function entryOf(q: Queryable, deps: ServiceDeps, p: Project, t: TaskRow, c: Cand | null, state: HistoryState, matched: string[]): Promise<HistoryTask> {
  const contract = await startContractOf(q, t.id);
  const items = contract?.items ?? [];
  const plan = (
    await q.query<{ deviations: Array<{ class?: string; covers?: string[] }> | null; areas: Array<{ name: string; anchor?: string }> | null }>(
      "select deviations, areas from plan_doc where task_id = $1 and phase = 'plan' order by version desc limit 1",
      [t.id],
    )
  ).rows[0];
  const declared = (plan?.deviations ?? []).filter((d) => d.class !== "wording");
  const covered = new Set(declared.flatMap((d) => d.covers ?? []));
  const sc = c ? await sketchCheckOf(q, t.id, c.head_sha) : null;
  const open = sc && !sc.error ? sc.deviations.filter((d) => d.severity !== "info") : [];
  // 放行门上的偏离 = 智能体说明的偏离 + GIX 对照出、没被哪条说明覆盖的结构偏离（sketch:<键>）
  const uncovered = open.filter((d) => !covered.has(`sketch:${d.key}`));
  return {
    task: taskRef(p.key, t),
    title: t.title,
    state,
    created_via: t.created_via,
    mergedAt: c ? iso(c.merged_at) : null,
    updatedAt: (c ? iso(c.mr_updated_at) : null) ?? iso(t.updated_at),
    mr: c ? { iid: c.mr_iid, url: p.forge === "local" ? `${localBaseUrl(deps, p)}/-/merge_requests/${c.mr_iid}` : null, head: c.head_sha } : null,
    matched,
    contract: {
      goal: contract?.goal_line || items.find((x) => x.part === "goal")?.text || null,
      done: items.filter((x) => x.part === "done").map((x) => x.text).slice(0, 5),
      items: items.length,
    },
    deviations: { count: declared.length + uncovered.length, structural: open.length },
    areas: (plan?.areas ?? []).map((a) => (a.anchor ? { name: a.name, anchor: a.anchor } : { name: a.name })),
    url: taskPageUrl(deps.config, p.key, t),
  };
}
