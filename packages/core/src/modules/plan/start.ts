import { AreaDecl, DeviationDecl } from "./brief.ts";
import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { PlanDoc } from "../../domain/entities.ts";
import { stableJson } from "../evidence/hash.ts";
import { codeRefWellFormed, normalizeStatement, unlocatedIdx } from "./intent-lint.ts";
import type { WriteScope } from "../../write/run-write.ts";
import type { TaskRow } from "../task/repo.ts";
import { ConfiguredReview, defaultReview, fitPlan, projectPolicy, reviewerOptions, suggestReview } from "../review/plan.ts";
import { resolvedDefault } from "../review/executor.ts";

/**
 * 开始档案（开始门 S1 / S2 / S4，计划「接口约定」第 1–3 条）：plan_submit phase=start 写的那一版 plan_doc。
 * 内容 = 任务模型 intent（每条陈述标来源 + 智能体的齐备判断）+ GIX 在那一刻对检查项做的基线快照 checks_baseline。
 * 与方案档案共用 plan_doc 与版本序号，只追加；最新一版开始档案就是基线。全部只提示，不进合入门判定。
 */

export const INTENT_PARTS = ["now", "goal", "out", "done", "how"] as const;
export const SOURCE_KINDS = ["issue", "lead", "code", "rule", "human", "inferred", "agent"] as const;
export const PART_LABEL: Record<(typeof INTENT_PARTS)[number], string> = { now: "现在", goal: "做完", out: "不做", done: "怎么算做到", how: "大致怎么做" };

export const IntentStatement = z.object({
  part: z.enum(INTENT_PARTS).describe("now 现在是什么情况 / goal 做完变成什么样 / out 不做什么 / done 怎么算做到 / how 大致怎么做"),
  text: z.string().min(1).describe("用人的语言写的一句陈述"),
  source: z.object({
    kind: z
      .enum(SOURCE_KINDS)
      .describe(
        "来源：issue 原文 / lead 线索 / code 代码事实 / rule 规则 / human 人说的 / inferred 推断（没核实，要人确认）/ agent 智能体定的（有明显答案、可撤回的技术取舍，你定了，人可推翻；必须带 why）",
      ),
    ref: z.string().optional().describe("出处：issue 原文引用、规则编号、发问卡号等；code 写仓库内完整相对路径 + 行号（path:line 或 path:a-b），多个用「；」分隔"),
    why: z.string().optional().describe("kind=agent 必填：为什么这样定（答案为什么明显、以后怎么改回），一两句人话；text 只写定了什么"),
  }),
});
export type IntentStatement = z.infer<typeof IntentStatement>;

/** 代价（第 17 版 S3）：大概多大、会不会动难撤回的东西；线索还要写「先放着」「不做」各会怎样 */
export const StartCost = z.object({
  size: z.string().min(1).describe("大概多大：人话说工作量和规模，如「约 1 天；只动回前台那一处」"),
  hard: z.array(z.string()).default([]).describe("会动的难撤回的东西（数据库表结构、对外接口、技能分发、发版、删数据……）；不动就给空数组。GIX 另按预计改动路径补一份 hard_auto"),
  lines: z.number().int().nonnegative().optional().describe("gix#10016：预计改动多少行（去掉测试）；超过约 800 行时 GIX 建议加强审（开始门「怎么审」的预填）"),
  hold: z.string().optional().describe("「先放着」会怎样（一句人话；线索立项时写）"),
  drop: z.string().optional().describe("「不做」会怎样（一句人话；线索立项时写）"),
});
export type StartCost = z.infer<typeof StartCost>;

/** 三句人话（gix#10014 A）：开始门首屏先给这三句，再给要你拍板的 */
export const Plain = z.object({
  problem: z.string().min(1).describe("出了什么问题（人能感受到的现象）"),
  impact: z.string().min(1).describe("对你有什么影响"),
  change: z.string().min(1).describe("打算怎么改（一句，不写做法细节）"),
});
export type Plain = z.infer<typeof Plain>;

export const Intent = z.object({
  statements: z.array(IntentStatement).min(1).describe("任务模型：现在 → 做完 → 不做 → 怎么算做到 →（复杂时）大致怎么做"),
  readiness: z
    .enum(["ready", "needs_alignment"])
    .describe("ready = 任务明确、准确、可验证，且没有待拍板的取舍，直接开工（只记一笔）；needs_alignment = 四条有一条不满足，GIX 出开始门卡把推断和取舍摆给人"),
  reason: z.string().min(1).describe("为什么这样判断（一句话）"),
  line: z.string().optional().describe("一句话：这是什么事（人话，开始门和放行门首层都用它）；不给取「做完」那条"),
  worth: z.string().optional().describe("值不值得做：轻重缓急与理由（issue 已决定要做时写影响面即可）"),
  cost: StartCost.optional().describe("代价：大概多大、会不会动难撤回的东西；线索还写先放着 / 不做的后果"),
  plain: Plain.optional().describe(
    "三句人话（gix#10014，开始门首屏最先显示）：problem 出了什么问题 / impact 对你有什么影响 / change 打算怎么改；对着没看过 issue 的人写，不是条文的复述。不给就显示一句话",
  ),
  no_explain: z
    .string()
    .optional()
    .describe("不画任务图解时写一句为什么（开始门在放图的位置显示「智能体判断不需要图解：理由」）；交了图解就不写"),
});
export type Intent = z.infer<typeof Intent>;

