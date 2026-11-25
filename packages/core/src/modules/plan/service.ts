import type { Legend } from "./legend.ts";
import { z } from "zod";
import type { AreaDecl, DeviationDecl } from "./brief.ts";
import { blocking } from "../explain/lint.ts";
import type { ServiceDeps } from "../../context.ts";
import { actorText } from "../../domain/actor.ts";
import type { PlanDoc } from "../../domain/entities.ts";
import type { Queryable } from "../../db/pool.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { lockTask, projectById, type TaskRow } from "../task/repo.ts";
import { ensureRuleChecks } from "./checks.ts";
import { explainUrl, firstSentence, saveExplain, taskSlug } from "./explain.ts";
import { lintForTask } from "../explain/service.ts";
import type { LintResult } from "../explain/lint.ts";
import { insertStartDoc, intentHint, nextDocVersion, PlanDocRow, type StoredIntent } from "./start.ts";
import { lintText } from "./intent-lint.ts";
import { openStartCard } from "./contract.ts";
import { assertQuestions } from "../intake/question-lint.ts";
import type { CardQuestion } from "../../domain/entities.ts";

/**
 * 方案档案（K1，X3）：plan_submit = 上报 / 更新方案，可多次调，每次追加一版（只追加、不锁定、不出卡）。
 * 合入审阅取最新版；历次版本在过程里看。
 * 开始门（1007）：phase=start 的版本是「开始档案」（任务模型 + 检查项基线，见 start.ts），与方案档案共用表和版本序号；
 * latestPlanDoc / planHistory 只取 phase=plan（门判、审阅、规则路径都只认方案档案）。
 */

export const Rejected = z.object({ option: z.string().min(1).describe("放弃的方案"), why: z.string().min(1).describe("为什么放弃") });

export const latestPlanDoc = async (q: Queryable, taskId: string): Promise<PlanDocRow | null> => {
  const r = await q.query("select * from plan_doc where task_id = $1 and phase = 'plan' order by version desc limit 1", [taskId]);
  return r.rows[0] ? PlanDocRow.parse(r.rows[0]) : null;
};

export const planHistory = async (q: Queryable, taskId: string): Promise<PlanDocRow[]> =>
  (await q.query("select * from plan_doc where task_id = $1 and phase = 'plan' order by version", [taskId])).rows.map((x) => PlanDocRow.parse(x));

/** 对外的方案档案一版 */
export function planDocView(cfg: ServiceDeps["config"], projectKey: string, t: Pick<TaskRow, "issue_iid" | "code">, d: PlanDoc, full = true) {
  const base = {
    version: d.version,
    summary: d.summary,
    explain_url: d.explain_path ? explainUrl(cfg, projectKey, taskSlug(t), d.version) : null,
    explain_sha256: d.explain_sha256,
    impact_paths: d.impact_paths,
    /** gix#10014：不画图的理由（画了图为 null） */
    no_explain: d.explain_path ? null : ((d as { no_explain?: string | null }).no_explain ?? null),
    created_by: d.created_by,
    created_at: d.created_at,
  };
  const lint = (d.explain_lint ?? null) as LintResult | null;
  const check = lint ? { ok: lint.ok, size: lint.size, words: lint.words, limit: lint.limit, problems: lint.problems.filter(blocking).length } : null;
  return full ? { ...base, explain_lint: lint, body: d.body, rejected: d.rejected, ask_codes: d.ask_codes, legacy: d.legacy } : { ...base, explain_check: check };
}

export interface PlanSubmitInput {
  /** 开始门：start = 开始档案（必须带 intent，body / impact_paths 可省）；默认 plan */
  phase?: "start" | "plan";
  /** 已由 checkIntent 归一并附上核对结果（lint） */
  intent?: StoredIntent;
  /** 开始门的方向题（needs_alignment 时随开始门卡出；每个选项带「怎么验」） */
  direction?: CardQuestion;
  body?: string;
  impact_paths?: string[];
  summary?: string;
  rejected?: Array<z.infer<typeof Rejected>>;
  asks?: string[];
  explain_html?: string;
  explain_sha256?: string;
  /** 1011 放行门：结果一句话、偏离说明、动了哪里（只用于方案档案） */
  outcome?: string;
  deviations?: DeviationDecl[];
  areas?: AreaDecl[];
  /** gix#10014：不画图时写一句为什么（开始档案也可写在 intent.no_explain；交了图解就不收） */
  no_explain?: string;
  /** K3：核对篇幅下限用的改动规模（handler 在事务外取开着的合入请求的；没有为 null） */
  lint_changes?: { files: number; lines: number | null } | null;
  /** 第二轮 R2：只交改动（方案档案）；其余字段沿用上一版方案档案，服务端合成完整快照 */
  patch?: boolean;
  /** 第三轮 S2：handler 在事务外查好的落点图例（开始档案存进开始门卡，方案档案存进 arch_legend） */
  legend?: Legend | null;
}

/** 增量提交时改了哪些字段（返回给智能体一句话用） */
export type Patched = { from: number; fields: string[]; deviations: { replaced: string[]; added: string[] } };

