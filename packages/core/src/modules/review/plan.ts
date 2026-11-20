import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { DEFAULT_REVIEWER_OPTIONS, REVIEW_EFFORTS, type ReviewerKind, type ReviewerOptions } from "../../ports/reviewer.ts";
import { stableJson } from "../evidence/hash.ts";
import { hardOf } from "../task/hard.ts";
import { GixError } from "../../tools/result.ts";

/**
 * gix#10016（K-37）：交叉审核的「怎么审」由人在开始门配。
 * - 审法 ReviewPlan = 审不审（skip / review）+ 每轮一行（审核者种类、模型、推理强度；空 = 用默认）+ 一段给审核者的提示。
 * - 预填顺序：项目设了默认审法就用项目默认，没设用 GIX 按改动风险算的建议（免审 / 标准 / 加强）；两者不一致时卡上都显示。
 * - 人在开始门确认后，审法随开工约定（存在那一版开始档案的 intent.review 里）；开工后要改走回开始门（start_back 选项带 review）。
 * - 人设的轮数是计划：第 n 轮按第 n 行拉起，超出沿用最后一行，GIX 只提示「超出你设的 N 轮」、不拦。
 */

export const ReviewerKindZ = z.enum(["codex", "claude", "glm"]);
export const ReviewEffortZ = z.enum(REVIEW_EFFORTS);

export const ReviewRound = z
  .object({
    reviewer: ReviewerKindZ.nullable().optional().describe("这一轮用哪种审核者；不给 = 按执行者种类和项目默认表选"),
    model: z.string().trim().min(1).max(100).nullable().optional().describe("模型名；不给 = 服务配置里的默认"),
    effort: ReviewEffortZ.nullable().optional().describe("推理强度 low / medium / high / xhigh / max；不给 = 命令行自己的默认值"),
  })
  .strict();
export type ReviewRound = z.infer<typeof ReviewRound>;

export const ReviewPlan = z
  .object({
    mode: z.enum(["skip", "review"]).describe("skip = 免审、人自己把关（合入前不拉起审核者）；review = 要审"),
    rounds: z.array(ReviewRound).max(10).default([]).describe("每轮一行；mode=review 时至少一行（空行 = 都用默认）"),
    note: z.string().trim().max(4000).nullable().optional().describe("给审核者的一段提示（拼进审核提示词）"),
  })
  .strict();
export type ReviewPlan = z.infer<typeof ReviewPlan>;

export const REVIEW_TIERS = ["skip", "standard", "strong"] as const;
export type ReviewTier = (typeof REVIEW_TIERS)[number];
export const TIER_LABEL: Record<ReviewTier, string> = { skip: "免审", standard: "标准", strong: "加强" };

export const ReviewSuggestion = z.object({
  tier: z.enum(REVIEW_TIERS),
  plan: ReviewPlan,
  /** 依据（人话，一条一句） */
  reasons: z.array(z.string()),
});
export type ReviewSuggestion = z.infer<typeof ReviewSuggestion>;

export const REVIEW_BY = ["human", "project", "gix"] as const;
export type ReviewBy = (typeof REVIEW_BY)[number];
export const BY_LABEL: Record<ReviewBy, string> = { human: "你配的", project: "项目默认", gix: "GIX 建议" };

/** 约定里的审法：配的内容 + 谁配的 + 当时的 GIX 建议和项目默认（开始门上两者不一致时都显示） */
export const ConfiguredReview = ReviewPlan.extend({
  by: z.enum(REVIEW_BY),
  suggestion: ReviewSuggestion.nullable().optional(),
  project_default: ReviewPlan.nullable().optional(),
});
export type ConfiguredReview = z.infer<typeof ConfiguredReview>;

/**
 * 建议档位里「对外接口」只认接口定义文件（openapi / proto / 接口文档）：放行门按目录把 routes/ 下的实现也算对外接口（宁多勿漏、只作标注），
 * 拿来定审法会把只改了接口实现里一处判断的任务（如 gix#10013 改 routes/mcp.ts 记客户端名）也推成加强。接口真要变，开工约定里写了难撤回动作照样加强。
 */
