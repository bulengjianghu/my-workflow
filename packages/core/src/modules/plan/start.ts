import type { SchemaSlim } from "../../tools/publish.ts";
import { AreaDecl, DeviationDecl } from "./brief.ts";
import { IntentStructure } from "./structure.ts";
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
export const SOURCE_KINDS = ["issue", "lead", "code", "rule", "human", "inferred", "agent", "design"] as const;
export const PART_LABEL: Record<(typeof INTENT_PARTS)[number], string> = { now: "现在", goal: "做完", out: "不做", done: "怎么算做到", how: "大致怎么做" };

export const IntentStatement = z.object({
  part: z.enum(INTENT_PARTS).describe("now 现在是什么情况 / goal 做完变成什么样 / out 不做什么 / done 怎么算做到 / how 大致怎么做"),
  text: z.string().min(1).describe("用人的语言写的一句陈述"),
  source: z.object({
    kind: z
      .enum(SOURCE_KINDS)
      .describe(
        "来源：issue 原文 / lead 线索 / code 代码事实 / rule 规则 / human 人说的 / inferred 推断 / agent 智能体定的（必须带 why）/ design 架构设计（架构台描述或约定草图）；怎么选见 gix-claim 的 start.md",
      ),
    ref: z.string().optional().describe("出处；code 写完整相对路径 + 行号（path:line），多个用「；」；design 写 <设计>#<部分>（约定草图写 sketch#<模块或关系 ID>，架构台描述写 <项目>#<模块 ID>）"),
    why: z.string().optional().describe("kind=agent 必填：为什么这样定、以后怎么改回"),
  }),
  gist: z
    .string()
    .optional()
    .describe("要点（可选）：一句人话说这条要人定什么，卡上先显示它"),
});
export type IntentStatement = z.infer<typeof IntentStatement>;

/** 代价（第 17 版 S3）：大概多大、会不会动难撤回的东西；线索还要写「先放着」「不做」各会怎样 */
export const StartCost = z.object({
  size: z.string().min(1).describe("大概多大：人话说工作量和规模，如「约 1 天；只动回前台那一处」"),
  hard: z.array(z.string()).default([]).describe("会动的难撤回的东西（表结构、对外接口、技能分发……）；不动给空数组"),
  hard_arch: z
    .array(z.string())
    .optional()
    .describe("结构上难撤回的（融合 W3 G2）：按架构台的判定写（arch diff 的 structuralHard：跨层依赖、动了对外入口、新模块……，照抄 text）；开始门标「架构台判」。GIX 按路径判不出这一类"),
  lines: z.number().int().nonnegative().optional().describe("预计改动行数（去掉测试）"),
  files: z
    .object({ total: z.number().int().nonnegative(), trivial: z.number().int().nonnegative().optional() })
    .optional()
    .describe("预计改几个文件（去掉测试）：total 全部，trivial 其中只改 import 路径或注释的（第三轮 S3：GIX 据此判小档 / 标准档，trivial 不计）"),
  hold: z.string().optional().describe("「先放着」会怎样（一句人话；线索立项时写）"),
  drop: z.string().optional().describe("「不做」会怎样（一句人话；线索立项时写）"),
});
export type StartCost = z.infer<typeof StartCost>;

/** 上层指回底层的编号（gix#10017）：条文写 s3（第 3 条，也认「条文 3」），检查项写 C2 */
const Refs = z.array(z.string().min(1)).max(20);

/** 逐项列表的一行（gix#10017）：批量任务的逐项细节，每项一行「现在 → 改后」 */
export const EachRow = z.object({
  what: z.string().optional().describe("哪一处 / 哪件事（短名，可省）"),
  now: z.string().min(1).describe("现在：人看到什么"),
  after: z.string().min(1).describe("改后：人会看到什么"),
  refs: Refs.optional().describe("这一行指回哪条条文（s3）或检查项（C2）；界面上点了跳过去"),
});
export type EachRow = z.infer<typeof EachRow>;

/** 三句人话（gix#10014 A）：开始门首屏先给这三句，再给要你拍板的；gix#10017 起可带逐项列表和指回编号 */
export const Plain = z.object({
  problem: z.string().min(1).describe("出了什么问题（人能感受到的现象）"),
  impact: z.string().min(1).describe("对你有什么影响"),
  change: z.string().min(1).describe("打算怎么改（一句，不写做法细节；批量任务的逐项改法放 each）"),
  each: z
    .array(EachRow)
    .max(30)
    .optional()
    .describe("逐项列表（可选）：每项一行「现在 → 改后」"),
  refs: z
    .object({ problem: Refs.optional(), impact: Refs.optional(), change: Refs.optional() })
    .optional()
    .describe("三句各指回哪几条条文（s3）或检查项（C2）（可选）"),
});
export type Plain = z.infer<typeof Plain>;

