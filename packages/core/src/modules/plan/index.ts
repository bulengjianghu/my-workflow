import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { computeNext } from "../task/next.ts";
import { lockTask, projectById, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { CheckInput, upsertChecks } from "./checks.ts";
import { explainUrl, resolveExplain, taskSlug } from "./explain.ts";
import { Rejected, submitPlan } from "./service.ts";
import { openMrChanges } from "../explain/service.ts";
import { lintSummary } from "../explain/lint.ts";
import { rejudgeIfJudged } from "../gate/service.ts";

/** 方案档案与检查项（K1，X3 / X4）：plan_submit、checks_upsert。都不出卡、不拦执行。 */

const Proj = z.string().optional().describe("项目 key；task 写成 项目#号 时可省");
const TaskArg = z.string().describe("任务：项目#issue号（如 media-platform#104）、#号 + project、或 issue 链接");
const ExplainPath = z
  .string()
  .optional()
  .describe("图解 HTML 本机文件绝对路径（推荐：先写到本机文件再传路径，GIX 读取后存档并算 sha256）；.html 普通文件、≤ 2MB；与 explain_html 二选一");

export const planSubmit = defineTool({
  name: "plan_submit",
  description:
    "上报 / 更新方案档案（可多次调，每次追加一版，不锁定、不出卡）：正文 markdown（缺陷建议写复现与根因）、影响范围 glob、图解 HTML、放弃的方案、关联的发问卡、一句话结论（不给取图解第一句）。" +
    "影响范围命中项目规则时，GIX 自动补「规则要求」检查项（返回 rule_added）。合入审阅取最新一版。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    body: z.string().min(1).describe("方案正文（markdown）：问题 / 根因或目标 / 改哪里不改哪里"),
    impact_paths: z.array(z.string()).min(1).describe("影响范围 glob，如 src/fhls/foreground*；合入审阅会把改到范围外的文件标出来"),
    summary: z.string().optional().describe("一句话结论：改了什么、效果；不给取图解第一句"),
    rejected: z.array(Rejected).optional().describe("放弃的方案与原因"),
    asks: z.array(z.string()).optional().describe("这版方案关联的发问卡 K-n（问过人什么）"),
    explain_html: z.string().optional().describe("图解 HTML（一个任务一份图解：方案 + 怎么证明）；与 explain_path 二选一"),
    explain_path: ExplainPath,
  }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const ex = await resolveExplain(i);
    const lintChanges = ex ? await openMrChanges(ctx.deps, t0.id) : null;
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "plan.submit", projectId: t0.project_id, requestId: ctx.requestId }, (w) =>
      submitPlan(w, ctx.deps, t0.id, { ...i, explain_html: ex?.html, explain_sha256: ex?.sha256, lint_changes: lintChanges }),
    );
    // 门判过的任务：图解变了要重判（commit status 跟着变）
    const regate = await rejudgeIfJudged(ctx, t0.id);
    const task = await taskById(ctx.deps.db, t0.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    const next = await computeNext(ctx.deps.db, task);
    const extra =
      (out.rule_added.length ? `规则要求的检查项已自动补上：${out.rule_added.join("、")}。` : "") +
      (out.lint ? `图解${lintSummary(out.lint)}${out.lint.ok ? "。" : "：按 explain_lint.problems 改完再 plan_submit（不拦执行，但合入门要求最新一版图解核对通过）。"}` : "没交图解：合入门要求有图解且核对通过。");
    return {
      data: {
        task: taskRef(p.key, task),
        version: out.doc.version,
        summary: out.doc.summary,
        impact_paths: out.doc.impact_paths,
        explain_url: out.doc.explain_path ? explainUrl(ctx.deps.config, p.key, taskSlug(task), out.doc.version) : null,
        explain_sha256: ex?.sha256 ?? null,
        explain_lint: out.lint,
        rule_added: out.rule_added,
        ...(regate ? { regate } : {}),
      },
      next: { ...next, text: `方案档案 v${out.doc.version} 已记。${extra}${next.text}` },
    };
  },
});

export const checksUpsert = defineTool({
  name: "checks_upsert",
  description:
    "随时增改检查项（不出卡）：checks 里带 code = 改那一条，不带 = 新增（GIX 分配 C1..）；remove = 删掉（作废）智能体自己加的检查项。" +
    "项目规则要求的检查项（source=rule）GIX 自动补、删不掉、不能改类别，只能改判据。返回全部检查项与本次变化。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    checks: z.array(CheckInput).default([]),
    remove: z.array(z.string()).default([]).describe("要删的检查项编号（只能删智能体加的）"),
  }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "checks.upsert", projectId: t0.project_id, requestId: ctx.requestId }, async (w) =>
      upsertChecks(w, await lockTask(w.tx, t0.id), i.checks, i.remove),
    );
    const task = await taskById(ctx.deps.db, t0.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    const all = await ctx.deps.db.query(
      `select c.code, c.name, c.category, s.code as scenario_ref, c.run_when as "when", c.required_level, c.source, c.criteria, c.needs_red_first
         from "check" c left join regression_scenario s on s.id = c.scenario_id where c.task_id = $1 and c.status = 'active' order by c.code`,
      [task.id],
    );
    const next = await computeNext(ctx.deps.db, task);
    // LF-D6：本地托管没有 CI，单测项没登记执行命令就取不到证据——当场说清楚，不等到门判
    const noRun = p.forge === "local" ? all.rows.filter((c) => c.category === "unit" && c.when === "pre_merge" && !(c.criteria && typeof c.criteria.run === "object" && c.criteria.run)) : [];
    const warn = noRun.length ? `注意：本项目本地托管、没有 CI，${noRun.map((c) => c.code).join("、")} 没登记执行命令，取不到证据——用 checks_upsert 给它们带 run，再 check_run。` : "";
    return {
      data: { task: taskRef(p.key, task), ...out, checks: all.rows, ...(noRun.length ? { no_ci_checks: noRun.map((c) => c.code) } : {}) },
      next: { ...next, text: `检查项已更新（新增 ${out.added.length}、改 ${out.updated.length}、删 ${out.removed.length}${out.rule_added.length ? `、规则要求自动补 ${out.rule_added.join("、")}` : ""}）。${warn}${next.text}` },
    };
  },
});

export const module = defineModule({ name: "plan", owner: "W1", tools: [planSubmit, checksUpsert] });