/** 基线里一条检查项（接口约定 2：code / name / category / criteria / when / source；另带 required_level，放宽证据级别也算判据改动） */
export const BaselineCheck = z.object({
  code: z.string(),
  name: z.string(),
  category: z.string(),
  criteria: z.unknown(),
  when: z.string(),
  source: z.string(),
  required_level: z.string().nullable().optional(),
});
export type BaselineCheck = z.infer<typeof BaselineCheck>;

/** plan_doc 一行（含 1007 新列；旧数据 phase 缺省为 plan） */
/** 库里存的任务模型：提交时 GIX 的核对结果一并存下（lint；智能体不能传，入参 Intent 没有这个字段） */
export const IntentLintProblem = z.object({
  i: z.number().int(),
  at: z.string(),
  kind: z.enum(["source", "term"]),
  ref: z.string().optional(),
  word: z.string().optional(),
  code: z.string().optional(),
  detail: z.string(),
});
export const StoredIntent = Intent.extend({
  lint: z.object({ ok: z.boolean(), problems: z.array(IntentLintProblem), repo_checked: z.boolean() }).nullable().optional(),
  /** gix#10016：这一版带的审法（GIX 写：智能体交的开始档案是预填；人确认 / 授权的那版是人定的）。智能体入参 Intent 没有这个字段 */
  review: ConfiguredReview.nullable().optional(),
});
export type StoredIntent = z.infer<typeof StoredIntent>;

export const PlanDocRow = PlanDoc.extend({
  phase: z.enum(["start", "plan"]).default("plan"),
  intent: StoredIntent.nullable().default(null),
  checks_baseline: z.array(BaselineCheck).nullable().default(null),
  /** 1011 放行门：结果一句话、偏离说明、动了哪里（旧版本为 null / 空） */
  outcome: z.string().nullable().default(null),
  deviations: z.array(DeviationDecl).default([]),
  areas: z.array(AreaDecl).default([]),
  /** gix#10014（1040）：方案档案不画图时智能体写的理由（开始档案用 intent.no_explain；旧版本为 null） */
  no_explain: z.string().nullable().default(null),
});
export type PlanDocRow = z.infer<typeof PlanDocRow>;

/**
 * 各类陈述数（IQ-D2）：inferred = 没核实的推断 + 代码出处定位不了的（待补到行，按推断算）；agent = 智能体定的（不算推断，也不算人说的）。
 * 先按旧数据兼容规则归一（inferred + ref「智能体定」→ agent）。
 */
export function intentCounts(i: Pick<Intent, "statements"> & { lint?: StoredIntent["lint"] }): { inferred: number; unlocated: number; agent: number } {
  const ss = i.statements.map(normalizeStatement);
  const un = unlocatedIdx(i.lint);
  // 没存核对结果的旧数据：按写法判（和界面同一套规则）
  const bad = (k: number) => ss[k]!.source.kind === "code" && (i.lint ? un.has(k) : !codeRefWellFormed(ss[k]!.source.ref));
  const unlocated = ss.filter((_, k) => bad(k)).length;
  return { inferred: ss.filter((s) => s.source.kind === "inferred").length + unlocated, unlocated, agent: ss.filter((s) => s.source.kind === "agent").length };
}

/** readiness=ready 却有推断（含定位不了的代码出处）：不拒，给提示（接口约定 1）；智能体定的不算推断 */
export function intentHint(i: Intent & { lint?: StoredIntent["lint"] }): string | null {
  const c = intentCounts(i);
  if (i.readiness === "ready" && c.inferred)
    return `判断为 ready，但有 ${c.inferred} 条陈述来源是 inferred（推断${c.unlocated ? `，其中 ${c.unlocated} 条是代码出处定位不了、按推断算` : ""}）：推断是唯一可能偏离意图的地方，要么补出处（代码写到 path:行号），要么改成 needs_alignment 用 ask_human 找人对齐；有明显答案、可撤回的取舍写成 agent（智能体定的）并带 why`;
  return null;
}