/** 结构约定（融合 W2 G7 / W3 G1）：落点、约定的连线、草图原文；定义在 structure.ts。必须写进 schema——zod 默认剥掉不认识的字段 */
export { IntentStructure };

/**
 * 瘦身 S1：intent 在 MCP 公布的定义里只留结构和几条短说明（plan_submit、intake_draft 共用）。
 * 每个字段怎么写只在技能里讲一遍：立项看 gix-claim/intake-model.md，领取后看 gix-claim/start.md。
 * GIX 自己写的字段（结构条文上的 human、structure.revisions）不公布，服务端照旧接受（zod 不变）。
 */
export const INTENT_MCP_SLIM: SchemaSlim = {
  terse: [""],
  omit: ["structure.modules[].human", "structure.links[].human", "structure.revisions"],
  describe: {
    "": "任务模型：statements 条文（每条标来源）、readiness、line、worth、cost、plain 三句人话、可选 structure 结构约定；各字段写法见 gix-claim 的 intake-model.md（立项）/ start.md（领取后）",
    statements: "条文：现在 now → 做完 goal → 不做 out → 怎么算做到 done →（复杂时）how；每条 text 一句人话 + source",
    "statements[].source.ref": "出处：code 写 path:line；design 写 <设计>#<部分>",
    "statements[].source.why": "kind=agent 必填：为什么这样定、以后怎么改回",
    readiness: "ready 直接开工 / needs_alignment 出开始门卡",
    cost: "代价：size 多大、hard 难撤回（不动给 []）、hard_arch 照抄架构台判定、lines、hold / drop（线索立项时）",
    plain: "三句人话 problem / impact / change（开始门首屏），可选 each 逐项、refs 指回条文",
    structure: "结构约定（有架构描述的项目、改结构的任务才写）：modules 落点、links 连线、sketch 架构台草图原文；见 start.md「结构约定」",
  },
};

export const Intent = z.object({
  statements: z.array(IntentStatement).min(1).describe("任务模型：现在 → 做完 → 不做 → 怎么算做到 →（复杂时）大致怎么做"),
  readiness: z
    .enum(["ready", "needs_alignment"])
    .describe("ready 直接开工 / needs_alignment GIX 出开始门卡；四个条件见 gix-claim 的 start.md"),
  reason: z.string().min(1).describe("为什么这样判断（一句话）"),
  line: z.string().optional().describe("一句话：这是什么事（人话，开始门和放行门首层都用它）；不给取「做完」那条"),
  worth: z.string().optional().describe("值不值得做：轻重缓急与理由（issue 已决定要做时写影响面即可）"),
  cost: StartCost.optional().describe("代价：大概多大、会不会动难撤回的东西；线索还写先放着 / 不做的后果"),
  plain: Plain.optional().describe(
    "三句人话：problem 出了什么问题 / impact 对你有什么影响 / change 打算怎么改（开始门首屏最先显示）",
  ),
  no_explain: z
    .string()
    .optional()
    .describe("不画任务图解时写一句为什么；交了图解就不写"),
  structure: IntentStructure.optional().describe(
    "结构约定（有架构描述的项目、改结构的任务才写；不改结构的不写）：modules = 落点（动到哪些模块，add/change/remove 成结构条文）、links = 约定要加 / 撤的模块连线（每条成结构条文）、sketch = 架构台草图原文。结构条文在开始门上可逐条改写；执行机跑架构检查时把 sketch 交给 arch sketch-check 核对，放行门据此标结构偏离（只提示）",
  ),
});
export type Intent = z.infer<typeof Intent>;

/* ───────── 上层指回底层的编号核对（gix#10017，只提示，不拒收） ───────── */

/** 编号归一：s3 / 条文 3 / 条文3 → s3；C2 / c2 → C2；认不出为 null */
export function normRef(r: string): string | null {
  const t = r.trim();
  let m = /^(?:s|条文\s*)(\d+)$/i.exec(t);
  if (m) return `s${Number(m[1])}`;
  m = /^C(\d+)$/i.exec(t);
  return m ? `C${Number(m[1])}` : null;
}

