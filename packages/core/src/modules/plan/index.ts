import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { computeNext } from "../task/next.ts";
import { resolveTask, taskById } from "../task/repo.ts";
import { explainUrl, resolveExplain } from "./explain.ts";
import { CheckInput, Question, submitPlan, submitVerify } from "./service.ts";

/** 方案 / 验证设计：plan_submit、verify_submit（G1 卡序、G2 锁定、G3 守下限）。 */

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");
const ExplainPath = z
  .string()
  .optional()
  .describe("图解 HTML 本机文件绝对路径（推荐：先写到本机文件再传路径，GIX 读取后存档并算 sha256）；.html 普通文件、≤ 2MB；与 explain_html 二选一");

export const planSubmit = defineTool({
  name: "plan_submit",
  description:
    "提交方案 vN（正文 markdown、影响范围 glob、图解 HTML、拍板问题）。版本自动递增，旧的未锁版本作废。按档位：大档出方案卡；中档等验证设计也提交后出方案与验证卡；小 / 极小档不出方案卡（自动锁定）。" +
    "已锁定后再提交 = 方案有改动：出「方案有改动」卡、任务回方案格。影响范围命中更高档规则时档位自动上调。缺陷要先 defect_update 记复现与根因。",
  input: z.object({
    project: Proj,
    task: z.string().describe("任务编号 R-n / B-n"),
    body: z.string().min(1).describe("方案正文（markdown）：根因 / 改哪里不改哪里 / 放弃的方案"),
    impact_paths: z.array(z.string()).min(1).describe("影响范围 glob，如 src/fhls/foreground*"),
    explain_html: z.string().optional().describe("方案图解 HTML（先列拍板问题和建议；正文不用技术名词）；与 explain_path 二选一"),
    explain_path: ExplainPath,
    questions: z.array(Question).max(5).optional().describe("拍板问题：选项 + 建议与理由（不预选）"),
  }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const ex = await resolveExplain(i);
    const input = { ...i, explain_html: ex?.html, explain_sha256: ex?.sha256 };
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "plan.submit", projectId: t0.project_id, requestId: ctx.requestId }, (w) => submitPlan(w, ctx.deps, t0.id, input));
    const task = await taskById(ctx.deps.db, t0.id);
    const next = await computeNext(ctx.deps.db, task);
    if (!out.card && task.tier === "medium") Object.assign(next, { text: `方案 v${out.plan.version} 已收；接着提交验证设计（verify_submit），之后出方案与验证卡`, waiting_on: "agent" });
    return {
      data: {
        task: task.code, tier: task.tier, tier_reason: task.tier_reason, stage: task.stage, plan_version: out.plan.version, plan_status: out.plan.status,
        explain_url: out.plan.explain_path ? explainUrl(ctx.deps.config, task.code, "plan", out.plan.version) : null,
        explain_sha256: ex?.sha256 ?? null,
        card: out.card?.code ?? null, card_type: out.card?.type ?? null,
      },
      next,
    };
  },
});

export const verifySubmit = defineTool({
  name: "verify_submit",
  description:
    "提交验证设计 vN：检查项清单（六类、何时验、要求级别、判据、是否要改前红、测试草稿 10–20 行、回归场景编号）+ 验证图解 HTML + 拍板问题。" +
    "GIX 自动按命中规则守下限：缺的规则项返回 missing_by_rule 并在卡上标红（不拦确认，建议补上后重新提交）。按档位：大档（方案已锁）/ 小档出验证卡；中档出方案与验证卡；极小档自动锁定进实现。",
  input: z.object({
    project: Proj,
    task: z.string(),
    checks: z.array(CheckInput).min(1),
    explain_html: z.string().optional().describe("验证图解 HTML；与 explain_path 二选一"),
    explain_path: ExplainPath,
    questions: z.array(Question).max(5).optional(),
  }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const ex = await resolveExplain(i);
    const input = { ...i, explain_html: ex?.html, explain_sha256: ex?.sha256 };
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "verify.submit", projectId: t0.project_id, requestId: ctx.requestId }, (w) => submitVerify(w, ctx.deps, t0.id, input));
    const task = await taskById(ctx.deps.db, t0.id);
    const next = await computeNext(ctx.deps.db, task);
    if (out.missing.length)
      Object.assign(next, { text: `规则要求缺 ${out.missing.length} 项（${out.missing.map((m) => m.text).join("；")}）。建议补上后重新 verify_submit；不补，卡上会标红、合入门计为缺证据。${next.text}` });
    return {
      data: {
        task: task.code, tier: task.tier, stage: task.stage, verify_version: out.verify.version, verify_status: out.verify.status,
        checks: (out.verify.checks as Array<{ code: string; name: string; category: string }>).map((c) => ({ code: c.code, name: c.name, category: c.category })),
        missing_by_rule: out.missing, covered_by_rule: out.covered,
        explain_url: out.verify.explain_path ? explainUrl(ctx.deps.config, task.code, "verify", out.verify.version) : null,
        explain_sha256: ex?.sha256 ?? null,
        card: out.card?.code ?? null, card_type: out.card?.type ?? null,
      },
      next,
    };
  },
});

export const module = defineModule({ name: "plan", owner: "W1", tools: [planSubmit, verifySubmit] });