/** 增量提交能带的字段（方案档案）；deviations 按 what 合并，其余整字段替换 */
const PATCH_FIELDS = ["body", "impact_paths", "summary", "outcome", "deviations", "areas", "rejected", "asks", "no_explain"] as const;

/**
 * 第二轮 R2（Q4）：plan_submit patch=true。以最新一版方案档案为底，只换入参里给了的字段；deviations 按 what 逐条替换、没有的追加。
 * 图解没重交就沿用上一版的文件和核对结果。历史仍是完整快照（门判、审阅只读完整版本，不改读的一侧）。
 */
async function mergePatch(q: Queryable, taskId: string, i: PlanSubmitInput): Promise<{ i: PlanSubmitInput; base: PlanDocRow; patched: Patched }> {
  if ((i.phase ?? "plan") !== "plan") throw new GixError("bad_input", "patch 只用于方案档案", "开始档案每版都是完整的任务模型：去掉 patch，或改交方案档案（phase 不填）");
  const base = await latestPlanDoc(q, taskId);
  if (!base) throw new GixError("bad_input", "还没有方案档案，不能只交改动", "第一版方案档案要完整交（去掉 patch）");
  const given = PATCH_FIELDS.filter((k) => i[k] !== undefined);
  const replaced: string[] = [];
  const added: string[] = [];
  let deviations = base.deviations;
  if (i.deviations) {
    deviations = [...base.deviations];
    for (const d of i.deviations) {
      const k = deviations.findIndex((x) => x.what.trim() === d.what.trim());
      if (k >= 0) {
        deviations[k] = d;
        replaced.push(d.what);
      } else {
        deviations.push(d);
        added.push(d.what);
      }
    }
  }
  const merged: PlanSubmitInput = {
    ...i,
    body: i.body ?? base.body ?? undefined,
    impact_paths: i.impact_paths ?? base.impact_paths,
    summary: i.summary ?? (i.explain_html ? undefined : base.summary ?? undefined),
    outcome: i.outcome ?? base.outcome ?? undefined,
    deviations,
    areas: i.areas ?? base.areas,
    rejected: i.rejected ?? (base.rejected as PlanSubmitInput["rejected"]),
    asks: i.asks ?? base.ask_codes,
    no_explain: i.no_explain ?? (i.explain_html ? undefined : base.no_explain ?? undefined),
  };
  return { i: merged, base, patched: { from: base.version, fields: [...given, ...(i.explain_html ? ["explain"] : [])], deviations: { replaced, added } } };
}

