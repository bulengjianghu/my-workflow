import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import type { CardQuestion } from "../../domain/entities.ts";
import type { DecideVia } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import { hardOf } from "../task/release.ts";
import { CardRow, lockTask, projectById, type TaskRow } from "../task/repo.ts";
import { explainUrl, taskSlug } from "./explain.ts";
import { upsertChecks } from "./checks.ts";
import { normalizeStatement } from "./intent-lint.ts";
import { INTENT_PARTS, insertStartDoc, mapPlainRefs, PlanDocRow, reindexPlainRefs, startDocs, type IntentStatement, type Plain, type StartCost, type StoredIntent } from "./start.ts";
import { checkPlan, configuredText, normalizePlan, reviewerOptions, samePlan, unrunnable, type ConfiguredReview, type ReviewPlan } from "../review/plan.ts";
import { executorFamily, resolvedDefault } from "../review/executor.ts";
import { stableJson } from "../evidence/hash.ts";
import { isStructId, landingOf, structureAfter, structureItems } from "./structure.ts";
import { tierOf, tierForcedBy } from "./tier.ts";
import type { Legend } from "./legend.ts";

/**
 * 开工约定（P1，第 17 版 S5–S8）：开始门的确认、按修订确认、撤销确认都是**追加**——
 * 确认 = 同一事务里追加一版开始档案（最终条文）+ 一行 start_confirm(kind=confirm)；撤销 = 追加一行 start_confirm(kind=revoke) 并出一张新的开始门卡。
 * 当前有效的约定只有一份，由 startContractOf 从这两张表推出；任务视图的 start_contract、放行门「当初要做的」都只读它。
 *
 * 来历三种（S7，和原型 gates.js 的 ORG、P3 一致）：you 你确认过的 / agent 开工时智能体的理解（没人看过）/ ai 智能体自己定的（可推翻，不进人确认的条文）。
 * 注意 origin 和条文出处 source.kind 是两回事：source.kind = agent（智能体定的）对应 origin = ai。
 */

export const ORIGINS = ["you", "agent", "ai"] as const;
export type Origin = (typeof ORIGINS)[number];
export const ORIGIN_LABEL: Record<Origin, string> = { you: "你确认过的", agent: "开工时智能体的理解，你没确认过", ai: "智能体自己定的" };

/** 人对一条条文的修订：删掉 / 改成（可顺带改类别，如把「不做」里的一条转为「怎么算做到」） */
export const Revision = z.object({
  id: z.string().min(1).describe("条文 id（卡上 payload.items[].id，如 s3）"),
  mode: z.enum(["del", "rep"]).describe("del 删掉 / rep 改成 text"),
  text: z.string().optional().describe("mode=rep：改成什么（人的原话）"),
  part: z.enum(INTENT_PARTS).optional().describe("mode=rep 时可改类别：now / goal / out / done / how"),
});
export type Revision = z.infer<typeof Revision>;

type Part = (typeof INTENT_PARTS)[number];
type Source = IntentStatement["source"];
/** 卡上的一条条文（智能体写的原样，带 id） */
export type CardItem = { id: string; part: Part; text: string; source: Source; /** gix#10017：要点（上层；可选） */ gist?: string };
/** 约定里的一条（P3 只读：id / part / text / origin / source；其余字段是附加） */
export type ContractItem = { id: string; part: Part; text: string; origin: Origin; source?: Source; was?: string | null; check?: string | null; /** P2：这条来自哪次回开始门授权（卡号） */ auth?: string | null; /** gix#10014：确认之后智能体改过（这条你没确认过） */ changed?: boolean; /** gix#10017：要点（上层；人改写过的条文不带） */ gist?: string };

export type StartContract = {
  status: "confirmed" | "unreviewed" | "revoked" | "pending";
  confirmed_by?: string;
  confirmed_at?: string;
  goal_line: string;
  items: ContractItem[];
  /* ── 以下为附加字段 ── */
  status_label: string;
  /** 约定对应的开始档案版本 */
  doc_version: number | null;
  /** 待确认 / 已确认的那张开始门卡（立项卡确认的是立项卡号） */
  card: string | null;
  /** 选定的方向（每题一条） */
  direction: Array<{ q: string; text: string; option: string; label: string; verify: string | null; check: string | null; /** gix#10014：选了这个方向后「打算怎么改」显示的话（选项的一句话，没写就用做法和会怎样） */ change?: string | null }>;
  /** 人这次按修订确认改了几条 */
  revised: number;
  revoked_by?: string;
  revoked_at?: string;
  /** 每次确认 / 撤销（时间线、回看用） */
  history: Array<{ seq: number; kind: "confirm" | "revoke" | "amend"; card: string | null; by: string; at: string; doc_version: number | null; revised: number; reason: string | null }>;
  /** P2：确认（或开工）之后回开始门授权过的改动（每次一条，按时间） */
  amended: Array<{ card: string | null; by: string; at: string; reason: string | null; doc_version: number | null }>;
  /** gix#10014：首屏三句人话（没写过为 null，界面退回一句话） */
  plain?: Plain | null;
  /** gix#10014：任务图解所在的开始档案版本（视图据此拼地址；没画过为 null） */
  explain_version?: number | null;
  /** gix#10014：没画图时智能体写的理由（画了图为 null） */
  no_explain?: string | null;
  /** gix#10014（C4）：确认 / 授权之后智能体又交了内容不同的一版：改了哪几条（条文 id）、哪几条不见了；没改为 null */
  changed_after_confirm?: { changed: string[]; rewritten: string[]; removed: Array<{ part: Part; text: string }>; was: Record<string, string> } | null;
  /** gix#10016：约定里的审法（确认 / 授权那版定的；没确认过的是 GIX 预填）；旧任务没有为 null（按今天的规则审） */
  review?: ConfiguredReview | null;
  /** 审法一句人话 */
  review_text?: string | null;
  /** 审法是人配的，或人在开始门 / 立项卡上确认过这份（和之后条文有没有被智能体改无关）：智能体不能自己改审法、不能自己免审 */
  review_locked?: boolean;
  /** 融合 W3 G1：架构落点（动到的模块、约定的连线、草图在不在 / 跟没跟上人的改写）；不改结构的任务为 null */
  landing?: ReturnType<typeof landingOf>;
};

/** 开始档案 → 卡上全部条文：任务模型条文 s1.. + 结构条文 a1..（融合 W3 G1） */
export function cardItemsOf(i: Pick<StoredIntent, "statements" | "structure">): CardItem[] {
  return [...itemsOfStatements(i.statements), ...(structureItems(i.structure) as CardItem[])];
}

/** 任务模型 → 卡上条文（id 按顺序 s1..） */
export function itemsOfStatements(ss: IntentStatement[]): CardItem[] {
  return ss.map(normalizeStatement).map((s, k) => ({ id: `s${k + 1}`, part: s.part, text: s.text, source: s.source, ...(s.gist?.trim() ? { gist: s.gist.trim() } : {}) }));
}