const INTERFACE_DEF = /\.proto$|openapi\.(ya?ml|json)$|(^|\/)docs\/接口-|(^|\/)(openapi|proto)\//;

/** 去掉测试后改动超过这么多行 → 加强 */
export const STRONG_LINES = 800;

const isTestPath = (p: string) => /(^|\/)(test|tests|__tests__|e2e)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
/** 只改文档（不算代码改动）的路径：Markdown / 纯文本 / docs 目录 */
export const isDocPath = (p: string) => /\.(md|mdx|txt|rst|adoc)$/i.test(p) || /(^|\/)docs?\//.test(p);

export const TIER_PLAN: Record<ReviewTier, ReviewPlan> = {
  skip: { mode: "skip", rounds: [] },
  // 今天的审法：默认审核者、默认强度，建议两轮内收敛
  standard: { mode: "review", rounds: [{}, {}] },
  // 两轮，第一轮最高推理强度
  strong: { mode: "review", rounds: [{ effort: "max" }, {}] },
};

/**
 * GIX 按改动风险算建议档位（只作预填）：
 * 碰到难撤回的东西（数据库表、对外接口、技能；按路径判，复用放行门的规则）、或约定里写了难撤回动作、或去掉测试后改动超过约 800 行 → 加强；
 * 其余有代码改动 → 标准；改动全是文档 → 免审；还不知道改哪些文件 → 标准。
 */
export function suggestReview(o: { paths: string[]; hard?: string[]; lines?: number | null }): ReviewSuggestion {
  const reasons: string[] = [];
  const auto = [...new Set(o.paths.flatMap((p) => hardOf(p).filter((h) => h !== "对外接口" || INTERFACE_DEF.test(p))))];
  const declared = (o.hard ?? []).map((h) => h.trim()).filter(Boolean).filter((h) => !auto.includes(h));
  if (auto.length) reasons.push(`改了${auto.join("、")}`);
  if (declared.length) reasons.push(`开工约定里写了难撤回动作：${declared.join("、")}`);
  if (o.lines != null && o.lines > STRONG_LINES) reasons.push(`去掉测试后改动约 ${o.lines} 行（超过 ${STRONG_LINES} 行）`);
  if (reasons.length) return { tier: "strong", plan: TIER_PLAN.strong, reasons };
  const code = o.paths.filter((p) => !isDocPath(p));
  if (o.paths.length && !code.length) return { tier: "skip", plan: TIER_PLAN.skip, reasons: ["只改文档，没有代码改动"] };
  return {
    tier: "standard",
    plan: TIER_PLAN.standard,
    reasons: [o.paths.length ? `有代码改动（${code.length} 个文件），没碰难撤回的东西` : "还不知道会改哪些文件，按有代码改动算"],
  };
}

/** 改动行数（去掉测试） */
export function nonTestLines(stats: Array<{ path: string; added: number | null; removed: number | null }>): number | null {
  const xs = stats.filter((s) => !isTestPath(s.path));
  if (xs.some((s) => s.added == null || s.removed == null)) return null;
  return xs.reduce((n, s) => n + (s.added ?? 0) + (s.removed ?? 0), 0);
}

/** 规整：要审至少一行；免审不留行；空字段去掉 */
export function normalizePlan(p: ReviewPlan): ReviewPlan {
  const rounds = p.mode === "skip" ? [] : (p.rounds.length ? p.rounds : [{}]).map((r) => ({ ...(r.reviewer ? { reviewer: r.reviewer } : {}), ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}) }));
  const note = p.note?.trim() || null;
  return { mode: p.mode, rounds, ...(note ? { note } : {}) };
}

export const samePlan = (a: ReviewPlan | null | undefined, b: ReviewPlan | null | undefined): boolean =>
  !!a && !!b && stableJson(normalizePlan(a)) === stableJson(normalizePlan(b));

export async function projectPolicy(q: Queryable, projectId: string): Promise<ReviewPlan | null> {
  const r = await q.query<{ review_policy: unknown }>("select review_policy from project where id = $1", [projectId]);
  const v = r.rows[0]?.review_policy;
  if (!v) return null;
  const p = ReviewPlan.safeParse(v);
  return p.success ? normalizePlan(p.data) : null;
}

