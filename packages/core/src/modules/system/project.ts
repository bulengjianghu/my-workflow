import { z } from "zod";
import { defineTool } from "../../tools/define.ts";
import { upsertProject } from "../../repo/project.ts";
import { runWrite } from "../../write/run-write.ts";

/**
 * 项目登记（W4 走查缺陷 4，W3-D11）：project_register（人或 system）/ project_list。
 * 与 server/src/ops.ts（装机脚本）共用 repo/project.ts 的 upsertProject。
 */

const view = (p: { key: string; name: string; gitlab_path: string; default_branch: string; local_repo_path: string | null; forge?: string; local_forbidden?: boolean }) => ({
  key: p.key, name: p.name, gitlab_path: p.gitlab_path, default_branch: p.default_branch, local_repo_path: p.local_repo_path,
  forge: p.forge ?? "gitlab", local_forbidden: p.local_forbidden ?? false,
});

export const projectRegister = defineTool({
  name: "project_register",
  description: "登记或更新项目（= 一个 GitLab 项目）：key、GitLab 路径、默认分支、本机仓库路径（在途对账「做完未推送 / 可能过期」与本机 blame 要它）。只给人 / system。",
  input: z.object({
    key: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).describe("项目 key，如 h5player"),
    gitlab_path: z.string().min(1).describe("GitLab 项目路径，如 lsst/lss/frontend/h5player"),
    name: z.string().optional(),
    default_branch: z.string().optional().describe("默认 main"),
    local_repo_path: z.string().nullable().optional().describe("本机仓库绝对路径"),
    forge: z.enum(["gitlab", "local"]).optional().describe("托管端：gitlab（默认）/ local（issue、合入请求存本机，合入在本机仓库做；不连内网也能走流程）"),
    local_forbidden: z.boolean().optional().describe("true = 禁止改成本地托管（必须走 GitLab 的项目）"),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/projects" },
  async handler(ctx, i) {
    const cur = (await ctx.deps.db.query("select * from project where key = $1", [i.key])).rows[0];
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
  description: "列已登记的项目。",
  input: z.object({}),
  readOnly: true,
  http: { method: "GET", path: "/api/projects" },
  async handler(ctx) {
    const r = await ctx.deps.db.query("select * from project order by created_at");
    return {
      data: { projects: r.rows.map(view), count: r.rows.length },
      next: r.rows.length ? undefined : { text: "还没有登记项目，先 gix3 project add <key> <gitlab_path>", waiting_on: "human" },
    };
  },
});