/** 没带任务模型的旧立项草稿：范围「做什么 / 不做什么」当条文（来源记为推断） */
export function itemsOfScope(scope: { do: string[]; not: string[] }): CardItem[] {
  return [
    ...scope.do.map((t) => ({ part: "goal" as const, text: t })),
    ...scope.not.map((t) => ({ part: "out" as const, text: t })),
  ].map((x, k) => ({ id: `s${k + 1}`, ...x, source: { kind: "inferred" as const } }));
}

/** 按预计改动路径判会不会动难撤回的东西（复用放行门的 HARD_RULES） */
export function hardAuto(paths: string[]): string[] {
  return [...new Set(paths.flatMap((p) => hardOf(p)))];
}

/** 一张卡的代价块：智能体写的 + GIX 按路径补的 */
export function costBlock(cost: StartCost | undefined | null, paths: string[]) {
  const auto = hardAuto(paths);
  if (!cost && !auto.length) return null;
  // 融合 W3 G2：结构上难撤回的由智能体按架构台的判定声明（hard_arch），卡上单列、标「架构台判」；GIX 只按路径补 hard_auto
  const arch = (cost?.hard_arch ?? []).filter((h) => !(cost?.hard ?? []).includes(h));
  return { size: cost?.size ?? null, hard: cost?.hard ?? [], hard_auto: auto, hard_arch: arch, hold: cost?.hold ?? null, drop: cost?.drop ?? null };
}

/**
 * 新旧两版卡的差异（S5 退回重写）。第三轮 S1-d：一对一配对，不再按位置 / 分栏错配——
 * 条文 id（s1.. / a1..）是按顺序编的，中间删一条后面的号全挪，所以先按原文配（原文一样 = 没变，号挪了也不算改），
 * 剩下的在同一栏（现在 / 做完 / 不做 / 怎么算做到 / 大致怎么做）里按先后一对一配成「改了」，配不上的才是删去 / 新加。
 * changed 里的 id 是新卡上的号（人在新卡上看到的号），was_id 是旧卡上的号。
 */
export function diffItems(old: CardItem[], cur: CardItem[]) {
  const usedOld = new Set<number>();
  const usedCur = new Set<number>();
  cur.forEach((x, k) => {
    const j = old.findIndex((o, oj) => !usedOld.has(oj) && o.part === x.part && o.text === x.text);
    if (j >= 0) {
      usedOld.add(j);
      usedCur.add(k);
    }
  });
  const same = usedCur.size;
  const changed: Array<{ id: string; was_id: string; part: string; from: string; to: string }> = [];
  cur.forEach((x, k) => {
    if (usedCur.has(k)) return;
    const j = old.findIndex((o, oj) => !usedOld.has(oj) && o.part === x.part && sgArch(o.id) === sgArch(x.id));
    if (j < 0) return;
    usedOld.add(j);
    usedCur.add(k);
    changed.push({ id: x.id, was_id: old[j]!.id, part: x.part, from: old[j]!.text, to: x.text });
  });
  return {
    removed: old.filter((_, j) => !usedOld.has(j)).map((x) => ({ id: x.id, part: x.part, text: x.text })),
    added: cur.filter((_, k) => !usedCur.has(k)).map((x) => ({ id: x.id, part: x.part, text: x.text })),
    changed,
    same,
  };
}
/** 结构条文（a1..）只和结构条文配 */
const sgArch = (id: string) => /^a\d+$/.test(id);

/** 第三轮 S1-d：人看过或拍过旧卡吗（退回过 / 拍过板 / 界面上打开过）。没看过的旧卡，新卡上不显示差异对比 */
export function cardSeen(c: CardRow): boolean {
  return c.status === "revise" || !!c.decided_by || typeof c.payload.seen_at === "string";
}

/** 重写回来的新卡：相对旧卡改了什么 + 人当时的意见 */
export function rewriteOf(prev: CardRow, items: CardItem[], extra: Record<string, unknown> = {}) {
  const a = (prev.answers ?? {}) as Record<string, unknown>;
  return {
    of: prev.code,
    of_status: prev.status,
    by: prev.decided_by,
    at: prev.decided_at,
    seen: cardSeen(prev),
    reason: (a._reason as string | undefined) ?? null,
    revisions: (a._revisions as Revision[] | undefined) ?? [],
    ...diffItems((prev.payload.items as CardItem[] | undefined) ?? [], items),
    ...extra,
  };
}

/** 作废被替换的卡（status=void + replaced_by），不再进「等你」 */
export async function voidReplaced(w: WriteScope, card: CardRow, by: string): Promise<void> {
  await w.tx.query("update card set status = 'void', payload = payload || $2::jsonb where id = $1", [card.id, JSON.stringify({ replaced_by: by })]);
  w.emit({ action: "card.void", projectId: card.project_id, subjectType: "card", subjectId: card.id, payload: { card: card.code, task_id: card.task_id, why: `被 ${by} 替换`, replaced_by: by } });
}

/**
 * 出开始门卡（plan_submit phase=start 且 needs_alignment 时，或撤销确认后）：
 * 同任务还没拍板的开始门卡作废、被退回重写的那张也收尾（新卡带相对它改了什么）。
 */