/** 预填：项目默认优先，没设用 GIX 建议；两样都记下（卡上不一致时都显示） */
export function defaultReview(policy: ReviewPlan | null, suggestion: ReviewSuggestion): ConfiguredReview {
  const base = policy ?? suggestion.plan;
  return { ...normalizePlan(base), by: policy ? "project" : "gix", suggestion, project_default: policy };
}

/** 本机可选项（服务配置）；测试 / 旧端口没有就用默认表 */
export const reviewerOptions = (deps: ServiceDeps): ReviewerOptions => deps.ports.reviewer.options?.() ?? DEFAULT_REVIEWER_OPTIONS;

/** 校验一份审法：审核者要在本机配了的种类里、模型在可选列表里（列表为空只认默认）、强度这一种能设；不能和执行者同一种 */
export function checkPlan(p: ReviewPlan, opts: ReviewerOptions, o: { executor?: ReviewerKind | null; maybe?: ReviewerKind[]; where: string }): ReviewPlan {
  const plan = normalizePlan(p);
  const kinds = Object.keys(opts) as ReviewerKind[];
  plan.rounds.forEach((r, k) => {
    const at = `${o.where}第 ${k + 1} 轮`;
    if (r.reviewer && !opts[r.reviewer]) throw new GixError("bad_input", `${at}的审核者 ${r.reviewer} 本机没配`, `可选：${kinds.join(" / ")}（服务配置 review）`);
    const same = r.reviewer && o.executor && [o.executor, ...(o.maybe ?? [])].includes(r.reviewer);
    if (same) throw new GixError("bad_input", `${at}的审核者 ${r.reviewer} 和执行者是同一种模型`, "交叉审核要换一种模型审；换一种，或留空按默认表选");
    const op = r.reviewer ? opts[r.reviewer]! : null;
    if (r.model && op && op.models.length && !op.models.includes(r.model)) throw new GixError("bad_input", `${at}的模型 ${r.model} 不在 ${r.reviewer} 的可选列表里`, `可选：${op.models.join(" / ")}（服务配置 review.models）`);
    if (r.model && !r.reviewer) throw new GixError("bad_input", `${at}写了模型但没写审核者`, "模型跟着审核者种类走：先选审核者");
    if (r.effort && op && !op.efforts.length) throw new GixError("bad_input", `${at}的审核者 ${r.reviewer} 设不了推理强度`, "这一种留空，用它自己的默认值");
  });
  return plan;
}

/**
 * 审核 RV-5851628c 第 1 条：没写审核者、配了强度的那几轮，按执行者种类解析出的默认审核者（resolved）设不了这个强度时——
 * fitPlan：GIX 预填时换成能设强度、又不和执行者同一种的审核者（都没有就去掉强度）；
 * unrunnable：人确认时据此拒绝，写清哪一轮、为什么。执行者还认不出（resolved 为 null）时不判，拉起那一刻再兜底。
 */