export async function submitPlan(
  w: WriteScope,
  deps: ServiceDeps,
  taskId: string,
  i0: PlanSubmitInput,
): Promise<{ doc: PlanDocRow; rule_added: string[]; lint: LintResult | null; hint: string | null; card: string | null; patched?: Patched }> {
  let i = i0;
  let carried: PlanDocRow | null = null;
  let patched: Patched | undefined;
  if (i0.patch) {
    // 先锁任务再取底版：并发的两次增量提交不会叠在同一底版上
    await lockTask(w.tx, taskId);
    const m = await mergePatch(w.tx, taskId, i0);
    i = m.i;
    patched = m.patched;
    if (!i0.explain_html) carried = m.base;
  }
  const phase = i.phase ?? "plan";
  if (i.direction && phase !== "start") throw new GixError("bad_input", "direction 只用于开始档案", "方向题带 phase: \"start\"");
  if (i.direction && i.intent?.readiness === "ready")
    throw new GixError("bad_input", "有方向题就是有待拍板的取舍，readiness 要写 needs_alignment", "readiness=needs_alignment：GIX 出开始门卡，把推断和方向题摆给人");
  if (i.direction) assertQuestions([i.direction]);
  if (phase === "start" && !i.intent) throw new GixError("bad_input", "phase=start 要带 intent（任务模型）", "intent = { statements: [{ part, text, source: { kind, ref? } }], readiness, reason }");
  if (phase === "plan") {
    if (i.intent) throw new GixError("bad_input", "intent 只用于开始档案", "写任务模型带 phase: \"start\"；方案档案不带 intent");
    if (!i.body?.trim()) throw new GixError("bad_input", "方案档案要有正文 body", "body 写问题 / 根因或目标 / 改哪里不改哪里；只写任务模型用 phase: \"start\"");
    if (!i.impact_paths?.length) throw new GixError("bad_input", "方案档案要有影响范围 impact_paths", "impact_paths 至少一条 glob，如 src/fhls/foreground*");
  }
  if (phase === "start" && (i.outcome || i.deviations?.length || i.areas?.length))
    throw new GixError("bad_input", "outcome / deviations / areas 只用于方案档案", "开始档案只带任务模型；结果一句话、偏离、动了哪里在方案档案（phase 不填）里交");
  const task = await lockTask(w.tx, taskId);
  if (["done", "dropped", "shelved"].includes(task.status))
    throw new GixError("task_closed", `${task.code} 已是「${task.status}」，不再收方案`, "要接着做先让人把任务改回进行中（task_set_status）");
  const project = await projectById(w.tx, task.project_id);
  const asks: string[] = [];
  for (const a of i.asks ?? []) {
    const code = a.trim().toUpperCase();
    // L-36：立项卡（确认后挂到建成的任务上）、开始门卡也认
    const c = await w.tx.query("select 1 from card where task_id = $1 and code = $2 and type in ('ask', 'intake', 'start')", [task.id, code]);
    if (!c.rows[0]) throw new GixError("bad_input", `${code} 不是 ${task.code} 的发问卡、立项卡或开始门卡`, "asks 填这个任务上的卡号 K-n：ask_human 返回的发问卡、立项时的立项卡、开始门卡");
    asks.push(code);
  }
  const n = await nextDocVersion(w.tx, task.id);
  const explainPath = i.explain_html ? await saveExplain(deps.config, project.key, taskSlug(task), n, i.explain_html) : null;
  const summary = i.summary?.trim() || (i.explain_html ? firstSentence(i.explain_html) : null);
  if (phase === "start" && i.no_explain?.trim() && !i.intent!.no_explain?.trim()) i.intent = { ...i.intent!, no_explain: i.no_explain.trim() };
  if (phase === "start") {
    // 先补规则要求项，再快照基线（基线 = 开始时的完整约定）；规则路径只认方案档案与任务影响范围，开始档案不参与
    const rule_added = await ensureRuleChecks(w, task);
    const doc = await insertStartDoc(w, deps, task, {
      intent: i.intent!, body: i.body, impact_paths: i.impact_paths, summary, asks, explain_path: explainPath, explain_sha256: i.explain_sha256 ?? null, version: n, created_by: actorText(w.actor),
    });
    const lint = i.explain_html ? await backfillLint(w, task, doc, i) : null;
    const hint = [intentHint(i.intent!), i.intent!.lint ? lintText(i.intent!.lint) : null].filter(Boolean).join(" ") || null;
    // P1：需要对齐 → 出开始门卡（推断 + 方向题 + 全部条文的确认清单），不再用普通发问卡；ready → 直接开工，约定标「开工时智能体的理解，你没确认过」
    const card = i.intent!.readiness === "needs_alignment" ? (await openStartCard(w, deps, task, doc, { direction: i.direction ?? null, legend: i.legend ?? null, explainUrl: explainPath ? explainUrl(deps.config, project.key, taskSlug(task), n) : null, explainVersion: explainPath ? n : null })).code : null;
    return { doc, rule_added, lint, hint, card };
  }
  const r = await w.tx.query(
    `insert into plan_doc(task_id, version, body, summary, explain_path, explain_sha256, impact_paths, rejected, ask_codes, created_by, created_at, outcome, deviations, areas, no_explain, arch_legend)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
    [task.id, n, i.body, summary, explainPath ?? carried?.explain_path ?? null, i.explain_sha256 ?? carried?.explain_sha256 ?? null, i.impact_paths, JSON.stringify(i.rejected ?? []), asks, actorText(w.actor), deps.now().toISOString(),
      i.outcome?.trim() || null, JSON.stringify(i.deviations ?? []), JSON.stringify(i.areas ?? []), explainPath || carried?.explain_path ? null : i.no_explain?.trim() || null, i.legend ? JSON.stringify(i.legend) : null],
  );
  const doc = PlanDocRow.parse(r.rows[0]);
  // 增量提交沿用上一版图解：核对结果一并带上（门判、审阅页按这一版读）
  if (carried?.explain_path && carried.explain_lint) {
    await w.tx.query("update plan_doc set explain_lint = $2 where id = $1", [doc.id, JSON.stringify(carried.explain_lint)]);
    doc.explain_lint = carried.explain_lint;
  }
  w.emit({
    action: "plan.submit",
    projectId: task.project_id,
    subjectType: "plan_doc",
    subjectId: doc.id,
    payload: { task_id: task.id, task: task.code, version: n, impact_paths: i.impact_paths, rejected: (i.rejected ?? []).length, asks, explain_sha256: i.explain_sha256 ?? null },
  });
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  const rule_added = await ensureRuleChecks(w, task);
  const lint = i.explain_html ? await backfillLint(w, task, doc, i) : null;
  return { doc, rule_added, lint, hint: null, card: null, ...(patched ? { patched } : {}) };
}

/** K3（X7）：规则要求项补上后再核图解（引用的检查项要存在），结果回填进这一版（plan_doc 唯一允许的一次更新） */
async function backfillLint(w: WriteScope, task: TaskRow, doc: PlanDoc, i: PlanSubmitInput): Promise<LintResult> {
  const lint = await lintForTask(w.tx, task, i.explain_html!, i.lint_changes ?? null);
  await w.tx.query("update plan_doc set explain_lint = $2 where id = $1", [doc.id, JSON.stringify(lint)]);
  doc.explain_lint = lint as unknown as Record<string, unknown>;
  w.emit({ action: "explain.lint", projectId: task.project_id, subjectType: "plan_doc", subjectId: doc.id, payload: { task: task.code, version: doc.version, ok: lint.ok, size: lint.size, words: lint.words, limit: lint.limit, problems: lint.problems.map((p) => p.kind) } });
  return lint;
}