/** 开始档案正文（plan_doc.body 非空；没给 body 时由任务模型生成，给历史 / 旧视图看） */
export function intentBody(i: Intent): string {
  const lines: string[] = [`任务模型（${i.readiness === "ready" ? "信息齐备，直接开工" : "需要找人对齐"}：${i.reason}）`];
  for (const part of INTENT_PARTS) {
    const xs = i.statements.filter((s) => s.part === part);
    if (!xs.length) continue;
    lines.push("", `**${PART_LABEL[part]}**`, ...xs.map((s) => `- ${s.text}（${s.source.kind === "agent" ? "智能体定的" : s.source.kind}${s.source.ref ? `：${s.source.ref}` : ""}${s.source.why ? `；理由：${s.source.why}` : ""}）`));
  }
  return lines.join("\n");
}

/** 当前有效检查项快照（按编号排） */
export async function snapshotChecks(q: Queryable, taskId: string): Promise<BaselineCheck[]> {
  const r = await q.query(
    `select code, name, category, criteria, run_when as "when", source, required_level from "check" where task_id = $1 and status = 'active' order by code`,
    [taskId],
  );
  return r.rows.map((x) => BaselineCheck.parse(x));
}

export const startDocs = async (q: Queryable, taskId: string): Promise<PlanDocRow[]> =>
  (await q.query("select * from plan_doc where task_id = $1 and phase = 'start' order by version", [taskId])).rows.map((x) => PlanDocRow.parse(x));

export const latestStartDoc = async (q: Queryable, taskId: string): Promise<PlanDocRow | null> => {
  const r = await q.query("select * from plan_doc where task_id = $1 and phase = 'start' order by version desc limit 1", [taskId]);
  return r.rows[0] ? PlanDocRow.parse(r.rows[0]) : null;
};

/**
 * 写一版开始档案（plan_submit phase=start、立项卡确认后 system:intake 都走这里）。调用方已锁任务、已补规则要求项。
 * 版本号与方案档案共用一个序号（图解按版本号存文件、审阅页图解路由按版本取）。
 */
export async function insertStartDoc(
  w: WriteScope,
  deps: ServiceDeps,
  task: Pick<TaskRow, "id" | "project_id" | "code">,
  o: { intent: StoredIntent; body?: string | null; impact_paths?: string[]; summary?: string | null; asks?: string[]; explain_path?: string | null; explain_sha256?: string | null; version?: number; created_by: string },
): Promise<PlanDocRow> {
  const n = o.version ?? (await nextDocVersion(w.tx, task.id));
  const baseline = await snapshotChecks(w.tx, task.id);
  // gix#10016：调用方没给审法（智能体交的开始档案、立项直接建的）→ GIX 预填：项目默认优先，没设用按风险算的建议
  if (o.intent.review === undefined) o = { ...o, intent: { ...o.intent, review: await prefillReview(w.tx, task, { impact_paths: o.impact_paths, hard: o.intent.cost?.hard, lines: o.intent.cost?.lines }, deps) } };
  const goal = o.intent.statements.find((s) => s.part === "goal")?.text ?? null;
  const r = await w.tx.query(
    `insert into plan_doc(task_id, version, phase, intent, checks_baseline, body, summary, explain_path, explain_sha256, impact_paths, rejected, ask_codes, created_by, created_at)
     values ($1,$2,'start',$3,$4,$5,$6,$7,$8,$9,'[]',$10,$11,$12) returning *`,
    [task.id, n, JSON.stringify(o.intent), JSON.stringify(baseline), o.body?.trim() || intentBody(o.intent), o.summary?.trim() || goal, o.explain_path ?? null, o.explain_sha256 ?? null, o.impact_paths ?? [], o.asks ?? [], o.created_by, deps.now().toISOString()],
  );
  const doc = PlanDocRow.parse(r.rows[0]);
  w.emit({
    action: "plan.submit",
    projectId: task.project_id,
    subjectType: "plan_doc",
    subjectId: doc.id,
    payload: {
      task_id: task.id, task: task.code, version: n, phase: "start", readiness: o.intent.readiness,
      ...intentCounts(o.intent), baseline: baseline.map((c) => c.code), created_by: o.created_by,
    },
  });
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  return doc;
}

/** 按任务影响范围 + 这一版预计改动路径 + 约定里写的难撤回动作，算预填的审法 */
export async function prefillReview(q: Queryable, task: Pick<TaskRow, "id" | "project_id">, o: { impact_paths?: string[]; hard?: string[]; lines?: number | null }, deps: ServiceDeps): Promise<ConfiguredReview> {
  const t = await q.query<{ impact_paths: string[] | null }>("select impact_paths from task where id = $1", [task.id]);
  const paths = [...new Set([...(t.rows[0]?.impact_paths ?? []), ...(o.impact_paths ?? [])])];
  const s = suggestReview({ paths, hard: o.hard ?? [], lines: o.lines ?? null });
  // 审核 RV-5851628c 第 1 条：GIX 的建议按本机能拉起的配（默认审核者设不了强度就换一种能设的），预填出来的就一定跑得了
  const rd = await resolvedDefault(q, task.project_id, task.id);
  const fitted = { ...s, plan: fitPlan(s.plan, reviewerOptions(deps), rd.resolved, rd.avoid) };
  return defaultReview(await projectPolicy(q, task.project_id), fitted);
}