export type DefaultReviewer = { resolved: ReviewerKind | null; avoid: ReviewerKind[]; ambiguous?: ReviewerKind[] | null };
export function fitPlan(p: ReviewPlan, opts: ReviewerOptions, rd: DefaultReviewer): ReviewPlan {
  const { resolved, avoid } = rd;
  if (!resolved) return p;
  const can = (k: ReviewerKind, e: string | null | undefined) => !e || (opts[k]?.efforts ?? []).includes(e);
  const alt = (e: string | null | undefined) => (Object.keys(opts) as ReviewerKind[]).find((k) => !avoid.includes(k) && can(k, e));
  return {
    ...p,
    rounds: p.rounds.map((r) => {
      if (r.reviewer) return r;
      // 执行者种类分不清、默认审核者对它们不一样 → 每一轮都写明审核者；否则只在默认审核者设不了强度时换
      if (!rd.ambiguous?.length && can(resolved, r.effort)) return r;
      const k = alt(r.effort);
      return k ? { ...r, reviewer: k } : { ...r, effort: undefined };
    }),
  };
}
export function unrunnable(p: ReviewPlan, opts: ReviewerOptions, rd: DefaultReviewer): string | null {
  const { resolved } = rd;
  if (!resolved || p.mode === "skip") return null;
  const rows = p.rounds.length ? p.rounds : [{}];
  if (rd.ambiguous?.length) {
    const k = rows.findIndex((r) => !r.reviewer);
    if (k >= 0) return `执行者可能是 ${rd.ambiguous.map((x) => REVIEWER_LABEL[x] ?? x).join(" 或 ")}，默认审核者对它们不一样，第 ${k + 1} 轮要写明审核者`;
  }
  const k = rows.findIndex((r) => r.effort && !r.reviewer && !(opts[resolved]?.efforts ?? []).includes(r.effort));
  return k < 0 ? null : `第 ${k + 1} 轮没写审核者、配了强度${EFFORT_LABEL[rows[k]!.effort!] ?? ""}，按默认会由 ${REVIEWER_LABEL[resolved] ?? resolved} 审，它设不了强度`;
}

/** 第 n 轮按哪一行（超出沿用最后一行） */
export function roundOf(p: ReviewPlan, n: number): ReviewRound {
  return p.rounds[Math.min(n, p.rounds.length) - 1] ?? {};
}

/** 给人看的名字（界面 12-start-gate.js 用同一套） */
export const REVIEWER_LABEL: Record<string, string> = { codex: "Codex", claude: "Claude", glm: "GLM" };
export const EFFORT_LABEL: Record<string, string> = { low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" };
export const effortText = (e: string | null | undefined) => (e ? `强度${EFFORT_LABEL[e] ?? e}` : null);
const roundText = (r: ReviewRound) => [r.reviewer ? REVIEWER_LABEL[r.reviewer] ?? r.reviewer : "默认审核者", r.model, effortText(r.effort)].filter(Boolean).join(" · ");

/** 一行人话：「免审，你自己把关」/「审 2 轮：① codex · 强度 max ② 默认审核者」 */
export function planText(p: ReviewPlan): string {
  if (p.mode === "skip") return "免审，你自己把关";
  const rs = p.rounds.length ? p.rounds : [{}];
  return `审 ${rs.length} 轮：${rs.map((r, k) => `第 ${k + 1} 轮 ${roundText(r)}`).join("；")}${p.note ? "；带一段给审核者的提示" : ""}`;
}

/** 审法连同给审核者的提示原文（授权页要看清授权的是哪一段提示，审核 RV-e4f656a4 第 1 条） */
export function planTextFull(p: ReviewPlan): string {
  return `${planText({ ...p, note: null })}${p.note?.trim() ? `；给审核者的提示：「${p.note.trim()}」` : ""}`;
}

/** 约定里的审法一句话（带谁配的；项目默认和 GIX 建议不一致时补一句建议和依据） */
export function configuredText(c: ConfiguredReview): string {
  const s = c.suggestion;
  const diff = s && !samePlan(s.plan, c) ? `；GIX 建议${TIER_LABEL[s.tier]}${s.reasons.length ? `（${s.reasons.join("；")}）` : ""}` : "";
  return `${planText(c)}（${BY_LABEL[c.by]}）${diff}`;
}

/** 审核提示词里的重点：人写的提示 + 开工约定里的难撤回动作、智能体定的取舍、选定的方向 */
export function focusLines(o: { note?: string | null; hard: string[]; decided: string[]; direction: string[] }): string[] {
  const out: string[] = [];
  if (o.note?.trim()) out.push(`人在开始门给你的提示：${o.note.trim()}`);
  if (o.hard.length) out.push(`难撤回的改动（重点看是否安全、能否回退）：${o.hard.join("；")}`);
  if (o.decided.length) out.push(`智能体自己定的取舍（重点看是否站得住、有没有漏掉的边界）：\n${o.decided.map((x) => `- ${x}`).join("\n")}`);
  if (o.direction.length) out.push(`人选定的方向（实现不能偏离）：${o.direction.join("；")}`);
  return out;
}