export async function openStartCard(
  w: WriteScope,
  deps: ServiceDeps,
  task: TaskRow,
  doc: PlanDocRow,
  o: { direction?: CardQuestion | null; questions?: CardQuestion[]; revokedFrom?: { card: string | null; seq: number } | null; prefill?: Record<string, unknown> | null; explainUrl?: string | null; explainVersion?: number | null; legend?: Legend | null },
): Promise<CardRow> {
  const intent = doc.intent!;
  // 融合 W3 G1：结构条文（a1..）跟在任务模型条文后面，同样逐条标对错、改写
  const items = cardItemsOf(intent);
  const prevR = await w.tx.query("select * from card where task_id = $1 and type = 'start' and status in ('pending', 'revise') order by no desc", [task.id]);
  const prevs = prevR.rows.map((x) => CardRow.parse(x));
  const prev = prevs[0] ?? null;
  const cost = costBlock(intent.cost, [...(task.impact_paths ?? []), ...doc.impact_paths]);
  // 第三轮 S3：开始门卡同样按任务模型判档；预计改动路径取任务的影响范围和这版开始档案的（有通配符就说不清 → 标准档）
  const tier = tierOf({ structure: intent.structure, hard: [...(cost?.hard ?? []), ...(cost?.hard_auto ?? [])], hard_arch: cost?.hard_arch ?? [], paths: [...new Set([...(task.impact_paths ?? []), ...doc.impact_paths])], files: intent.cost?.files ?? null, forcedBy: tierForcedBy(prev) });
  const card = await createCard(w, {
    projectId: task.project_id,
    taskId: task.id,
    type: "start",
    subjectType: "start",
    subjectId: doc.id,
    title: `开始门 · ${task.title}`,
    reason: prev || o.revokedFrom ? "other" : "first",
    reasonText: prev ? `重写 ${prev.code}` : o.revokedFrom ? `撤销 ${o.revokedFrom.card ?? "确认"} 后重新确认` : null,
    createdAt: deps.now().toISOString(),
    questions: o.questions ?? (o.direction ? [o.direction] : []),
    // gix#10014：开始档案带的任务图解直接挂在卡上（卡上在一句话下面嵌着显示，不再只是外链）
    explainUrl: o.explainUrl ?? null,
    payload: {
      doc_version: doc.version,
      line: intent.line?.trim() || intent.statements.find((s) => s.part === "goal")?.text || task.title,
      plain: intent.plain ?? null,
      no_explain: intent.no_explain?.trim() || null,
      // 卡上那张图所在的开始档案版本：确认时按它把图带进约定（撤销重开的卡条文来自旧版本，图可能来自更新的版本；审核 RV-0ebb4dd0）
      explain_version: o.explainVersion ?? null,
      worth: intent.worth ?? (task.priority_reason ? `${task.priority ?? ""} · ${task.priority_reason}` : null),
      cost,
      tier,
      readiness: intent.readiness,
      reason: intent.reason,
      items,
      // 融合 W3 G1：架构落点（动到哪些模块、约定的连线、有没有草图）；不改结构的任务为 null，开始门不出这一块
      landing: landingOf(intent.structure),
      // 第三轮 S2：落点图例（开始档案时查的；撤销重开的卡沿用这个任务上一张卡存的）
      legend: o.legend !== undefined ? o.legend : intent.structure?.modules?.length ? await lastLegend(w.tx, task.id) : null,
      rewrite: prev ? rewriteOf(prev, items) : null,
      revoked_from: o.revokedFrom ?? null,
      prefill: o.prefill ?? null,
      // gix#10016：「怎么审」预填（项目默认 / GIX 建议，撤销重开的卡是撤销前定的）+ 本机可选项 + 执行者种类（同一种不让选）
      review: await reviewBlock(w.tx, deps, task.id, intent.review ?? null),
    },
  });
  for (const p of prevs) await voidReplaced(w, p, card.code);
  return card;
}

/** 第三轮 S2：这个任务上最近一张存了图例的卡（撤销重开、没查架构台时沿用） */
export async function lastLegend(q: Queryable, taskId: string): Promise<Legend | null> {
  const r = await q.query<{ legend: Legend }>("select payload->'legend' as legend from card where task_id = $1 and type in ('intake', 'start') and payload->'legend' is not null and payload->'legend' <> 'null'::jsonb order by no desc limit 1", [taskId]);
  return r.rows[0]?.legend ?? null;
}

/** 卡上「怎么审」一块：预填 + 一句话 + 本机可选项 + 执行者种类（认得出时界面上不让选同一种） */
export async function reviewBlock(q: Queryable, deps: ServiceDeps, taskId: string | null, prefill: ConfiguredReview | null) {
  if (!prefill) return null;
  const ex = taskId ? await executorFamily(q, taskId, null) : { family: null, maybe: [] };
  return { prefill, text: configuredText(prefill), options: reviewerOptions(deps), executor: ex.family, executor_maybe: ex.maybe };
}

/**
 * 人在开始门 / 立项卡上确认的审法：没动就是预填（谁配的照旧）；动了就是「你配的」。
 * 校验审核者、模型、强度在本机可选项里、不和执行者同一种。
 */
export async function confirmedReview(q: Queryable, deps: ServiceDeps, taskId: string | null, card: CardRow, input: ReviewPlan | null | undefined): Promise<ConfiguredReview | null> {
  const blk = card.payload.review as { prefill?: ConfiguredReview } | null | undefined;
  const prefill = blk?.prefill ?? null;
  // 审核 RV-5851628c 第 1 条：确认时按执行者解析出的默认审核者核一遍，跑不了的组合当场说，不等合入前才发现
  const rd = await resolvedDefault(q, card.project_id, taskId);
  const runnable = (p: ReviewPlan) => {
    const why = unrunnable(p, reviewerOptions(deps), rd);
    if (why) throw new GixError("bad_input", `${card.code}「怎么审」这样配跑不了：${why}`, "在「怎么审」里给这一轮写明审核者（Codex / Claude），或去掉强度，再确认");
  };
  if (!input) {
    if (prefill) runnable(prefill);
    return prefill;
  }
  const ex = taskId ? await executorFamily(q, taskId, null) : { family: null, maybe: [] };
  const plan = checkPlan(input, reviewerOptions(deps), { executor: ex.family, maybe: ex.maybe, where: `${card.code}「怎么审」` });
  runnable(plan);
  if (prefill && samePlan(prefill, plan)) return prefill;
  return { ...normalizePlan(plan), by: "human", suggestion: prefill?.suggestion ?? null, project_default: prefill?.project_default ?? null };
}

/** 校验并套用修订：返回最终条文（删掉的不在里面）；人看过的非智能体条文来历 = you，智能体定的 = ai */
export function applyRevisions(items: CardItem[], revisions: Revision[], cardCode: string): { final: ContractItem[]; revised: number } {
  const byId = new Map(items.map((x) => [x.id, x]));
  const seen = new Set<string>();
  for (const r of revisions) {
    if (!byId.has(r.id)) throw new GixError("bad_input", `${cardCode} 没有条文 ${r.id}`, `条文 id：${items.map((x) => x.id).join("、")}`);
    if (seen.has(r.id)) throw new GixError("bad_input", `条文 ${r.id} 修订了两次`, "每条只给一个修订");
    seen.add(r.id);
    if (r.mode === "rep" && !r.text?.trim()) throw new GixError("need_answer", `条文 ${r.id}「${byId.get(r.id)!.text}」标了不对，但没写改成什么`, "mode=rep 要带 text（人写的改法）；不要这条就用 mode=del；说不清就整张退回重写（decision=revise）");
  }
  const rev = new Map(revisions.map((r) => [r.id, r]));
  const final: ContractItem[] = [];
  for (const it of items) {
    const r = rev.get(it.id);
    if (r?.mode === "del") continue;
    if (r?.mode === "rep") {
      final.push({ id: it.id, part: r.part ?? it.part, text: r.text!.trim(), origin: "you", source: { kind: "human", ref: `${cardCode} 改写` }, was: it.text });
      continue;
    }
    final.push({ id: it.id, part: it.part, text: it.text, origin: it.source.kind === "agent" ? "ai" : "you", source: it.source, ...(it.gist ? { gist: it.gist } : {}) });
  }
  return { final, revised: revisions.length };
}