export type UpperLint = { ok: boolean; problems: Array<{ at: string; ref: string; detail: string }> };

/** 上层（三句人话、逐项列表）里写到的全部编号，带位置 */
export function upperRefs(plain: Plain | null | undefined): Array<{ at: string; ref: string }> {
  if (!plain) return [];
  const out: Array<{ at: string; ref: string }> = [];
  const L = { problem: "出了什么问题", impact: "对你有什么影响", change: "打算怎么改" } as const;
  for (const k of ["problem", "impact", "change"] as const) for (const ref of plain.refs?.[k] ?? []) out.push({ at: `三句人话「${L[k]}」`, ref });
  (plain.each ?? []).forEach((r, n) => { for (const ref of r.refs ?? []) out.push({ at: `逐项第 ${n + 1} 行`, ref }) });
  return out;
}

/**
 * 核上层指回的编号在不在（L-49：GIX 只核「指的东西真不真」，不核写得好不好）：
 * 条文 sN 要在 1..条文数之内；检查项 Cn 要是任务现有的检查项。checks 为 null（立项时还没有检查项）时，
 * Cn 认「有一条条文以 Cn：开头」（「怎么算做到」的写法），否则提示建任务后才有。
 */
/** 「怎么算做到」条文开头写的检查项编号（「C2：…」）；立项时还没有检查项，C 编号只认这些（界面同一规则） */
export function doneCodes(ss: ReadonlyArray<Pick<IntentStatement, "part" | "text">>): string[] {
  return ss.flatMap((s) => {
    const m = s.part === "done" ? /^\s*C(\d+)\s*[：:]/.exec(s.text) : null;
    return m ? [`C${Number(m[1])}`] : [];
  });
}

/**
 * 上层 s 编号的含义（gix#10017，审核 RV-f98c4e8c）：存在开始档案 / 卡上的，一律是「带着这份三句人话的那版档案里条文的提交顺序」（= 卡上条文 id）；
 * 开工约定视图里换成约定上显示的条文 id。条文换了编号（确认时删了条、授权改了条、撤销后重开）就按条文位置逐条映射，不按文字认（同文不同出处也分得开）。
 * f 给出 s 编号的新编号；返回 null = 指向的条文已不在，去掉（免得指到别的条文上）。C 编号不动；编号没变的保留原写法（如「条文 3」）。
 */
export function mapPlainRefs(plain: Plain | null | undefined, f: (sid: string) => string | null): Plain | null {
  if (!plain) return plain ?? null;
  const map = (rs?: string[]) =>
    rs?.flatMap((r) => {
      const n = normRef(r);
      if (n?.startsWith("C")) return [r];
      // s 编号先归一；约定视图里的内部条文 id（回开始门授权加的 b:K-n:1、方向验收 dir:q）原样交给 f
      const k = n ?? r.trim();
      const m = f(k);
      return m ? [m === k ? r : m] : [];
    });
  const refs = plain.refs ? { ...(plain.refs.problem ? { problem: map(plain.refs.problem) } : {}), ...(plain.refs.impact ? { impact: map(plain.refs.impact) } : {}), ...(plain.refs.change ? { change: map(plain.refs.change) } : {}) } : undefined;
  return { ...plain, ...(refs ? { refs } : {}), ...(plain.each ? { each: plain.each.map((r) => (r.refs ? { ...r, refs: map(r.refs) } : r)) } : {}) };
}

/** 按条文 id 换成新位置：ids[k] 是新档案第 k+1 条原来的 id；不在 ids 里的去掉 */
export const reindexPlainRefs = (plain: Plain | null | undefined, ids: readonly string[]): Plain | null => {
  const pos = new Map(ids.map((id, k) => [id, `s${k + 1}`]));
  return mapPlainRefs(plain, (sid) => pos.get(sid) ?? null);
};

