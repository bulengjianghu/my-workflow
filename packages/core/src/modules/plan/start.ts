import { AreaDecl, DeviationDecl } from "./brief.ts";
import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { PlanDoc } from "../../domain/entities.ts";
import { stableJson } from "../evidence/hash.ts";
import type { WriteScope } from "../../write/run-write.ts";
import type { TaskRow } from "../task/repo.ts";

/**
 * 开始档案（开始门 S1 / S2 / S4，计划「接口约定」第 1–3 条）：plan_submit phase=start 写的那一版 plan_doc。
 * 内容 = 任务模型 intent（每条陈述标来源 + 智能体的齐备判断）+ GIX 在那一刻对检查项做的基线快照 checks_baseline。
 * 与方案档案共用 plan_doc 与版本序号，只追加；最新一版开始档案就是基线。全部只提示，不进合入门判定。
 */

export const INTENT_PARTS = ["now", "goal", "out", "done", "how"] as const;
export const SOURCE_KINDS = ["issue", "lead", "code", "rule", "human", "inferred"] as const;
export const PART_LABEL: Record<(typeof INTENT_PARTS)[number], string> = { now: "现在", goal: "做完", out: "不做", done: "怎么算做到", how: "大致怎么做" };

export const IntentStatement = z.object({
  part: z.enum(INTENT_PARTS).describe("now 现在是什么情况 / goal 做完变成什么样 / out 不做什么 / done 怎么算做到 / how 大致怎么做"),
  text: z.string().min(1).describe("用人的语言写的一句陈述"),
  source: z.object({
    kind: z.enum(SOURCE_KINDS).describe("来源：issue 原文 / lead 线索 / code 代码事实 / rule 规则 / human 人说的 / inferred 推断"),
    ref: z.string().optional().describe("出处：issue 原文引用、file:line、规则编号、发问卡号等"),
  }),
});
export type IntentStatement = z.infer<typeof IntentStatement>;

export const Intent = z.object({
  statements: z.array(IntentStatement).min(1).describe("任务模型：现在 → 做完 → 不做 → 怎么算做到 →（复杂时）大致怎么做"),
  readiness: z.enum(["ready", "needs_alignment"]).describe("ready = 没有推断、也没有没回答的取舍，直接开工；needs_alignment = 有，要找人对齐（ask_human blocking）"),
  reason: z.string().min(1).describe("为什么这样判断（一句话）"),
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
export const PlanDocRow = PlanDoc.extend({
  phase: z.enum(["start", "plan"]).default("plan"),
  intent: Intent.nullable().default(null),
  checks_baseline: z.array(BaselineCheck).nullable().default(null),
  /** 1011 放行门：结果一句话、偏离说明、动了哪里（旧版本为 null / 空） */
  outcome: z.string().nullable().default(null),
  deviations: z.array(DeviationDecl).default([]),
  areas: z.array(AreaDecl).default([]),
});
export type PlanDocRow = z.infer<typeof PlanDocRow>;

/** readiness=ready 却有推断来源：不拒，给提示（接口约定 1） */
export function intentHint(i: Intent): string | null {
  const n = i.statements.filter((s) => s.source.kind === "inferred").length;
  if (i.readiness === "ready" && n) return `判断为 ready，但有 ${n} 条陈述来源是 inferred（推断）：推断是唯一可能偏离意图的地方，要么补出处，要么改成 needs_alignment 用 ask_human 找人对齐`;
  return null;
}

/** 开始档案正文（plan_doc.body 非空；没给 body 时由任务模型生成，给历史 / 旧视图看） */
export function intentBody(i: Intent): string {
  const lines: string[] = [`任务模型（${i.readiness === "ready" ? "信息齐备，直接开工" : "需要找人对齐"}：${i.reason}）`];
  for (const part of INTENT_PARTS) {
    const xs = i.statements.filter((s) => s.part === part);
    if (!xs.length) continue;
    lines.push("", `**${PART_LABEL[part]}**`, ...xs.map((s) => `- ${s.text}（${s.source.kind}${s.source.ref ? `：${s.source.ref}` : ""}）`));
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
  o: { intent: Intent; body?: string | null; impact_paths?: string[]; summary?: string | null; asks?: string[]; explain_path?: string | null; explain_sha256?: string | null; version?: number; created_by: string },
): Promise<PlanDocRow> {
  const n = o.version ?? (await nextDocVersion(w.tx, task.id));
  const baseline = await snapshotChecks(w.tx, task.id);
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
      inferred: o.intent.statements.filter((s) => s.source.kind === "inferred").length, baseline: baseline.map((c) => c.code), created_by: o.created_by,
    },
  });
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  return doc;
}

export async function nextDocVersion(q: Queryable, taskId: string): Promise<number> {
  return ((await q.query<{ v: number }>("select coalesce(max(version), 0)::int as v from plan_doc where task_id = $1", [taskId])).rows[0]!.v) + 1;
}

/* ───────── 视图片段 ───────── */

export type IntentView = { version: number; readiness: Intent["readiness"]; reason: string; statements: IntentStatement[]; at: string; by: string };

export function intentView(d: PlanDocRow): IntentView | null {
  if (!d.intent) return null;
  return { version: d.version, readiness: d.intent.readiness, reason: d.intent.reason, statements: d.intent.statements, at: d.created_at, by: d.created_by };
}

/** summary 视图：{ readiness, goal, inferred } */
export function intentBrief(v: IntentView | null) {
  if (!v) return null;
  return { readiness: v.readiness, goal: v.statements.find((s) => s.part === "goal")?.text ?? null, inferred: v.statements.filter((s) => s.source.kind === "inferred").length };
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
