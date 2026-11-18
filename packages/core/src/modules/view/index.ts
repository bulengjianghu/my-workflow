import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { resolveProject, resolveTask } from "../task/repo.ts";
import { CodeSnippetInput, codeSnippet } from "./code.ts";

/**
 * 客户端界面补的只读工具（W5）：任务检查项页签「看证据」要的证据明细。
 * 只读、不暴露给智能体（MCP 不挂），不取新证据。
 */

export const evidenceList = defineTool({
  name: "evidence_list",
  description: "列一个任务（或其中一个检查项）已取到的证据：来源、级别、结果、提交 / 包指纹、作业号、原始记录位置、事实摘要、取到时间。给客户端「看证据」用。",
  input: z.object({ project: z.string().optional(), task: z.string(), check: z.string().optional().describe("检查项编号 C1..；不给列全部") }),
  readOnly: true,
  expose: { mcp: false },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const r = await ctx.deps.db.query(
      `select e.id, c.code as check, e.source, e.level, e.outcome, e.commit_sha, e.subject_fingerprint, e.job_ref, e.raw_ref, e.raw_sha256,
              e.facts, e.env, e.fetched_at, e.created_by, (e.registration_id is not null) as registered
         from evidence e join "check" c on c.id = e.check_id
        where c.task_id = $1 and ($2::text is null or c.code = $2)
        order by e.fetched_at desc, e.id`,
      [t.id, i.check?.trim().toUpperCase() ?? null],
    );
    return { data: { task: t.code, evidence: r.rows } };
  },
});

/** 立项卡证据下钻：看本机仓库主干上的几行代码（只读、只给人：界面抽屉用） */
export const codeSnippetTool = defineTool({
  name: "code_snippet",
  expose: { mcp: false },
  description: "看项目本机仓库（登记的 local_repo_path）当前主干上某文件的几行代码（带上下文、命中行标出、注明提交）。路径只认仓库内相对路径，最多 200 行。",
  input: CodeSnippetInput,
  readOnly: true,
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    return { data: await codeSnippet(ctx.deps, p, i) };
  },
});

export const module = defineModule({ name: "view", owner: "W5", tools: [evidenceList, codeSnippetTool] });
