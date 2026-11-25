import type { ServiceDeps } from "../../context.ts";
import { buildLegend } from "./legend.ts";
import type { IntentStructure } from "./structure.ts";
import { questionLengthLint, questionLengthText } from "../intake/question-lint.ts";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { cutText, omitKeys, pickKeys, type Obj } from "../../tools/mcp-view.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { computeNext } from "../task/next.ts";
import { lockTask, projectById, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { CheckInput, upsertChecks } from "./checks.ts";
import { probeChecks } from "./probe.ts";
import { explainUrl, resolveExplain, taskSlug } from "./explain.ts";
import { Rejected, submitPlan } from "./service.ts";
import { autoBaseline, INTENT_MCP_SLIM, Intent, lintUpper, upperText } from "./start.ts";
import { mergeSlim, prefixSlim } from "../../tools/publish.ts";
import { checkIntent } from "./intent-lint.ts";
import { AreaDecl, DeviationDecl, lintBrief } from "./brief.ts";
import { lintSummary } from "../explain/lint.ts";
import { rejudgeIfJudged } from "../gate/service.ts";
import { CardQuestion } from "../../domain/entities.ts";

/** 方案档案与检查项（K1，X3 / X4）：plan_submit、checks_upsert。都不出卡、不拦执行。 */

/** 增量提交沿用上一版的图解：读回 HTML 核锚点（读不到当没有） */
async function readCarried(path: string | null): Promise<string | null> {
  if (!path) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const Proj = z.string().optional().describe("项目 key；task 写成 项目#号 时可省");
const TaskArg = z.string().describe("任务：项目#issue号（如 media-platform#104）、#号 + project、或 issue 链接");
const ExplainPath = z
  .string()
  .optional()
  .describe("图解 HTML 本机文件绝对路径（.html、≤ 2MB）；与 explain_html 二选一");

export const planSubmit = defineTool({
  name: "plan_submit",
  description:
    "交开始档案（phase=start：任务模型、齐备判断、可带方向题）或方案档案（默认 phase=plan：正文、影响范围、结果一句话、偏离、动了哪里、图解）。每次追加一版、不出卡；needs_alignment 时 GIX 出开始门卡。" +
    "返回版本号、核对提示（intent_lint / brief_lint / explain_lint，只提示）、规则自动补的检查项（rule_added）。怎么写见技能 gix-claim：开始档案 start.md、方案档案 plan.md、图解 explain.md。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    phase: z.enum(["start", "plan"]).default("plan").describe("start = 开始档案（任务模型 + 检查项基线）；plan = 方案档案（默认）"),
    intent: Intent.optional().describe("任务模型（phase=start 必填）：statements 条文（每条标来源）、readiness、reason 等；写法见 gix-claim 的 start.md"),
    direction: CardQuestion.optional().describe(
      "开始门的方向题（phase=start、needs_alignment 时）：情境、选项（做法 / 会怎样 / 好处 / 代价 / 怎么验）、选错的代价、建议；见 gix-claim 的 start.md",
    ),
    body: z.string().optional().describe("方案正文（markdown）：问题 / 根因或目标 / 改哪里不改哪里；phase=plan 必填，phase=start 可省（由任务模型生成）"),
    impact_paths: z.array(z.string()).optional().describe("影响范围 glob；phase=plan 至少一条，phase=start 可省"),
    summary: z.string().optional().describe("一句话结论（旧字段，进过程与列表）：不给取图解第一句；审阅页首屏用 outcome"),
    outcome: z.string().max(400).optional().describe("结果一句话（审阅页首屏）：合入后人能感受到的变化；写法见 gix-claim 的 plan.md"),
    deviations: z.array(DeviationDecl).max(30).optional().describe("和开工时约定不一样的地方（没有就不给）；每项字段见下，写法见 gix-claim 的 plan.md"),
    areas: z.array(AreaDecl).max(30).optional().describe("动了哪里：每块一句人话 + 路径 glob"),
    rejected: z.array(Rejected).optional().describe("放弃的方案与原因"),
    asks: z.array(z.string()).optional().describe("这版方案关联的发问卡 K-n（问过人什么）"),
    explain_html: z.string().optional().describe("图解 HTML（一个任务一份图解：方案 + 怎么证明）；与 explain_path 二选一"),
    explain_path: ExplainPath,
    no_explain: z
      .string()
      .optional()
      .describe("不画图解时写一句为什么（交了图解就不写）；见 gix-claim 的 explain.md"),
    patch: z
      .boolean()
      .optional()
      .describe("只交改动（方案档案）：只带要改的字段，其余沿用上一版；deviations 按 what 逐条改或追加；GIX 合成完整的一版"),
  }),
  // 瘦身 S1：intent 与 intake_draft 共用一份精简说明；deviations 每个字段的写法只在 plan.md 讲
  mcpSchema: mergeSlim(prefixSlim("intent", INTENT_MCP_SLIM), {
    terse: ["deviations[]"],
    describe: {
      "deviations[]": "一处偏离：what 标题、agreed / actual / why，reach / worst / fallback / back_cost，verify { claim, commit?, refs: [check:Cn…] }，asked（人答过的回开始门卡 K-n），anchor，covers（覆盖哪些差异键），class substantive / decided / wording；写法见 plan.md",
    },
  }),
  // 瘦身 S3：MCP 不回显入参（影响范围、结果一句话、图解哈希、检查项基线全文只给编号；HTTP 不变）
  mcpResult: (d) => {
    const o = d as Obj;
    const base = Array.isArray(o.checks_baseline) ? (o.checks_baseline as Obj[]).map((c) => c.code) : undefined;
    return { ...omitKeys(o, ["checks_baseline", "impact_paths", "summary", "outcome", "explain_sha256"]), ...(base ? { checks_baseline: base } : {}) };
  },
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const ex = await resolveExplain(i);
    // 任务模型核对（IQ）：agent 缺理由硬拒；出处 / 术语只提示，结果随开始档案存下
    const iq = i.intent && i.phase === "start" ? await checkIntent(ctx.deps, t0.project_id, i.intent) : null;
    // 第三轮 S2：落点图例在写事务外先查好——开始档案按它的结构约定；方案档案按最新开始档案（开工约定）的落点
    const legend = await legendFor(ctx.deps, t0, i.phase === "start" ? (i.intent?.structure ?? null) : undefined);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "plan.submit", projectId: t0.project_id, requestId: ctx.requestId }, (w) =>
      submitPlan(w, ctx.deps, t0.id, { ...i, direction: i.direction, intent: iq ? { ...iq.intent, lint: iq.lint } : i.intent, explain_html: ex?.html, explain_sha256: ex?.sha256, lint_changes: null, legend }),
    );
    // 门判过的任务：图解变了要重判（commit status 跟着变）
    const regate = await rejudgeIfJudged(ctx, t0.id);
    const task = await taskById(ctx.deps.db, t0.id);
    const p = await projectById(ctx.deps.db, task.project_id);
    const next = await computeNext(ctx.deps.db, task);
    const start = out.doc.phase === "start";
    // gix#10017：上层（三句人话、逐项列表）指回的条文 / 检查项编号在不在：只提示，照样收下
    const upper = start ? lintUpper(out.doc.intent!, (out.doc.checks_baseline ?? []).map((c) => c.code)) : null;
    // 第三轮 S1-a：方向题超长只提醒（出了开始门卡时）
    const question_lint = start && out.card && i.direction ? questionLengthLint([i.direction]) : [];
    const hint = [out.hint, upper ? upperText(upper) : null, questionLengthText(question_lint)].filter(Boolean).join(" ") || null;
    // 第二轮 R2：增量提交按合成后的完整一版核（沿用的图解按上一版的文件核锚点）
    const brief = start ? null : lintBrief(i.patch ? { outcome: out.doc.outcome, deviations: out.doc.deviations, areas: out.doc.areas, explainHtml: ex?.html ?? (await readCarried(out.doc.explain_path)) } : { outcome: i.outcome, deviations: i.deviations, areas: i.areas, explainHtml: ex?.html ?? null });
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
        ...(question_lint.length ? { question_lint } : {}),
        summary: out.doc.summary,
        impact_paths: out.doc.impact_paths,
        explain_url: out.doc.explain_path ? explainUrl(ctx.deps.config, p.key, taskSlug(task), out.doc.version) : null,
        explain_sha256: ex?.sha256 ?? null,
        explain_lint: out.lint,
        ...(brief ? { outcome: out.doc.outcome, brief_lint: brief } : {}),
        ...(out.patched ? { patched: out.patched } : {}),
        rule_added: out.rule_added,
        ...(regate ? { regate } : {}),
      },
      next: { ...next, text: `${start ? "开始档案" : "方案档案"} v${out.doc.version} 已记${out.patched ? `（只交改动：改了 ${out.patched.fields.join("、") || "无"}，其余沿用 v${out.patched.from}）` : ""}。${extra}${next.text}` },
    };
  },
});