export async function nextDocVersion(q: Queryable, taskId: string): Promise<number> {
  return ((await q.query<{ v: number }>("select coalesce(max(version), 0)::int as v from plan_doc where task_id = $1", [taskId])).rows[0]!.v) + 1;
}

/* ───────── 视图片段 ───────── */

export type IntentView = {
  version: number;
  readiness: Intent["readiness"];
  reason: string;
  statements: IntentStatement[];
  at: string;
  by: string;
  /** 提交时 GIX 的核对结果（旧版本为 null）；以下几项 intentView 都会给，手搭的视图可省 */
  lint?: StoredIntent["lint"] | null;
  inferred?: number;
  unlocated?: number;
  agent?: number;
};

/** 读的时候按旧数据兼容规则归一（「智能体定」→ agent） */
export function intentView(d: PlanDocRow): IntentView | null {
  if (!d.intent) return null;
  const ss = d.intent.statements.map(normalizeStatement);
  return { version: d.version, readiness: d.intent.readiness, reason: d.intent.reason, statements: ss, at: d.created_at, by: d.created_by, lint: d.intent.lint ?? null, ...intentCounts(d.intent) };
}

/** summary 视图：{ readiness, goal, inferred, agent }；inferred 含定位不了的代码出处 */
export function intentBrief(v: IntentView | null) {
  if (!v) return null;
  const c = v.inferred === undefined || v.agent === undefined ? intentCounts(v) : { inferred: v.inferred, agent: v.agent };
  return { readiness: v.readiness, goal: v.statements.find((s) => s.part === "goal")?.text ?? null, inferred: c.inferred, agent: c.agent };
}

/** 两版任务模型的差异（按 part + text 比；来源变了算改） */
export function intentDiff(a: IntentView, b: IntentView) {
  const key = (s: IntentStatement) => `${s.part}\u0000${s.text}`;
  const ka = new Map(a.statements.map((s) => [key(s), s]));
  const kb = new Map(b.statements.map((s) => [key(s), s]));
  const added = b.statements.filter((s) => !ka.has(key(s))).map((s) => ({ part: s.part, text: s.text, source: s.source }));
  const removed = a.statements.filter((s) => !kb.has(key(s))).map((s) => ({ part: s.part, text: s.text, source: s.source }));
  const resourced = b.statements
    .filter((s) => ka.has(key(s)) && stableJson(ka.get(key(s))!.source) !== stableJson(s.source))
    .map((s) => ({ part: s.part, text: s.text, from: ka.get(key(s))!.source, to: s.source }));
  return { added, removed, resourced, readiness: a.readiness === b.readiness ? null : { from: a.readiness, to: b.readiness } };
}

export type ChecksDiff = {
  baseline_version: number;
  added: string[];
  removed: Array<{ code: string; name: string }>;
  changed: Array<{ code: string; field: "name" | "category" | "criteria" | "when" | "required_level"; from: unknown; to: unknown }>;
};

const DIFF_FIELDS = ["name", "category", "criteria", "when", "required_level"] as const;

/** 相对基线（最新一版开始档案的快照）的检查项差异；没有开始档案为 null（接口约定 3） */
export function checksDiffOf(baseline: { version: number; checks: BaselineCheck[] } | null, current: BaselineCheck[]): ChecksDiff | null {
  if (!baseline) return null;
  const cur = new Map(current.map((c) => [c.code, c]));
  const base = new Map(baseline.checks.map((c) => [c.code, c]));
  const changed: ChecksDiff["changed"] = [];
  for (const b of baseline.checks) {
    const c = cur.get(b.code);
    if (!c) continue;
    for (const f of DIFF_FIELDS) {
      const from = f === "required_level" ? (b.required_level ?? null) : b[f];
      const to = f === "required_level" ? (c.required_level ?? null) : c[f];
      // 旧快照没存 required_level（undefined）时不比
      if (f === "required_level" && b.required_level === undefined) continue;
      if (stableJson(from ?? null) !== stableJson(to ?? null)) changed.push({ code: b.code, field: f, from, to });
    }
  }
  return {
    baseline_version: baseline.version,
    added: current.filter((c) => !base.has(c.code)).map((c) => c.code),
    removed: baseline.checks.filter((b) => !cur.has(b.code)).map((b) => ({ code: b.code, name: b.name })),
    changed,
  };
}
