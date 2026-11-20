import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { computeNext } from "../task/next.ts";
import { lockTask, projectById, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { CheckInput, upsertChecks } from "./checks.ts";
import { probeChecks } from "./probe.ts";
import { explainUrl, resolveExplain, taskSlug } from "./explain.ts";
import { Rejected, submitPlan } from "./service.ts";
import { Intent, lintUpper, upperText } from "./start.ts";
import { checkIntent } from "./intent-lint.ts";
import { AreaDecl, DeviationDecl, lintBrief } from "./brief.ts";
import { lintSummary } from "../explain/lint.ts";
import { rejudgeIfJudged } from "../gate/service.ts";
import { CardQuestion } from "../../domain/entities.ts";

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
    "影响范围命中项目规则时，GIX 自动补「规则要求」检查项（返回 rule_added）。合入审阅取最新一版。" +
    "放行门：方案档案带 outcome（结果一句话）、deviations（偏离四要素 + 图解锚点）、areas（动了哪里），GIX 轻核对给 brief_lint 提示（不拒收）。" +
    "开始门：phase=start 写「开始档案」（领取后、动手前；中途前提被推翻再写一版）：带 intent 任务模型（每条陈述标来源 + 齐备判断 readiness + 一句话 line、值不值得做 worth、代价 cost），body / impact_paths 可省；needs_alignment 时 GIX 出开始门卡（可带 direction 方向题），ready 直接开工；" +
    "GIX 同时把当前检查项快照成基线，之后检查项的增删改在审阅页对照基线提示（只提示，不拦门）。readiness=ready 却有 inferred 来源时不拒，返回 hint。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    phase: z.enum(["start", "plan"]).default("plan").describe("start = 开始档案（任务模型 + 检查项基线）；plan = 方案档案（默认）"),
    intent: Intent.optional().describe("任务模型（phase=start 必填）：{ statements: [{ part: now|goal|out|done|how, text, source: { kind: issue|lead|code|rule|human|inferred|agent, ref?, why? } }], readiness: ready|needs_alignment, reason }。陈述先用人话、术语放括号里；code 出处写 path:行号（多个用「；」）；agent = 智能体定的，必须带 why。GIX 核对出处和术语，问题在 intent_lint 和 hint 里（只提示）"),
    direction: CardQuestion.optional().describe(
      "开始门的方向题（phase=start、needs_alignment 时；只到方向，偏好或价值上的取舍才问）：{ id, text 题干, situation 情境, options: [{ id, label 做法, effect 会怎样, pros 好处, cons 代价, verify 怎么验, verify_category? }], wrong_cost 选错的代价和能否撤回, suggestion { option, reason } }。" +
        "人选定后 verify 那条验收进开工约定和检查项基线（按 verify_category 建检查项，不填按 manual）",
    ),
    body: z.string().optional().describe("方案正文（markdown）：问题 / 根因或目标 / 改哪里不改哪里；phase=plan 必填，phase=start 可省（由任务模型生成）"),
    impact_paths: z.array(z.string()).optional().describe("影响范围 glob，如 src/fhls/foreground*；合入审阅会把改到范围外的文件标出来；phase=plan 至少一条，phase=start 可省"),
    summary: z.string().optional().describe("一句话结论（旧字段，进过程与列表）：不给取图解第一句；审阅页首屏用 outcome"),
    outcome: z.string().max(400).optional().describe("结果一句话（审阅页首屏）：合入后人能感受到的变化（不限字数，事情复杂就写长）；不写做法、代码标识、内部编号、审核过程（审核由 GIX 从记录算）"),
    deviations: z.array(DeviationDecl).max(30).optional().describe("和开工时约定不一样的地方：[{ what, agreed 约定, actual 实际, why 为什么, impact 影响, anchor 图解 data-anchor, covers GIX 差异键, class substantive|wording }]；没有偏离就不给"),
    areas: z.array(AreaDecl).max(30).optional().describe("动了哪里：[{ name 一句人话, paths glob, anchor?, hard? }]；GIX 按合入请求实际改动归文件、算规模"),
    rejected: z.array(Rejected).optional().describe("放弃的方案与原因"),
    asks: z.array(z.string()).optional().describe("这版方案关联的发问卡 K-n（问过人什么）"),
    explain_html: z.string().optional().describe("图解 HTML（一个任务一份图解：方案 + 怎么证明）；与 explain_path 二选一"),
    explain_path: ExplainPath,
    no_explain: z
      .string()
      .optional()
      .describe("不画图解时写一句为什么（画不画看任务特征，见技能 gix-claim 的 explain.md）；放行门 / 开始门在放图的位置显示「智能体判断不需要图解：理由」。交了图解就不写；开始档案也可写在 intent.no_explain"),
  }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const ex = await resolveExplain(i);
    // 任务模型核对（IQ）：agent 缺理由硬拒；出处 / 术语只提示，结果随开始档案存下
    const iq = i.intent && i.phase === "start" ? await checkIntent(ctx.deps, t0.project_id, i.intent) : null;
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "plan.submit", projectId: t0.project_id, requestId: ctx.requestId }, (w) =>
      submitPlan(w, ctx.deps, t0.id, { ...i, direction: i.direction, intent: iq ? { ...iq.intent, lint: iq.lint } : i.intent, explain_html: ex?.html, explain_sha256: ex?.sha256, lint_changes: null }),
    );
    // 门判过的任务：图解变了要重判（commit status 跟着变）
    const regate = await rejudgeIfJudged(ctx, t0.id);
    const task = await taskById(ctx.deps.db, t0.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    const next = await computeNext(ctx.deps.db, task);
    const start = out.doc.phase === "start";
    // gix#10017：上层（三句人话、逐项列表）指回的条文 / 检查项编号在不在：只提示，照样收下
    const upper = start ? lintUpper(out.doc.intent!, (out.doc.checks_baseline ?? []).map((c) => c.code)) : null;
    const hint = [out.hint, upper ? upperText(upper) : null].filter(Boolean).join(" ") || null;
    const brief = start ? null : lintBrief({ outcome: i.outcome, deviations: i.deviations, areas: i.areas, explainHtml: ex?.html ?? null });
    const extra =
      (start
        ? `这是开始档案（${out.doc.intent!.readiness === "ready" ? "任务清楚，直接开工；开工约定标「开工时智能体的理解，你没确认过」，放行门会一并摆给人" : `需要找人对齐：已出开始门卡 ${out.card}，人逐条标对错、选方向后确认（停下等人，期间不要动手改代码）`}；检查项基线 ${out.doc.checks_baseline!.length} 条）。`
        : "") +
      (hint ? `提示：${hint}。` : "") +
      (brief && !brief.ok ? `放行门核对（只提示）：${brief.problems.map((p) => p.text).join("；")}。` : "") +
      (out.rule_added.length ? `规则要求的检查项已自动补上：${out.rule_added.join("、")}。` : "") +
      (out.lint ? `图解${lintSummary(out.lint)}${out.lint.ok ? "。" : "：可按 explain_lint.problems 改完再 plan_submit（只提示：不拦执行，也不挡合入门，门判里进 attention）。"}` : start ? "" : "没交图解（只提示，不挡合入门；给人看的审阅页会缺图解）。");
    return {
      data: {
        task: taskRef(p.key, task),
        version: out.doc.version,
        phase: out.doc.phase,
        ...(start ? { readiness: out.doc.intent!.readiness, checks_baseline: out.doc.checks_baseline, start_card: out.card } : {}),
        hint,
        ...(iq ? { intent_lint: iq.lint } : {}),
        ...(upper ? { upper_lint: upper } : {}),
        summary: out.doc.summary,
        impact_paths: out.doc.impact_paths,
        explain_url: out.doc.explain_path ? explainUrl(ctx.deps.config, p.key, taskSlug(task), out.doc.version) : null,
        explain_sha256: ex?.sha256 ?? null,
        explain_lint: out.lint,
        ...(brief ? { outcome: out.doc.outcome, brief_lint: brief } : {}),
        rule_added: out.rule_added,
        ...(regate ? { regate } : {}),
      },
      next: { ...next, text: `${start ? "开始档案" : "方案档案"} v${out.doc.version} 已记。${extra}${next.text}` },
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
    // 可取证预检（gix#10002）：逐条说证据从哪来、能不能取到，取不到当场告警（不拦着记）；情形 ↔ 用例也对一遍
    const probe = await probeChecks(ctx.deps.db, ctx.deps.ports, p, task.id);
    const noRun = probe.blocks.filter((c) => probe.probes.find((x) => x.check === c)?.source === "ci");
    const warn = [
      ...probe.probes.filter((x) => x.status === "block").map((x) => `${x.check}（${x.source_label}）取不到证据：${x.detail}。怎么办：${x.hint}`),
      ...probe.probes.filter((x) => x.status === "warn").map((x) => `${x.check} 提醒：${x.detail}${x.hint ? `（${x.hint}）` : ""}`),
      ...probe.cases_unmatched.map((x) => `${x.check} 情形「${x.situation}」没对上用例：${x.reason}`),
    ].join(" ");
    return {
      data: {
        task: taskRef(p.key, task),
        ...out,
        checks: all.rows,
        probes: probe.probes,
        ...(probe.cases_unmatched.length ? { cases_unmatched: probe.cases_unmatched } : {}),
        ...(noRun.length ? { no_ci_checks: noRun } : {}),
      },
      next: {
        ...next,
        text: `检查项已更新（新增 ${out.added.length}、改 ${out.updated.length}、删 ${out.removed.length}${out.rule_added.length ? `、规则要求自动补 ${out.rule_added.join("、")}` : ""}）。${probe.blocks.length || probe.warns.length || probe.cases_unmatched.length ? `预检：${warn}` : "预检：各条证据都取得到。"}${next.text}`,
      },
    };
  },
});

export const module = defineModule({ name: "plan", owner: "W1", tools: [planSubmit, checksUpsert] });