/** 开工约定里条文写回开始档案时的来源：人确认过的推断改成 human（出处记卡号），有出处的保留原出处，智能体定的不变 */
function docSource(it: ContractItem, cardCode: string): Source {
  if (it.origin !== "you" || !it.source) return it.source ?? { kind: "human", ref: cardCode };
  if (it.source.kind === "inferred") return { kind: "human", ref: `${cardCode} 确认（原为推断）` };
  return it.source;
}

/** 选了方向后「打算怎么改」写什么：选项的一句话；没写就用选项自己的做法和会怎样（不和原来那句拼，免得两个方向写进一句；审核 RV-52406b97 第 3 条） */
export const optChange = (o: { label: string; line?: string | null; effect?: string | null }): string => o.line?.trim() || `${o.label}${o.effect?.trim() ? `：${o.effect.trim()}` : ""}`;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * 确认（开始门卡 / 立项卡共用）：方向的验收进约定和检查项 → 追加一版开始档案（最终条文，基线随之快照）→ 追加确认记录。
 * 调用方已锁卡；task 已建好。
 */
export async function confirmContract(
  w: WriteScope,
  deps: ServiceDeps,
  task0: TaskRow,
  o: {
    card: CardRow;
    final: ContractItem[];
    revisions: Revision[];
    answers: Record<string, string>;
    line: string;
    base: Pick<StoredIntent, "worth" | "cost" | "lint" | "plain" | "no_explain" | "structure"> | null;
    /** gix#10014：卡上的任务图解跟着进确认后的那版开始档案（开工约定页直接显示） */
    explain?: { path: string; sha256: string | null } | null;
    /** gix#10016：人在卡上确认的审法（confirmedReview 算好的）；null = 卡上没有这块（旧卡）→ 按预填规则补 */
    review?: ConfiguredReview | null;
    via: DecideVia;
    quote: string | null;
  },
): Promise<{ doc_version: number; seq: number; checks: string[] }> {
  const task = await lockTask(w.tx, task0.id);
  const by = actorText(w.actor);
  const items = [...o.final];
  const direction: StartContract["direction"] = [];
  const dirChecks: Array<{ itemId: string; name: string; category: string; text: string }> = [];
  for (const q of o.card.questions) {
    const opt = q.options.find((x) => x.id === o.answers[q.id]);
    if (!opt) continue;
    const verify = opt.verify?.trim() || null;
    direction.push({ q: q.id, text: q.text, option: opt.id, label: opt.label, verify, check: null, change: optChange(opt) });
    if (verify) {
      const id = `dir:${q.id}`;
      items.push({ id, part: "done", text: verify, origin: "you", source: { kind: "human", ref: `${o.card.code} 方向：${opt.label}` } });
      dirChecks.push({ itemId: id, name: cut(verify, 120), category: opt.verify_category ?? "manual", text: verify });
    }
  }
  // 撤销后重新确认：同一道题选的还是同一个方向 → 沿用上次建的检查项；换了方向 → 上次那条作废（还开着的才作废）
  const prev = (await w.tx.query<{ direction: StartContract["direction"] | null }>("select direction from start_confirm where task_id = $1 and kind = 'confirm' order by seq desc limit 1", [task.id])).rows[0]?.direction ?? [];
  const active = new Set((await w.tx.query<{ code: string }>(`select code from "check" where task_id = $1 and status = 'active'`, [task.id])).rows.map((r) => r.code));
  const reuse = new Map<string, string>();
  const remove: string[] = [];
  for (const p of prev) {
    if (!p.check || !active.has(p.check)) continue;
    const now = direction.find((d) => d.q === p.q);
    if (now && now.option === p.option && now.verify === p.verify) reuse.set(p.q, p.check);
    else remove.push(p.check);
  }
  const fresh = dirChecks.filter((c) => !reuse.has(c.itemId.slice(4)));
  const checks: string[] = [];
  const r = fresh.length || remove.length
    ? await upsertChecks(w, task, fresh.map((c) => ({ name: c.name, category: c.category as never, when: "pre_merge", criteria: { text: c.text }, needs_red_first: false })), remove)
    : { added: [] as string[] };
  const codeOf = new Map(fresh.map((c, k) => [c.itemId, r.added[k] ?? null]));
  for (const c of dirChecks) {
    const code = reuse.get(c.itemId.slice(4)) ?? codeOf.get(c.itemId) ?? null;
    if (code) checks.push(code);
    items.find((x) => x.id === c.itemId)!.check = code;
    const d = direction.find((x) => `dir:${x.q}` === c.itemId);
    if (d) d.check = code;
  }
  const revisedN = o.revisions.length;
  // 一句话随方向定下来：选项写了 line 就用它，否则在原一句话后注明所选方向
  let line = o.line;
  for (const q of o.card.questions) {
    const opt = q.options.find((x) => x.id === o.answers[q.id]);
    if (opt) line = opt.line?.trim() || `${line}（方向：${opt.label}）`;
  }
  // 融合 W3 G3：结构条文（a1..）不写进 statements，回写到结构里对应那一项（人改写的记 human / revisions；草图原文不动）
  const stmts = items.filter((it) => !isStructId(it.id));
  const cardStruct = ((o.card.payload.items as CardItem[] | undefined) ?? []).filter((x) => isStructId(x.id)).map((x) => x.id);
  const structure = structureAfter(o.base?.structure, items.filter((it) => isStructId(it.id)), { card: o.card.code, ids: cardStruct });
  const doc = await insertStartDoc(w, deps, task, {
    intent: {
      statements: stmts.map((it) => ({ part: it.part, text: it.text, source: docSource(it, o.card.code), ...(it.gist ? { gist: it.gist } : {}) })),
      readiness: "ready",
      reason: `${o.card.code} 人确认${revisedN ? `（按修订，改了 ${revisedN} 条）` : ""}`,
      line,
      ...(o.base?.worth ? { worth: o.base.worth } : {}),
      ...(o.base?.cost ? { cost: o.base.cost } : {}),
      // 融合 W2 G7 / W3 G3：结构约定（落点、连线、草图原文）随约定存档在这同一事务追加的这版档案里，人改写过的结构条文已回写
      ...(structure ? { structure } : {}),
      // 三句人话原样存（不随方向改写）；选了方向后「打算怎么改」显示所选方向的那句话（direction[].change），界面合成（14-D10）
      // gix#10017：三句人话里指回的 s 编号换成这版档案的条文位置（删掉的条去掉）
      ...(o.base?.plain ? { plain: reindexPlainRefs(o.base.plain, stmts.map((it) => it.id))! } : {}),
      ...(o.base?.no_explain?.trim() && !o.explain ? { no_explain: o.base.no_explain.trim() } : {}),
      // 出处核对结果按条文序号记：没删条文时序号不变（方向验收追加在末尾），带过去，定位不了的仍标「待补到行」
      lint: o.revisions.some((r) => r.mode === "del" && !isStructId(r.id)) ? null : (o.base?.lint ?? null),
      // gix#10016：审法随约定定下来
      // 旧卡（卡上没有这块）给的是 null：存 null = 按今天的规则审，不悄悄套用项目默认
      ...(o.review !== undefined ? { review: o.review } : {}),
    },
    asks: [o.card.code],
    explain_path: o.explain?.path ?? null,
    explain_sha256: o.explain?.sha256 ?? null,
    created_by: by,
  });
  const seq = await nextSeq(w.tx, task.id);
  const at = deps.now().toISOString();
  await w.tx.query(
    `insert into start_confirm(task_id, seq, kind, card_id, doc_version, goal_line, items, direction, revisions, by, via, quote, at)
     values ($1,$2,'confirm',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [task.id, seq, o.card.id, doc.version, line, JSON.stringify(items), JSON.stringify(direction), JSON.stringify(o.revisions), by, o.via, o.quote, at],
  );
  w.emit({
    action: "start.confirm",
    projectId: task.project_id,
    subjectType: "task",
    subjectId: task.id,
    payload: { task_id: task.id, task: task.code, card: o.card.code, seq, doc_version: doc.version, items: items.length, revised: revisedN, direction: direction.map((d) => `${d.q}=${d.option}`), checks, via: o.via, by, at },
  });
  return { doc_version: doc.version, seq, checks };
}

async function nextSeq(q: Queryable, taskId: string): Promise<number> {
  return ((await q.query<{ n: number }>("select coalesce(max(seq), 0)::int as n from start_confirm where task_id = $1", [taskId])).rows[0]!.n) + 1;
}

/** 开始门卡「确认 / 按修订确认」（card_decide 落实） */
export async function confirmStartCard(w: WriteScope, deps: ServiceDeps, card: CardRow, i: { answers: Record<string, string>; revisions: Revision[]; via: DecideVia; quote: string | null; review?: ReviewPlan | null }) {
  if (!card.task_id) throw new GixError("bad_input", `${card.code} 没挂任务`, "开始门卡总挂在任务上");
  const task = await lockTask(w.tx, card.task_id);
  const items = (card.payload.items as CardItem[] | undefined) ?? [];
  const { final } = applyRevisions(items, i.revisions, card.code);
  if (!final.some((x) => x.origin === "you") && !card.questions.length)
    throw new GixError("bad_input", `${card.code} 的条文都删掉了`, "全都不对就整张退回重写（decision=revise）");
  const docs = await startDocs(w.tx, task.id);
  const doc = docs.find((d) => d.version === card.payload.doc_version) ?? null;
  // 三句人话、理由、图按卡上显示的那份确认（卡上没记的旧卡退回条文所在的那版档案）
  const p = card.payload as { plain?: StoredIntent["plain"] | null; no_explain?: string | null; explain_version?: number | null };
  const shown = "explain_version" in p ? (p.explain_version ? docs.find((d) => d.version === p.explain_version) ?? null : null) : doc;
  return confirmContract(w, deps, task, {
    card, final, revisions: i.revisions, answers: i.answers, line: String(card.payload.line ?? task.title),
    base: doc?.intent
      ? { worth: doc.intent.worth, cost: doc.intent.cost, lint: doc.intent.lint, plain: "plain" in p ? p.plain ?? undefined : doc.intent.plain, no_explain: "no_explain" in p ? p.no_explain ?? undefined : doc.intent.no_explain, structure: doc.intent.structure }
      : null,
    explain: shown?.explain_path ? { path: shown.explain_path, sha256: shown.explain_sha256 } : null,
    review: await confirmedReview(w.tx, deps, task.id, card, i.review),
    via: i.via, quote: i.quote,
  });
}

/** 撤销确认（S6：要改约定先撤销）：追加 revoke 记录，按撤销前的约定出一张新的开始门卡（预填原来的方向） */
export async function revokeContract(w: WriteScope, deps: ServiceDeps, task0: TaskRow, i: { reason: string | null; via: DecideVia; quote: string | null }) {
  const task = await lockTask(w.tx, task0.id);
  const c = await startContractOf(w.tx, task.id);
  if (!c || c.status !== "confirmed")
    throw new GixError("not_confirmed", `${task.code} 的开工约定现在是「${c?.status_label ?? "还没有"}」，没有可撤销的确认`, "只有已确认的约定能撤销；待确认的直接在开始门卡上改");
  const last = (await w.tx.query("select * from start_confirm where task_id = $1 and kind = 'confirm' order by seq desc limit 1", [task.id])).rows[0] as ConfirmRow;
  const lastCard = last.card_id ? CardRow.parse((await w.tx.query("select * from card where id = $1", [last.card_id])).rows[0]) : null;
  // P2：确认之后回开始门授权过的改动也在撤销前生效的条文里（条文与开始档案取最近一次确认或授权）
  const bound = (await w.tx.query("select * from start_confirm where task_id = $1 and kind in ('confirm', 'amend') order by seq desc limit 1", [task.id])).rows[0] as ConfirmRow;
  const seq = await nextSeq(w.tx, task.id);
  const by = actorText(w.actor);
  const at = deps.now().toISOString();
  await w.tx.query(
    `insert into start_confirm(task_id, seq, kind, card_id, doc_version, goal_line, items, reason, by, via, quote, at) values ($1,$2,'revoke',$3,$4,$5,'[]',$6,$7,$8,$9,$10)`,
    [task.id, seq, last.card_id, last.doc_version, last.goal_line, i.reason, by, i.via, i.quote, at],
  );
  // 新卡的条文 = 撤销前生效的条文（方向的验收不进条文，靠方向题重选；智能体定的照旧列出）
  const doc = (await startDocs(w.tx, task.id)).find((d) => d.version === bound.doc_version)!;
  const dirIds = new Set((bound.items as ContractItem[]).filter((x) => x.id.startsWith("dir:")).map((x) => x.text));
  // 档案条文和定下时的条文一一按位置对应（确认 / 授权时按条文顺序写的档案）；对不上的旧数据退回按文字去掉方向验收
  // 融合 W3：结构条文（a1..）不在档案 statements 里（在 structure 里，新卡由它重新派生），对位置时先去掉
  const boundS = bound.items.filter((x) => !isStructId(x.id));
  const aligned = doc.intent!.statements.length === boundS.length;
  const statements = aligned ? doc.intent!.statements.filter((_, k) => !boundS[k]!.id.startsWith("dir:")) : doc.intent!.statements.filter((s) => !dirIds.has(s.text));
  const keptIds = aligned ? boundS.filter((x) => !x.id.startsWith("dir:")).map((x) => x.id) : [];
  // 一句话回到选方向之前那句（确认时按所选方向改写过）
  const line0 = (lastCard?.payload.line as string | undefined) ?? doc.intent!.line;
  // gix#10014：三句人话、图和不画图的理由按撤销前约定实际显示的那份（可能来自确认后照抄重交的新版；审核 RV-c66bd78b 第 1 条）
  const { plain: _p0, no_explain: _n0, ...rest0 } = doc.intent!;
  // gix#10017：新卡按删减后的条文重新编号 s1..，三句人话 / 逐项里指回的 s 编号（约定视图里是约定条文 id）按位置跟着条文走（审核 RV-a5d99be3 第 2 条、RV-f98c4e8c 第 1 条）
  const plain = aligned ? reindexPlainRefs(c.plain, keptIds) : mapPlainRefs(c.plain, () => null);
  const reopened = PlanDocRow.parse({
    ...doc,
    intent: { ...rest0, statements, readiness: "needs_alignment", ...(line0 ? { line: line0 } : {}), ...(plain ? { plain } : {}), ...(c.no_explain ? { no_explain: c.no_explain } : {}) },
  });
  const prefill: Record<string, unknown> = {};
  for (const d of (last.direction as StartContract["direction"]) ?? []) prefill[d.q] = d.option;
  const card = await openStartCard(w, deps, task, reopened, {
    // 原卡的方向题全部带上（立项卡最多两道；审核 RV-c66bd78b 第 2 条），预填撤销前选的
    questions: lastCard?.questions ?? [], revokedFrom: { card: lastCard?.code ?? null, seq: last.seq }, prefill,
    explainUrl: c.explain_version ? explainUrl(deps.config, (await projectById(w.tx, task.project_id)).key, taskSlug(task), c.explain_version) : null,
    explainVersion: c.explain_version ?? null,
  });
  w.emit({ action: "start.revoke", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, seq, of_seq: last.seq, card: lastCard?.code ?? null, new_card: card.code, reason: i.reason, via: i.via, at } });
  return { seq, card: card.code };
}

type ConfirmRow = {
  seq: number; kind: "confirm" | "revoke" | "amend"; card_id: string | null; card_code?: string | null; doc_version: number | null; goal_line: string | null;
  items: ContractItem[]; direction: StartContract["direction"] | null; revisions: Revision[]; reason: string | null; by: string; at: string | Date;
};

const iso = (x: string | Date) => (x instanceof Date ? x.toISOString() : new Date(x).toISOString());

/** 没确认过的开始档案 → 条文（来历：智能体定的 = ai；其余 = 开工时智能体的理解 agent；和上一次确认文本相同的仍算 you） */
function itemsOfDoc(d: PlanDocRow, confirmed: ContractItem[]): ContractItem[] {
  const youKey = new Set(confirmed.filter((x) => x.origin === "you").map((x) => `${x.part}\u0000${x.text}`));
  return cardItemsOf(d.intent!).map((x) => ({
    ...x,
    origin: x.source.kind === "agent" ? "ai" : youKey.has(`${x.part}\u0000${x.text}`) ? "you" : "agent",
  }));
}

const STATUS_LABEL: Record<StartContract["status"], string> = {
  confirmed: "你确认过的",
  unreviewed: "开工时智能体的理解，你没确认过",
  revoked: "你撤销了确认，等重新确认",
  pending: "等你在开始门确认",
};

/**
 * 当前有效的开工约定（唯一一份；任务视图、放行门、界面都读它）。没有开始档案也没有确认记录时为 null。
 * - 最近一条记录是确认、且之后没有更新的开始档案 → confirmed（条文 = 确认时的最终条文）；
 * - 最近一条是撤销 → revoked（条文仍是撤销前那份，供对照；新开始门卡等人）；
 * - 否则按最新开始档案：有待确认的开始门卡 → pending，没有 → unreviewed（ready 直接开工、没人看过）。
 */
export async function startContractOf(q: Queryable, taskId: string): Promise<StartContract | null> {
  const c = await contractOf(q, taskId);
  if (!c) return c;
  // 融合 W3 G1：约定对应那版档案的架构落点（不改结构的任务为 null，开工约定页不出这一块）
  if (c.doc_version === null) return { ...c, landing: null };
  const r = await q.query<{ version: number; s: StoredIntent["structure"] | null }>(
    "select version, intent->'structure' as s from plan_doc where task_id = $1 and phase = 'start' and version >= $2 order by version",
    [taskId, c.doc_version],
  );
  const st = r.rows.find((x) => x.version === c.doc_version)?.s ?? null;
  // 人改写过结构条文后，智能体照抄条文、只换草图重交了一版（约定不变）：落点按约定，草图按最新那版，不再算「没跟上」
  const later = [...r.rows].reverse().find((x) => x.version > c.doc_version! && x.s?.sketch && x.s.sketch !== st?.sketch)?.s ?? null;
  // 第二轮 R2（L-88）：第二轮前立项卡确认的那版档案没存结构约定，之后智能体重交时补上了：落点取补上的那版
  const lateSt = st ? null : ([...r.rows].reverse().find((x) => x.version > c.doc_version! && x.s)?.s ?? null);
  return { ...c, landing: landingOf(st && later ? { ...st, sketch: later.sketch, revisions: undefined } : st ?? lateSt) };
}

async function contractOf(q: Queryable, taskId: string): Promise<StartContract | null> {
  const recs = (
    await q.query(
      `select s.seq, s.kind, s.card_id, c.code as card_code, s.doc_version, s.goal_line, s.items, s.direction, s.revisions, s.reason, s.by, s.at
         from start_confirm s left join card c on c.id = s.card_id where s.task_id = $1 order by s.seq`,
      [taskId],
    )
  ).rows as ConfirmRow[];
  const docs = await startDocs(q, taskId);
  const lastDoc = docs[docs.length - 1] ?? null;
  const lastRec = recs[recs.length - 1] ?? null;
  const lastConfirm = [...recs].reverse().find((r) => r.kind === "confirm") ?? null;
  // P2：最近一次「定下条文」的记录 = 确认或回开始门授权（amend）；授权不改确认状态，只换条文
  const lastBind = [...recs].reverse().find((r) => r.kind === "confirm" || r.kind === "amend") ?? null;
  const lastRevoke = [...recs].reverse().find((r) => r.kind === "revoke") ?? null;
  const pending = (
    await q.query<{ code: string; doc_version: number | null }>(
      "select code, (payload->>'doc_version')::int as doc_version from card where task_id = $1 and type = 'start' and status = 'pending' order by no desc limit 1",
      [taskId],
    )
  ).rows[0] ?? null;
  if (!lastDoc && !lastRec) return null;
  // gix#10016：审法以最近一次确认 / 授权那版为准（之后智能体再交的开始档案改不了它）；没确认过取最新一版的预填
  const rv = (lastBind ? docs.find((d) => d.version === lastBind.doc_version)?.intent?.review : lastDoc?.intent?.review) ?? null;
  // 锁住 = 人配的（开始门 / 立项卡上改过，或回开始门授权改的），或人在开始门 / 立项卡上确认过这份审法（不看之后条文有没有被智能体改，审核 RV-1731e6dc 第 4 条）；
  // 只因为别的事回开始门授权过（审法原样带过去）不算人看过审法
  const confirmedRv = lastConfirm ? docs.find((d) => d.version === lastConfirm.doc_version)?.intent?.review ?? null : null;
  const locked = !!rv && (rv.by === "human" || (!!confirmedRv && stableJson(confirmedRv) === stableJson(rv)));
  const review = { review: rv, review_text: rv ? configuredText(rv) : null, review_locked: locked };
  const history = recs.map((r) => ({ seq: r.seq, kind: r.kind, card: r.card_code ?? null, by: r.by, at: iso(r.at), doc_version: r.doc_version, revised: r.kind === "amend" ? 0 : (r.revisions ?? []).length, reason: r.reason }));
  // 最近一次确认（没有就从头）之后的授权
  const amended = recs.filter((r) => r.kind === "amend" && r.seq > (lastConfirm?.seq ?? 0) && r.seq > (lastRevoke?.seq ?? 0)).map((r) => ({ card: r.card_code ?? null, by: r.by, at: iso(r.at), reason: r.reason, doc_version: r.doc_version }));
  const fromRec = (r: ConfirmRow) => ({
    goal_line: r.goal_line ?? "",
    items: r.items,
    doc_version: r.doc_version,
    direction: r.direction ?? [],
    revised: (r.revisions ?? []).length,
  });
  // 确认之后又交了新版开始档案（中途回开始门，P2）：按新档案推，人确认过的同文条文仍算 you。
  // gix#10014（C4）：新档案条文和确认时一字不差（智能体只是照抄重交，或只改了图解 / 三句人话）不算「新版」，约定仍是「你确认过的」
  // 第二轮 R2（L-88）：只比人在卡上看到过的条文——老立项卡没显示结构条文（a1..），之后档案里的结构条文不算「确认后新加」
  const structSeen = lastBind ? await structShown(q, lastBind, lastConfirm) : true;
  const later = lastDoc && lastBind && lastDoc.version > (lastBind.doc_version ?? 0) ? lastDoc : null;
  const newerDoc = later && (pending || !sameItems(later, lastBind!.items, structSeen)) ? later : null;
  const pres0 = presentation(docs, newerDoc?.version ?? lastDoc?.version ?? null);
  const docOf = (v: number | null) => (v === null ? null : docs.find((d) => d.version === v) ?? null);
  // 视图里的 plain 换成显示条文的 id；plainDoc 不往外给
  const presFor = (items: ContractItem[], itemsDoc: PlanDocRow | null) => {
    const { plainDoc: _pd, ...rest } = pres0;
    return { ...rest, plain: plainForItems(pres0, items, itemsDoc) };
  };
  if (lastRec?.kind === "confirm" && !newerDoc)
    return { status: "confirmed", confirmed_by: lastRec.by, confirmed_at: iso(lastRec.at), status_label: STATUS_LABEL.confirmed, card: lastRec.card_code ?? null, ...fromRec(lastRec), revised: (lastRec.revisions ?? []).length, history, amended, ...presFor(lastRec.items, docOf(lastRec.doc_version)), changed_after_confirm: null, ...review };
  // 回开始门授权过（amend）：条文按授权后那份；确认状态沿用授权前的（确认过 → confirmed；开工时没人看过 → unreviewed，授权过的那几条来历 you）
  if (lastRec?.kind === "amend" && !newerDoc) {
    const wasConfirmed = !!lastConfirm && (!lastRevoke || lastRevoke.seq < lastConfirm.seq);
    const st = wasConfirmed ? "confirmed" : "unreviewed";
    return {
      status: st, status_label: STATUS_LABEL[st], ...(wasConfirmed ? { confirmed_by: lastConfirm!.by, confirmed_at: iso(lastConfirm!.at) } : {}),
      card: lastConfirm?.card_code ?? null, ...fromRec(lastRec), revised: lastConfirm ? (lastConfirm.revisions ?? []).length : 0, history, amended, ...presFor(lastRec.items, docOf(lastRec.doc_version)), changed_after_confirm: null, ...review,
    };
  }
  // 撤销后智能体又交了新开始档案（退回重写回来）：按新档案推；否则仍是「撤销了、等重新确认」
  if (lastRec?.kind === "revoke" && lastConfirm && !(newerDoc && Date.parse(iso(newerDoc.created_at)) > Date.parse(iso(lastRec.at))))
    return {
      status: "revoked", status_label: STATUS_LABEL.revoked, card: pending?.code ?? null, ...fromRec(lastBind ?? lastConfirm),
      revoked_by: lastRec.by, revoked_at: iso(lastRec.at), history, amended: [], ...presFor((lastBind ?? lastConfirm).items, docOf((lastBind ?? lastConfirm).doc_version)), changed_after_confirm: null, ...review,
    };
  const d = lastDoc!;
  const status = pending ? "pending" : "unreviewed";
  const items = itemsOfDoc(d, lastBind?.items ?? []);
  // gix#10014（C4）：确认（或授权）过、之后智能体又交了内容不同的一版：状态如实写「你没确认过」，但只点名改了的那几条，其余仍是「你确认过的」
  const changed = lastBind && !pending ? changedAfter(structSeen ? items : items.filter((x) => !isStructId(x.id)), lastBind.items) : null;
  return {
    status,
    // 改的是你确认过的（改写或去掉）才说「你确认过的条文里……」；只动了没人看过的、或新加的，状态照实写并注明又改了几条（审核 RV-52406b97 第 1 条）
    status_label: !changed ? STATUS_LABEL[status]
      : changed.rewritten.length + changed.removed.length
        ? `你确认过的条文里，确认后智能体改了 ${changed.rewritten.length + changed.removed.length} 条（这几条你没确认过）`
        : `${STATUS_LABEL[status]}（确认 / 授权之后智能体又改或新加了 ${changed.changed.length} 条）`,
    goal_line: d.intent!.line?.trim() || d.intent!.statements.find((s) => s.part === "goal")?.text || d.summary || "",
    items: changed ? items.map((x) => (changed.changed.includes(x.id) ? { ...x, changed: true, ...(changed.was[x.id] ? { was: changed.was[x.id] } : {}) } : x)) : items,
    doc_version: d.version,
    card: pending?.code ?? null,
    direction: [],
    revised: 0,
    history,
    amended: [],
    ...presFor(items, d),
    changed_after_confirm: changed,
    ...review,
  };
}

const itemKey = (x: { part: string; text: string }) => `${x.part}\u0000${x.text}`;

/**
 * 第二轮 R2（L-88）：人定下约定时在卡上看没看到过结构条文（a1..）。定下的条文里有结构条文，或那次确认的卡上列过结构条文（人删光了也算看过）→ 看过；
 * 老立项卡（第二轮前）只列任务模型条文，人没看过结构条文 → 之后档案里的结构条文不算「确认后新加」。
 */
async function structShown(q: Queryable, bound: ConfirmRow, confirm: ConfirmRow | null): Promise<boolean> {
  if (bound.items.some((x) => isStructId(x.id))) return true;
  const cardId = confirm?.card_id ?? bound.card_id;
  if (!cardId) return true;
  const r = await q.query<{ type: string; items: CardItem[] | null }>("select type, payload->'items' as items from card where id = $1", [cardId]);
  const row = r.rows[0];
  if (!row) return true;
  // 开始门卡一向列结构条文；只有立项卡在第二轮前不列
  if (row.type !== "intake") return true;
  return (row.items ?? []).some((x) => isStructId(x.id));
}

/** 新档案的条文（去掉智能体定的）和确认 / 授权时的条文（去掉智能体定的）一字不差；structSeen=false 时不比结构条文 */
function sameItems(d: PlanDocRow, bound: ContractItem[], structSeen = true): boolean {
  const a = cardItemsOf({ statements: d.intent?.statements ?? [], structure: d.intent?.structure }).filter((x) => x.source.kind !== "agent" && (structSeen || !isStructId(x.id))).map(itemKey).sort();
  const b = bound.filter((x) => x.origin !== "ai").map(itemKey).sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/**
 * 确认之后改了的条文：新加或改写的（id；同一类里有确认过却不见了的，就当是它改写来的，原文记进 was）、
 * 确认过却不见了、也没被改写的（原文）。「确认过」= 人确认或授权过（origin=you）。
 */
function changedAfter(items: ContractItem[], bound: ContractItem[]): { changed: string[]; rewritten: string[]; removed: Array<{ part: Part; text: string }>; was: Record<string, string> } | null {
  // 只认人确认或授权过的（origin=you）：开工时没人看过的（agent）被改掉、删掉不算「你确认过的被改了」（审核 RV-4cf76af5 第 1 条）
  const seen = new Set(bound.filter((x) => x.origin !== "ai").map(itemKey));
  const now = new Set(items.filter((x) => x.origin !== "ai").map(itemKey));
  const fresh = items.filter((x) => x.origin !== "ai" && !seen.has(itemKey(x)));
  const gone = bound.filter((x) => x.origin === "you" && !now.has(itemKey(x)));
  const before: Record<string, string> = {};
  for (const x of fresh) {
    const k = gone.findIndex((g) => g.part === x.part);
    if (k >= 0) before[x.id] = gone.splice(k, 1)[0]!.text;
  }
  const changed = fresh.map((x) => x.id);
  const removed = gone.map((x) => ({ part: x.part, text: x.text }));
  return changed.length || removed.length ? { changed, rewritten: Object.keys(before), removed, was: before } : null;
}

/**
 * gix#10014：开工约定页的首屏材料——三句人话、任务图解（取到这一版为止最近一版带图的开始档案）、不画图的理由。
 * 三句人话 / 理由取最近一版写了的；旧任务都没有时为 null（界面退回一句话 / 不显示理由）。
 */
function presentation(docs: PlanDocRow[], upTo: number | null): { plain: Plain | null; explain_version: number | null; no_explain: string | null; plainDoc: PlanDocRow | null } {
  const ds = docs.filter((d) => upTo === null || d.version <= upTo).reverse();
  const plainDoc = ds.find((d) => d.intent?.plain) ?? null;
  const plain = plainDoc?.intent?.plain ?? null;
  // 图和理由以最近一版「做了决定」的档案为准：带了图就显示图；写了不画图的理由就显示理由、不再带出更早的图（审核 RV-52406b97 第 2 条）；
  // 两样都没写的版本（照抄重交、旧数据）不改变前面的决定
  const last = ds.find((d) => d.explain_path || d.intent?.no_explain?.trim()) ?? null;
  return { plain, explain_version: last?.explain_path ? last.version : null, no_explain: last && !last.explain_path ? last.intent!.no_explain!.trim() : null, plainDoc };
}

/**
 * gix#10017：开工约定视图里，三句人话的 s 编号（= 带三句的那版档案里的条文位置）换成约定上显示的条文 id（审核 RV-f98c4e8c 第 2 条）。
 * items 按位置对应 itemsDoc 的条文；三句来自同一版就直接按位置换，来自别的版本就按「类别 + 文字」的第几次出现对上（同文多条按先后一一对应）；对不上的去掉。
 */
function plainForItems(pres: ReturnType<typeof presentation>, items: ContractItem[], itemsDoc: PlanDocRow | null): Plain | null {
  const pd = pres.plainDoc;
  if (!pres.plain || !pd?.intent) return pres.plain;
  const ps = pd.intent.statements;
  const is = itemsDoc?.intent?.statements ?? null;
  const posOf = (sid: string) => Number(sid.slice(1)) - 1;
  if (is && is.length === items.length && itemsDoc!.version === pd.version) return mapPlainRefs(pres.plain, (sid) => (/^s\d+$/.test(sid) ? items[posOf(sid)]?.id ?? null : null));
  // 不同版本：按（类别 + 文字 + 出处）对上；同样的条文不止一条、分不清是哪条就不跳（审核 RV-c7c269c1 第 1 条）
  const key = (x: { part: string; text: string; source?: unknown }) => `${x.part}\u0000${x.text}\u0000${stableJson(x.source ?? null)}`;
  const shown = items.map((x, k) => ({ id: x.id, key: key({ ...x, source: is && is.length === items.length ? is[k]!.source : x.source }) }));
  return mapPlainRefs(pres.plain, (sid) => {
    if (!/^s\d+$/.test(sid)) return null;
    const k = posOf(sid);
    if (!ps[k]) return null;
    const want = key(ps[k]!);
    if (ps.filter((x) => key(x) === want).length > 1) return null;
    const hits = shown.filter((x) => x.key === want);
    return hits.length === 1 ? hits[0]!.id : null;
  });
}

/** 最近一次确认对应的开始档案版本（放行门对照的基线从它开始；没确认过为 null） */
export async function confirmedDocVersion(q: Queryable, taskId: string): Promise<number | null> {
  // P2：回开始门授权（amend）也是人定下的一版，对照基线从它开始（授权过的改动不再算偏离）
  const r = await q.query<{ v: number }>("select doc_version as v from start_confirm where task_id = $1 and kind in ('confirm', 'amend') order by seq desc limit 1", [taskId]);
  return r.rows[0]?.v ?? null;
}
