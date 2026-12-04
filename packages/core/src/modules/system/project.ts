import { z } from "zod";
import { defineTool } from "../../tools/define.ts";
import { archiveProject, assertProjectActive, unarchiveProject, upsertProject } from "../../repo/project.ts";
import { runWrite } from "../../write/run-write.ts";

/**
 * 项目登记（W4 走查缺陷 4，W3-D11）与归档（GH-D1、PA-D1）：
 * project_register（人或 system）/ project_list / project_archive / project_unarchive。
 * 与 server/src/ops.ts（装机脚本）共用 repo/project.ts。
 */

const view = (p: {
  key: string;
  name: string;
  gitlab_path: string;
  default_branch: string;
  local_repo_path: string | null;
  forge?: string;
  local_forbidden?: boolean;
  archived_at?: string | null;
  archived_by?: string | null;
}) => ({
  key: p.key,
  name: p.name,
  gitlab_path: p.gitlab_path,
  default_branch: p.default_branch,
  local_repo_path: p.local_repo_path,
  forge: p.forge ?? "gitlab",
  local_forbidden: p.local_forbidden ?? false,
  archived_at: p.archived_at ?? null,
  archived_by: p.archived_by ?? null,
});

export const projectRegister = defineTool({
  name: "project_register",
  description:
    "登记或更新项目（= 托管端上的一个仓库）：key、托管端路径（GitLab 路径，或 GitHub 的 owner/repo）、默认分支、本机仓库路径（执行机替跑、交叉审核、在途对账、本机 blame 要它）、托管端。只给人 / system。",
  input: z.object({
    key: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).describe("项目 key，如 archdeck"),
    gitlab_path: z.string().min(1).describe("项目在托管端的路径：GitLab 如 lsst/lss/frontend/h5player；GitHub 是 owner/repo，如 bulengjianghu/archdeck"),
    name: z.string().optional(),
    default_branch: z.string().optional().describe("默认 main"),
    local_repo_path: z.string().nullable().optional().describe("本机仓库绝对路径"),
    forge: z.enum(["gitlab", "local", "github"]).optional().describe("托管端：gitlab（默认）/ local（issue、合入请求存本机，合入在本机仓库做；不连内网也能走流程）/ github（issue、PR、评论、提交状态存 GitHub，合入由人在 GitHub 点；本期不接 CI 取证）"),
    local_forbidden: z.boolean().optional().describe("true = 禁止改成本地托管（必须走 GitLab 的项目）"),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/projects" },
  async handler(ctx, i) {
    const cur = (await ctx.deps.db.query("select * from project where key = $1", [i.key])).rows[0];
    if (cur) assertProjectActive({ key: cur.key as string, archived_at: (cur.archived_at as string | null) ?? null });
    const p = await runWrite(ctx.deps.db, ctx.actor, { action: "project.upsert", requestId: ctx.requestId }, (w) =>
      upsertProject(w, {
        key: i.key,
        name: i.name ?? cur?.name,
        gitlab_path: i.gitlab_path,
        default_branch: i.default_branch ?? cur?.default_branch ?? "main",
        local_repo_path: i.local_repo_path === undefined ? (cur?.local_repo_path ?? null) : i.local_repo_path,
        forge: i.forge,
        local_forbidden: i.local_forbidden,
      }),
    );
    return { data: { ...view(p), created: !cur }, next: { text: `项目 ${p.key} 已${cur ? "更新" : "登记"}`, waiting_on: "none" } };
  },
});

export const projectList = defineTool({
  name: "project_list",
  description: "列已登记的项目。默认不含已归档的（PA-D1）；include_archived = true 才全列，归档的带 archived_at。",
  input: z.object({ include_archived: z.boolean().optional() }),
  readOnly: true,
  http: { method: "GET", path: "/api/projects" },
  async handler(ctx, i) {
    const r = await ctx.deps.db.query(i.include_archived ? "select * from project order by created_at" : "select * from project where archived_at is null order by created_at");
    return {
      data: { projects: r.rows.map(view), count: r.rows.length, archived: r.rows.filter((p) => p.archived_at).length },
      next: r.rows.length ? undefined : { text: "还没有登记项目，先 gix3 project add <key> <owner/repo 或 GitLab 路径> [--forge github]", waiting_on: "human" },
    };
  },
});

export const projectArchive = defineTool({
  name: "project_archive",
  description:
    "归档项目（PA-D1）：只打标记，不删任何数据。归档后项目列表、默认项目推断、定时对账都跳过它，对它的写操作一律拒绝（project_archived），历史照常可查（project_list include_archived = true、按项目名查任务 / 卡 / 线索）。可用 project_unarchive 恢复。只给人 / system。",
  input: z.object({ project: z.string(), reason: z.string().optional().describe("为什么归档，记进事件") }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/projects/archive" },
  async handler(ctx, i) {
    // quiet：本来就是归档状态时什么都不改也不记事件；真归档了由 archiveProject 自己发事件
    const r = await runWrite(ctx.deps.db, ctx.actor, { action: "project.archive", requestId: ctx.requestId, allowArchived: true, quiet: true }, async (w) => {
      const out = await archiveProject(w, i.project);
      if (out.changed && i.reason) w.emit({ action: "project.archive_reason", projectId: out.project.id, subjectType: "project", subjectId: out.project.id, payload: { key: i.project, reason: i.reason } });
      return out;
    });
    return {
      data: { ...view(r.project), changed: r.changed },
      next: { text: r.changed ? `项目 ${r.project.key} 已归档：列表和对账不再管它，写操作会报 project_archived；历史照常查。要恢复：gix3 project unarchive ${r.project.key}` : `项目 ${r.project.key} 本来就是归档状态`, waiting_on: "none" },
    };
  },
});

export const projectUnarchive = defineTool({
  name: "project_unarchive",
  description: "恢复归档的项目（PA-D1）：标记清掉，回到正常列表和流程，在途的卡、轮次、任务原样还在。只给人 / system。",
  input: z.object({ project: z.string() }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/projects/unarchive" },
  async handler(ctx, i) {
    // quiet 同上：没归档时什么都不改也不记事件
    const r = await runWrite(ctx.deps.db, ctx.actor, { action: "project.unarchive", requestId: ctx.requestId, allowArchived: true, quiet: true }, (w) => unarchiveProject(w, i.project));
    return {
      data: { ...view(r.project), changed: r.changed },
      next: { text: r.changed ? `项目 ${r.project.key} 已恢复，回到项目列表和流程` : `项目 ${r.project.key} 没有归档`, waiting_on: "none" },
    };
  },
});
