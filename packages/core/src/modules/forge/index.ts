import { z } from "zod";
import { cutText, omitKeys, pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { assertProjectActive, findProject } from "../../repo/project.ts";
import { getLocalMr, listLocalMrs, mergeLocalMr, openGithubMr, openLocalMr } from "./service.ts";

/**
 * 合入请求工具：mr_open（智能体建合入请求：本地托管登记分支、GitHub 托管建 PR）、mr_list（看本地托管的）、mr_merge（人合入本地托管的）。
 * mr_list / mr_merge 只用于 forge = local 的项目；GitLab 项目的合入请求在 GitLab 上建，调用一律 bad_input。
 */

export const mrOpen = defineTool({
  name: "mr_open",
  description: [
    "建合入请求并登记合入请求 ↔ 任务（等于 round_report 带 mr_iid）。本地托管项目（project_list 里 forge = local，如 gix）：把本机仓库里你的分支登记成合入请求（相对项目默认分支），不用推送。",
    "GitHub 托管项目（forge = github，如 archdeck）：先把分支推送到 origin，再调这个，GIX 建合入请求（PR）——不要用 gh / glab 自己建。",
    "每个任务用自己的分支和 worktree（任务包 package.forge.setup 给了命令），同一分支只能挂在一个任务上。之后头提交跟着分支走：再提交不用重新登记。接着 gate_check(project, mr_iid)。GitLab 项目不用这个，在 GitLab 上建。",
  ].join("\n"),
  input: z
    .object({
      project: z.string().describe("项目 key，如 gix / archdeck"),
      task: z.string().describe("任务：项目#issue号 / #号"),
      source_branch: z.string().min(1).describe("源分支名（本地托管的在本机仓库里；GitHub 托管的已推送到 origin）"),
      title: z.string().optional().describe("不给用「任务号 标题」"),
      description: z.string().optional(),
    })
    .strict(),
  // 瘦身 S3：MCP 只回合入请求号、分支、头提交和状态（HTTP 不变）
  mcpResult: (d) => pickKeys(d as unknown as Obj, ["project", "mr_iid", "task", "state", "source_branch", "target_branch", "head_sha", "web_url", "created", "commits"]),
  async handler(ctx, i) {
    // PA-D1：归档项目只读，先说这个（再说托管端对不对）
    const p = await findProject(ctx.deps.db, i.project);
    if (p) assertProjectActive(p);
    // GH-D2：GitHub 托管项目走建 PR；其余（本地托管 / GitLab / 没这个项目）照旧由 openLocalMr 处理和报错
    if (p?.forge === "github") {
      const r = await openGithubMr(ctx, i);
      return {
        data: { ...r.mr, created: r.created, commits: r.commits },
        next: { text: `${r.created ? "已建" : "已有"} GitHub 合入请求 #${r.mr.mr_iid}（${r.mr.source_branch} → ${r.mr.target_branch}）：${r.mr.web_url}；接着 round_report 带 mr_iid: ${r.mr.mr_iid}，再 gate_check(project: ${r.mr.project}, mr_iid: ${r.mr.mr_iid})`, waiting_on: "agent" },
      };
    }
    const r = await openLocalMr(ctx, i);
    return {
      data: { ...r.mr, created: r.created, commits: r.commits },
      next: { text: `${r.created ? "已建" : "已有"}本地合入请求 !${r.mr.mr_iid}（${r.mr.source_branch} → ${r.mr.target_branch}，${r.commits} 个提交）；接着 gate_check(project: ${r.mr.project}, mr_iid: ${r.mr.mr_iid})`, waiting_on: "agent" },
    };
  },
});

export const mrList = defineTool({
  name: "mr_list",
  description: "列本地托管项目的合入请求（给 mr_iid 看一个）：分支、实时头提交、挂在哪个任务、合入状态、同步状态（本期都是未同步）。",
  input: z
    .object({
      project: z.string(),
      mr_iid: z.number().int().positive().optional(),
      state: z.enum(["opened", "merged", "closed"]).optional(),
    })
    .strict(),
  readOnly: true,
  http: { method: "GET", path: "/api/local/mrs" },
  async handler(ctx, i) {
    if (i.mr_iid) return { data: { mrs: [(await getLocalMr(ctx, i.project, i.mr_iid)).view], count: 1 } };
    const mrs = await listLocalMrs(ctx, i);
    return { data: { mrs, count: mrs.length } };
  },
});

export const mrMerge = defineTool({
  name: "mr_merge",
  description:
    "人合入本地托管的合入请求：要求这个合入请求最近一次合入门是通过、且门判的头提交 = 分支现在的头提交；GIX 在本机仓库把分支合进目标分支（--no-ff），同一项目的合入串行。只给人 / system，智能体不要合入。",
  input: z.object({ project: z.string(), mr_iid: z.number().int().positive() }).strict(),
  actors: ["human", "system"],
  http: { method: "POST", path: "/api/local/merge" },
  async handler(ctx, i) {
    const r = await mergeLocalMr(ctx, i);
    return {
      data: r,
      next: { text: `!${r.mr.mr_iid} 已合入 ${r.mr.target_branch}（${r.merge_sha.slice(0, 8)}）${r.advanced.length ? `；${r.advanced.map((a) => `${a.task} → ${a.moved.join(" → ")}`).join("；")}` : ""}`, waiting_on: "none" },
    };
  },
});

export const module = defineModule({ name: "forge", owner: "W3", tools: [mrOpen, mrList, mrMerge] });