/** 第三轮 S2：structure 不给（方案档案）= 取最新开始档案的结构约定 */
async function legendFor(deps: ServiceDeps, t: { id: string; project_id: string }, st: IntentStructure | null | undefined) {
  const p = await projectById(deps.db, t.project_id);
  const s0 =
    st !== undefined
      ? st
      : ((await deps.db.query<{ s: IntentStructure | null }>("select intent->'structure' as s from plan_doc where task_id = $1 and phase = 'start' order by version desc limit 1", [t.id])).rows[0]?.s ?? null);
  return s0 ? buildLegend(deps, p.key, s0) : null;
}

export const checksUpsert = defineTool({
  name: "checks_upsert",
  description:
    "增改检查项（不出卡）：checks 里带 code = 改那一条，不带 = 新增（GIX 分配 C1..）；remove = 作废智能体自己加的。返回检查项清单（编号、名字、类别；判据全文看 task_get detail=full）、本次变化、可取证预检（probes）、没对上的用例（cases_unmatched）。" +
    "规则要求项、删除和放宽怎么办、执行命令（run）怎么写见技能 gix-claim 的 checks.md。",
  input: z.object({
    project: Proj,
    task: TaskArg,
    checks: z.array(CheckInput).default([]),
    remove: z.array(z.string()).default([]).describe("要删的检查项编号（只能删智能体加的）"),
  }),
  // 瘦身 S1：执行命令只公布顶层 run 一处；criteria.run 是同义旧写法，服务端照旧接受（两处都写须一致）
  mcpSchema: { omit: ["checks[].criteria.run"] },
  // 瘦身 S3：MCP 里检查项只回编号、名字、类别、何时、来源，判据和 run 不回显（全文 task_get detail=full；HTTP 不变）
  mcpResult: (d) => {
    const o = d as Obj;
    return { ...o, checks: ((o.checks as Obj[]) ?? []).map((c) => pickKeys(c, ["code", "name", "category", "when", "source", "scenario_ref"])) };
  },
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "checks.upsert", projectId: t0.project_id, requestId: ctx.requestId }, async (w) => {
      const t = await lockTask(w.tx, t0.id);
      const r = await upsertChecks(w, t, i.checks, i.remove);
      // 第二轮 R2（Q3）：约定还没有检查项基线 → 这次的检查项直接拍进基线，不用再原样重交开始档案
      const baseline_auto = await autoBaseline(w, ctx.deps, t);
      return { ...r, ...(baseline_auto ? { baseline_auto } : {}) };
    });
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
        text: `检查项已更新（新增 ${out.added.length}、改 ${out.updated.length}、删 ${out.removed.length}${out.rule_added.length ? `、规则要求自动补 ${out.rule_added.join("、")}` : ""}）。${out.baseline_auto ? `约定原来没有检查项基线：GIX 已照抄开始档案 v${out.baseline_auto.from} 追加 v${out.baseline_auto.version}，把 ${out.baseline_auto.checks.join("、")} 拍进基线（约定不变，不用你重交开始档案）${out.baseline_auto.unseen.length ? `；其中 ${out.baseline_auto.unseen.join("、")} 人开工前没在卡上看到，放行门会标「开工前你没看到」` : ""}。` : ""}${probe.blocks.length || probe.warns.length || probe.cases_unmatched.length ? `预检：${warn}` : "预检：各条证据都取得到。"}${next.text}`,
      },
    };
  },
});

export const module = defineModule({ name: "plan", owner: "W1", tools: [planSubmit, checksUpsert] });