export function lintUpper(i: Pick<Intent, "statements" | "plain">, checks: readonly string[] | null): UpperLint {
  const n = i.statements.length;
  const cs = new Set(checks ?? []);
  const named = new Set(doneCodes(i.statements));
  const problems: UpperLint["problems"] = [];
  for (const { at, ref } of upperRefs(i.plain)) {
    const r = normRef(ref);
    if (!r) problems.push({ at, ref, detail: `${at}写的「${ref}」认不出：条文写 s3（第 3 条），检查项写 C2` });
    else if (r.startsWith("s") && Number(r.slice(1)) > n) problems.push({ at, ref, detail: `${at}指回条文 ${r.slice(1)}，但任务模型只有 ${n} 条（条文按提交顺序 s1..s${n} 编号）` });
    else if (r.startsWith("s") && Number(r.slice(1)) < 1) problems.push({ at, ref, detail: `${at}指回的条文编号从 s1 起` });
    else if (r.startsWith("C") && checks && !cs.has(r)) problems.push({ at, ref, detail: `${at}指回检查项 ${r}，但任务没有这条检查项（现有：${checks.length ? checks.join("、") : "没有"}）` });
    else if (r.startsWith("C") && !checks && !named.has(r)) problems.push({ at, ref, detail: `${at}指回检查项 ${r}：立项时还没有检查项，也没有条文以「${r}：」开头；先指回条文（s3）` });
  }
  return { ok: !problems.length, problems };
}

export const upperText = (l: UpperLint): string | null =>
  l.ok ? null : `上层指回的编号有 ${l.problems.length} 处对不上（只提示，照样收下；界面上这些编号不可点）：${l.problems.map((p) => p.detail).join("；")}`;

/** 基线里一条检查项（接口约定 2：code / name / category / criteria / when / source；另带 required_level，放宽证据级别也算判据改动） */
export const BaselineCheck = z.object({
  code: z.string(),
  name: z.string(),
  category: z.string(),
  criteria: z.unknown(),
  when: z.string(),
  source: z.string(),
  required_level: z.string().nullable().optional(),
  /** 第二轮裁决：GIX 自动拍进基线、人没在确认的那张卡上看到过（立项卡「怎么验收」/ 开始门的方向验收）的检查项 */
  unseen: z.boolean().optional(),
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

/**
 * 约定里的草图（融合 W2 G7）：最新一版开始档案（= 基线）里的 intent.structure.sketch；没有为 null。
 * version 是那版开始档案的版本号——深链的 sketch 引用写 `<任务号>/plan/<版本>`（契约 X5）。
 */
export async function agreedSketchOf(q: Queryable, taskId: string): Promise<{ version: number; sketch: string } | null> {
  const r = await q.query<{ version: number; sketch: string | null }>(
    `select version, intent->'structure'->>'sketch' as sketch from plan_doc where task_id = $1 and phase = 'start' order by version desc limit 1`,
    [taskId],
  );
  const row = r.rows[0];
  return row?.sketch ? { version: row.version, sketch: row.sketch } : null;
}

export const PlanDocRow = PlanDoc.extend({
  phase: z.enum(["start", "plan"]).default("plan"),
  /** 第三轮 S2（1090）：方案档案存的落点图例（旧版本、开始档案为 null） */
  arch_legend: z.record(z.string(), z.unknown()).nullable().default(null),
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

/** 第二轮 R2：GIX 代拍检查项基线时那版开始档案的记录人 */
export const BASELINE_ACTOR = "system:baseline";

/**
 * 第二轮 R2（Q3）：约定还没有检查项基线时，第一次 checks_upsert 由 GIX 把当前检查项拍进基线——不再要智能体「原样重交」开始档案。
 * 「还没有基线」= 最新一版开始档案（放行门对照的就是它）的基线里没有一条非规则补的检查项（立项来的约定、没带检查项草案的那种）。
 * plan_doc 只追加（库里有触发器），所以 GIX 照抄最新一版开始档案追加一版（任务模型、审法、图解原样，记录人 system:baseline），基线随之快照；
 * 条文一字不差，约定的确认状态不动（contractOf 按「照抄重交不算新版」判）。返回新版本和拍进去的编号；不用拍为 null。
 */
export async function autoBaseline(w: WriteScope, deps: ServiceDeps, task: Pick<TaskRow, "id" | "project_id" | "code">): Promise<{ version: number; from: number; checks: string[]; unseen: string[] } | null> {
  const last = await latestStartDoc(w.tx, task.id);
  if (!last?.intent) return null;
  if ((last.checks_baseline ?? []).some((c) => c.source !== "rule")) return null;
  const now = await snapshotChecks(w.tx, task.id);
  if (!now.some((c) => c.source !== "rule")) return null;
  // 第二轮裁决：新拍进来的非规则检查项里，人没在确认的那张卡上看到过的，标「开工前你没看到」
  const prev = new Set((last.checks_baseline ?? []).map((c) => c.code));
  const seen = await seenChecks(w.tx, task.id);
  const unseen = now.filter((c) => c.source !== "rule" && !prev.has(c.code) && !seen.has(c.code)).map((c) => c.code);
  const doc = await insertStartDoc(w, deps, task, {
    intent: last.intent, body: last.body, impact_paths: last.impact_paths, summary: last.summary, asks: last.ask_codes,
    explain_path: last.explain_path, explain_sha256: last.explain_sha256, created_by: BASELINE_ACTOR, unseen,
  });
  w.emit({
    action: "checks.baseline_auto",
    projectId: task.project_id,
    subjectType: "plan_doc",
    subjectId: doc.id,
    payload: { task_id: task.id, task: task.code, version: doc.version, from_version: last.version, from: (last.checks_baseline ?? []).map((c) => c.code), to: now.map((c) => c.code), unseen },
  });
  return { version: doc.version, from: last.version, checks: now.map((c) => c.code), unseen };
}

/**
 * 人在定下约定的那张卡上看到过的检查项编号：最近一次确认 / 授权记录里条文挂的检查项（方向验收、授权加的验收），
 * 加上那张卡是立项卡时「怎么验收」列的那几条。没确认过（开工时没人看过）为空。
 */
async function seenChecks(q: Queryable, taskId: string): Promise<Set<string>> {
  const r = await q.query<{ items: Array<{ check?: string | null }> | null; accept: { checks?: Array<{ code: string }> } | null; type: string | null }>(
    `select s.items, c.payload->'accept' as accept, c.type from start_confirm s left join card c on c.id = s.card_id
      where s.task_id = $1 and s.kind in ('confirm', 'amend') order by s.seq desc limit 1`,
    [taskId],
  );
  const row = r.rows[0];
  if (!row) return new Set();
  return new Set([...(row.items ?? []).flatMap((x) => (x.check ? [x.check] : [])), ...(row.type === "intake" ? (row.accept?.checks ?? []).map((c) => c.code) : [])]);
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
  o: { intent: StoredIntent; body?: string | null; impact_paths?: string[]; summary?: string | null; asks?: string[]; explain_path?: string | null; explain_sha256?: string | null; version?: number; created_by: string; /** 人在确认的卡上看到过的检查项编号（不再标「开工前你没看到」） */ seen?: string[]; /** 这次新标「开工前你没看到」的编号 */ unseen?: string[] },
): Promise<PlanDocRow> {
  const n = o.version ?? (await nextDocVersion(w.tx, task.id));
  // 第二轮裁决：上一版基线里标了「开工前你没看到」的检查项，重拍时照旧标（人确认的卡上列过的除外）
  const prevUnseen = new Set(((await latestStartDoc(w.tx, task.id))?.checks_baseline ?? []).filter((c) => c.unseen).map((c) => c.code));
  const seen = new Set(o.seen ?? []);
  const mark = new Set([...[...prevUnseen].filter((c) => !seen.has(c)), ...(o.unseen ?? [])]);
  const baseline = (await snapshotChecks(w.tx, task.id)).map((c) => (mark.has(c.code) ? { ...c, unseen: true } : c));
  // gix#10016：调用方没给审法（智能体交的开始档案、立项直接建的）→ GIX 预填：项目默认优先，没设用按风险算的建议
  if (o.intent.review === undefined) o = { ...o, intent: { ...o.intent, review: await prefillReview(w.tx, task, { impact_paths: o.impact_paths, hard: [...(o.intent.cost?.hard ?? []), ...(o.intent.cost?.hard_arch ?? [])], lines: o.intent.cost?.lines }, deps) } };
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
  const fitted = { ...s, plan: fitPlan(s.plan, reviewerOptions(deps), rd) };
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
  /** 第二轮裁决：GIX 自动拍进基线、开工前你没看到的检查项（还在的）；没有时不出这个键 */
  unseen?: string[];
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
  const unseen = baseline.checks.filter((c) => c.unseen && cur.has(c.code)).map((c) => c.code);
  return {
    baseline_version: baseline.version,
    ...(unseen.length ? { unseen } : {}),
    added: current.filter((c) => !base.has(c.code)).map((c) => c.code),
    removed: baseline.checks.filter((b) => !cur.has(b.code)).map((b) => ({ code: b.code, name: b.name })),
    changed,
  };
}
