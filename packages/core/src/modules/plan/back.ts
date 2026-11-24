import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import type { DecideVia } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { Lead } from "../../domain/entities.ts";
import { createCard } from "../card/create.ts";
import { mergeLeadsIntoTask } from "../lead/merge.ts";
import { CardRow, lockTask, projectById, type TaskRow } from "../task/repo.ts";
import { CheckInput, upsertChecks } from "./checks.ts";
import { startContractOf, type ContractItem, type StartContract } from "./contract.ts";
import { INTENT_PARTS, insertStartDoc, reindexPlainRefs, startDocs } from "./start.ts";
import { isStructId, structureAfter } from "./structure.ts";
import { BY_LABEL, checkPlan, normalizePlan, planTextFull, ReviewPlan, reviewerOptions, unrunnable, type ConfiguredReview } from "../review/plan.ts";
import { stableJson } from "../evidence/hash.ts";
import { executorFamily, resolvedDefault } from "../review/executor.ts";

/**
 * 回开始门（第 17 版 M2–M5；落地文档 P2；决策 P2-D*）：中途要动开始门里人看得见的条文时，智能体发一笔「待授权提案」（卡类型 back）。
 * - 提案写明属于五种情况的哪一种、改前（约定里现在写的）改后（每个选项各一份）、四段出题（情境 → 每个选项的做法 / 会怎样 / 好处 / 代价 → 选错的代价和能否撤回 → 建议，不预选）。
 * - 状态：待答（pending）/ 已授权（confirmed，选了什么）/ 已作废（void：没答就按原约定合入、任务关了）。
 * - 授权 = 追加：一版开始档案（最终条文）+ 一行 start_confirm(kind=amend)，改了的条文来历 you、注明来自哪张卡；选项带的验收增改进检查项（合入判定读它）。
 *   不改写已发生的确认、运行和证据。
 * - 提案只能改本任务的约定（条文 id 只认本任务的；检查项只认本任务的）。要扩大另一个在做任务的范围，在那个任务上发它自己的提案（线索并入也走这里）。
 * - 待答期间智能体照原约定继续做；不阻塞任务。
 */

export const BACK_CASES = ["loosen", "direction", "scope", "premise", "hard"] as const;
export type BackCase = (typeof BACK_CASES)[number];
export const BACK_CASE_LABEL: Record<BackCase, string> = {
  loosen: "① 验收删了，或改松了",
  direction: "② 方向变了",
  scope: "③ 范围或内容变了",
  premise: "④ 前提被推翻：复现不了、代价远超预期",
  hard: "⑤ 要做开始时没提到的难撤回动作",
};

/** 一个选项对约定的改动：rep 改成 / del 删掉（id 是开工约定里条文的 id）/ add 加一条 */
export const BackEdit = z.object({
  id: z.string().optional().describe("开工约定里条文的 id（task_get 的 start_contract.items[].id，如 s4）；mode=add 不填"),
  mode: z.enum(["rep", "del", "add"]),
  text: z.string().optional().describe("rep / add：改成 / 加上的条文（人话）"),
  part: z.enum(INTENT_PARTS).optional().describe("rep 可改类别；add 必填：now / goal / out / done / how"),
});
export type BackEdit = z.infer<typeof BackEdit>;

export const BackOption = z.object({
  id: z.string().min(1),
  label: z.string().min(1).describe("做法：一句话说选了这个就怎么做"),
  effect: z.string().min(1).describe("会怎样：选了以后谁会看到什么、多久、任务还要等什么"),
  pros: z.string().optional().describe("好处"),
  cons: z.string().min(1).describe("代价"),
  after: z.string().min(1).describe("改后：选了这个，约定里那几条变成什么（原样摆给人看）"),
  edits: z.array(BackEdit).default([]).describe("对开工约定的改动；不改条文（例如只换取证方式）可留空"),
  checks: z
    .object({
      upsert: z.array(CheckInput).optional().describe("授权后新增 / 改的检查项（同 checks_upsert；改已有的带 code）。新增和改过判据的验收要有这一版的通过记录才能合"),
      remove: z.array(z.string()).optional().describe("授权后作废的检查项编号 C1.."),
    })
    .optional(),
  merge_lead: z.boolean().optional().describe("（线索并入发起的提案）选这个就把线索并进本任务"),
  review: ReviewPlan.optional().describe("gix#10016：选这个就把约定里的审法改成这样（审不审、每轮审核者 / 模型 / 推理强度、给审核者的提示）；不改审法不给"),
});
export type BackOption = z.infer<typeof BackOption>;

export const BackInput = z.object({
  case: z.enum(BACK_CASES).describe("五种情况的哪一种：loosen ① 验收删了或改松了 / direction ② 方向变了 / scope ③ 范围或内容变了 / premise ④ 前提被推翻 / hard ⑤ 要做开始时没提到的难撤回动作"),
  title: z.string().min(1).describe("一句话：中途要改开始时定的哪一条、为什么（页头）"),
  targets: z.array(z.string()).default([]).describe("改前：涉及开工约定里的哪几条（条文 id）；不给就按各选项 edits 里的 id"),
  situation: z.string().min(1).describe("情境：现在发生了什么、为什么必须改（不限字数，业务语言）"),
  options: z.array(BackOption).min(2).describe("至少两个选项（可以有一个是「不改，按原约定」）"),
  wrong_cost: z.string().min(1).describe("选错的代价和能否撤回"),
  suggestion: z.object({ option: z.string(), reason: z.string().min(1) }).describe("你的建议与理由（不预选，人自己选）"),
});
export type BackInput = z.infer<typeof BackInput>;

/** 线索并入在做的任务（#a0）：GIX 代写的提案 */
export interface LeadMergeAsk {
  leads: string[];
  scope_do: string[];
}

function checkOptions(i: BackInput, c: StartContract): void {
  const ids = new Set(c.items.map((x) => x.id));
  const seen = new Set<string>();
  for (const o of i.options) {
    if (seen.has(o.id)) throw new GixError("bad_input", `选项 id 重复：${o.id}`, "每个选项给不同的 id（A / B …）");
    seen.add(o.id);
    for (const e of o.edits) {
      if (e.mode !== "add" && (!e.id || !ids.has(e.id)))
        throw new GixError("bad_input", `选项 ${o.id} 改的条文 ${e.id ?? "（没写 id）"} 不在本任务的开工约定里`, `提案只能改本任务的约定；条文 id：${[...ids].join("、")}。要扩大另一个在做任务的范围，在那个任务上发它自己的提案`);
      if (e.mode !== "del" && !e.text?.trim()) throw new GixError("bad_input", `选项 ${o.id} 的改动 ${e.id ?? "add"} 没写改成什么`, "rep / add 要带 text");
      if (e.mode === "add" && !e.part) throw new GixError("bad_input", `选项 ${o.id} 加的条文没写类别`, "add 要带 part：now / goal / out / done / how");
    }
  }
  if (!seen.has(i.suggestion.option)) throw new GixError("bad_input", `建议项 ${i.suggestion.option} 不在选项里`, "suggestion.option 填某个选项的 id");
  for (const t of i.targets) if (!ids.has(t)) throw new GixError("bad_input", `改前的条文 ${t} 不在本任务的开工约定里`, `条文 id：${[...ids].join("、")}`);
}

/** 发一笔待授权提案（start_back / 线索并入）。同任务允许多笔并存（各问各的）。 */
export async function openBack(w: WriteScope, deps: ServiceDeps, task0: TaskRow, i: BackInput, o: { askedBy: string; lead?: LeadMergeAsk | null }): Promise<CardRow> {
  const task = await lockTask(w.tx, task0.id);
  if (task.status !== "open") throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "合入 / 关了的任务不回开始门；新问题另录线索");
  const c = await startContractOf(w.tx, task.id);
  if (!c) throw new GixError("no_contract", `${task.code} 还没有开工约定`, "先交开始档案（plan_submit phase=start）；还没开工的改动直接写进开始档案");
  if (c.status === "pending" || c.status === "revoked")
    throw new GixError("start_pending", `${task.code} 的开工约定现在是「${c.status_label}」`, `开始门还没确认完：直接在开始门卡 ${c.card ?? ""} 上改，不用另发提案`);
  checkOptions(i, c);
  // gix#10016：改审法的选项先按本机可选项和执行者种类校验
  if (i.options.some((o) => o.review)) {
    const ex = await executorFamily(w.tx, task.id, null);
    const rd = await resolvedDefault(w.tx, task.project_id, task.id);
    for (const o of i.options)
      if (o.review) {
        o.review = checkPlan(o.review, reviewerOptions(deps), { executor: ex.family, maybe: ex.maybe, where: `选项 ${o.id} 的审法` });
        // 审核 RV-eafd8693 第 3 条：和开始门确认同一套可执行性校验
        const why = unrunnable(o.review, reviewerOptions(deps), rd);
        if (why) throw new GixError("bad_input", `选项 ${o.id} 的审法这样配跑不了：${why}`, "给这一轮写明审核者（Codex / Claude），或去掉强度");
      }
  }
  // 检查项：只认本任务的（upsert 带 code 的、remove 的）
  const active = new Set((await w.tx.query<{ code: string }>(`select code from "check" where task_id = $1 and status = 'active'`, [task.id])).rows.map((r) => r.code));
  for (const op of i.options)
    for (const code of [...(op.checks?.remove ?? []), ...(op.checks?.upsert ?? []).map((x) => x.code).filter((x): x is string => !!x)])
      if (!active.has(code.trim().toUpperCase())) throw new GixError("bad_input", `选项 ${op.id} 的检查项 ${code} 不是本任务在用的`, `本任务在用的：${[...active].join("、") || "（无）"}`);
  const targetIds = i.targets.length ? i.targets : [...new Set(i.options.flatMap((x) => x.edits.map((e) => e.id).filter((id): id is string => !!id)))];
  const before = c.items.filter((x) => targetIds.includes(x.id)).map((x) => ({ id: x.id, part: x.part, text: x.text, origin: x.origin, check: x.check ?? null }));
  const card = await createCard(w, {
    projectId: task.project_id,
    taskId: task.id,
    type: "back",
    subjectType: "back",
    title: i.title,
    createdAt: deps.now().toISOString(),
    questions: [
      {
        id: "q",
        text: i.title,
        situation: i.situation,
        options: i.options.map((x) => ({ id: x.id, label: x.label, effect: x.effect, ...(x.pros ? { pros: x.pros } : {}), cons: x.cons })),
        suggestion: i.suggestion,
        wrong_cost: i.wrong_cost,
      },
    ],
    payload: {
      case: i.case,
      case_label: BACK_CASE_LABEL[i.case],
      before,
      after: Object.fromEntries(i.options.map((x) => [x.id, { text: x.after, edits: x.edits, checks: x.checks ?? null, merge_lead: x.merge_lead ?? false, review: x.review ?? null }])),
      review_before: i.options.some((x) => x.review) ? (c.review ? `${planTextFull(c.review)}（${BY_LABEL[c.review.by]}）` : "这个任务没配过审法（按以前的规则：常规都审）") : null,
      // 审核 RV-e4f656a4 第 2 条：记下发提案时的审法；授权时审法已被别的卡改过 → 这张卡过期，不按旧的改前改后授权
      ...(i.options.some((x) => x.review) ? { review_base: c.review ?? null } : {}),
      contract_version: c.doc_version,
      contract_status: c.status,
      asked_by: o.askedBy,
      lead: o.lead ?? null,
    },
  });
  w.emit({ action: "back.open", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, card: card.code, case: i.case, title: i.title, lead: o.lead?.leads ?? null } });
  return card;
}

/** 套用一个选项的改动：改了 / 加的条文来历 you、出处「K-n 授权」、注明 auth；删掉的不在里面 */
export function applyBackEdits(items: ContractItem[], edits: BackEdit[], code: string): ContractItem[] {
  const by = new Map(edits.filter((e) => e.id).map((e) => [e.id!, e]));
  const out: ContractItem[] = [];
  for (const it of items) {
    const e = by.get(it.id);
    if (!e) {
      out.push(it);
      continue;
    }
    if (e.mode === "del") continue;
    // 改写过的条文不再带原来的要点（要点说的是旧文字；gix#10017）
    out.push({ ...it, gist: undefined, part: e.part ?? it.part, text: e.text!.trim(), origin: "you", source: { kind: "human", ref: `${code} 授权（回开始门）` }, was: it.text, auth: code } as ContractItem);
  }
  edits.filter((e) => e.mode === "add").forEach((e, k) =>
    out.push({ id: `b:${code}:${k + 1}`, part: e.part!, text: e.text!.trim(), origin: "you", source: { kind: "human", ref: `${code} 授权（回开始门）` }, was: null, auth: code } as ContractItem),
  );
  return out;
}

/**
 * 授权（card_decide confirm 落实）：按所选选项改约定（追加一版开始档案 + start_confirm amend）→ 检查项增改作废 → 线索并入（若有）。
 * 调用方已锁卡、校验过答案。
 */
export async function authorizeBack(w: WriteScope, deps: ServiceDeps, card: CardRow, i: { option: string; via: DecideVia; quote: string | null }) {
  if (!card.task_id) throw new GixError("bad_input", `${card.code} 没挂任务`, "回开始门的提案总挂在任务上");
  const task = await lockTask(w.tx, card.task_id);
  if (task.status !== "open") throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "任务已合入或关了，这笔提案已经没用");
  const c = await startContractOf(w.tx, task.id);
  if (!c || c.status === "pending" || c.status === "revoked")
    throw new GixError("start_pending", `${task.code} 的开工约定现在是「${c?.status_label ?? "还没有"}」`, "开始门还没确认完，先在开始门卡上确认");
  const after = (card.payload.after as Record<string, { text: string; edits: BackEdit[]; checks: BackOption["checks"] | null; merge_lead: boolean; review?: ReviewPlan | null }>)[i.option]!;
  const ids = new Set(c.items.map((x) => x.id));
  const gone = after.edits.filter((e) => e.mode !== "add" && !ids.has(e.id!)).map((e) => e.id);
  if (gone.length)
    throw new GixError("stale_proposal", `${card.code} 要改的条文 ${gone.join("、")} 已不在现在的约定里`, "约定在提案之后又变过：请智能体按现在的约定重发一笔提案");
  if (after.review) {
    const why = unrunnable(after.review, reviewerOptions(deps), await resolvedDefault(w.tx, task.project_id, task.id));
    if (why) throw new GixError("stale_proposal", `${card.code} 选项 ${i.option} 的审法现在跑不了：${why}`, "请智能体改好审法后重发一笔提案");
  }
  if ("review_base" in card.payload && stableJson(card.payload.review_base ?? null) !== stableJson(c.review ?? null))
    throw new GixError("stale_proposal", `${card.code} 发出之后，约定里的审法已被别的授权改过，这张卡上的「改前 / 改后」已经不对`, "请智能体按现在的审法重发一笔提案");
  const items = applyBackEdits(c.items, after.edits, card.code);
  // 检查项：作废 / 增改（合入判定读检查项，新增和改过判据的没有这一版的通过记录就不能合）
  const ck = after.checks ?? {};
  const r = (ck.upsert?.length || ck.remove?.length) ? await upsertChecks(w, task, (ck.upsert ?? []).map((x) => CheckInput.parse(x)), ck.remove ?? []) : { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  // 新加的「怎么算做到」按顺序挂上新检查项编号，便于放行门对照
  const addDone = items.filter((x) => x.auth === card.code && x.part === "done" && !x.check);
  addDone.forEach((x, k) => {
    if (r.added[k]) x.check = r.added[k]!;
  });
  // 删掉的检查项从条文上摘掉
  for (const x of items) if (x.check && r.removed.includes(x.check)) x.check = null;
  const by = actorText(w.actor);
  const docs = await startDocs(w.tx, task.id);
  const base = docs.find((d) => d.version === c.doc_version)?.intent ?? docs[docs.length - 1]?.intent ?? null;
  const ex = c.explain_version ? docs.find((d) => d.version === c.explain_version) ?? null : null;
  // 融合 W3 G3：结构条文（a1..）回写到结构里对应那一项，不进 statements
  const stmts = items.filter((it) => !isStructId(it.id));
  const structure = structureAfter(base?.structure, items.filter((it) => isStructId(it.id)), { card: card.code, ids: c.items.filter((x) => isStructId(x.id)).map((x) => x.id) });
  const doc = await insertStartDoc(w, deps, task, {
    intent: {
      statements: stmts.map((it) => ({ part: it.part, text: it.text, source: it.source ?? { kind: "human", ref: card.code }, ...(it.gist ? { gist: it.gist } : {}) })),
      readiness: "ready",
      reason: `${card.code} 回开始门授权（${BACK_CASE_LABEL[card.payload.case as BackCase] ?? ""}）`,
      line: c.goal_line,
      ...(base?.worth ? { worth: base.worth } : {}),
      ...(base?.cost ? { cost: base.cost } : {}),
      // 融合 W2 G7：结构约定（草图原文）跟着约定走
      ...(structure ? { structure } : {}),
      // gix#10014（14-D4）：授权追加的那版开始档案也带着三句人话、不画图的理由和图（撤销后重开的开始门卡、开工约定页都按它显示）
      // gix#10017：约定视图里的编号是约定条文 id，写进这版档案时换成条文位置（删掉的去掉）
      ...(c.plain ? { plain: reindexPlainRefs(c.plain, stmts.map((it) => it.id))! } : {}),
      ...(c.no_explain ? { no_explain: c.no_explain } : {}),
      lint: null,
      // gix#10016：审法跟着约定走；这个选项改了审法就按它（来历「你配的」，人授权的）；旧任务没有审法存 null（按今天的规则审）
      review: after.review ? reviewOfBack(after.review, c.review ?? null) : (c.review ?? null),
    },
    asks: [card.code],
    explain_path: ex?.explain_path ?? null,
    explain_sha256: ex?.explain_sha256 ?? null,
    created_by: by,
  });
  const seq = ((await w.tx.query<{ n: number }>("select coalesce(max(seq), 0)::int as n from start_confirm where task_id = $1", [task.id])).rows[0]!.n) + 1;
  const at = deps.now().toISOString();
  const opt = card.questions[0]?.options.find((x) => x.id === i.option);
  await w.tx.query(
    `insert into start_confirm(task_id, seq, kind, card_id, doc_version, goal_line, items, direction, revisions, reason, by, via, quote, at)
     values ($1,$2,'amend',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [task.id, seq, card.id, doc.version, c.goal_line, JSON.stringify(items), JSON.stringify(c.direction ?? []), JSON.stringify(after.edits), `${card.code} 选 ${i.option}（${opt?.label ?? ""}）`, by, i.via, i.quote, at],
  );
  let merged: string[] = [];
  const lead = card.payload.lead as LeadMergeAsk | null;
  if (lead && after.merge_lead) {
    const p = await projectById(w.tx, task.project_id);
    const ls = (await w.tx.query("select * from lead where project_id = $1 and code = any($2) order by no", [task.project_id, lead.leads])).rows;
    const out = await mergeLeadsIntoTask(w, p, task, ls.map((x) => Lead.parse(x)), lead.scope_do, null, card.code);
    merged = out.leads;
  }
  w.emit({
    action: "back.authorize",
    projectId: task.project_id,
    subjectType: "task",
    subjectId: task.id,
    payload: { task_id: task.id, task: task.code, card: card.code, option: i.option, label: opt?.label ?? null, case: card.payload.case, seq, doc_version: doc.version, checks: r, leads: merged, via: i.via, by, at },
  });
  return { doc_version: doc.version, seq, option: i.option, checks: { added: r.added, updated: r.updated, removed: r.removed }, leads: merged };
}

function reviewOfBack(plan: ReviewPlan, was: ConfiguredReview | null): ConfiguredReview {
  return { ...normalizePlan(plan), by: "human", suggestion: was?.suggestion ?? null, project_default: was?.project_default ?? null };
}

export type BackView = {
  code: string;
  status: "pending" | "authorized" | "void";
  status_label: string;
  case: BackCase;
  case_label: string;
  title: string;
  asked_by: string;
  asked_at: string;
  waited_minutes: number;
  before: Array<{ id: string; part: string; text: string; origin: string; check: string | null }>;
  question: unknown;
  after: Record<string, { text: string; review_text: string | null }>;
  /** gix#10016：发提案时约定里的审法（一句话）；有选项改审法时界面对照着显示 */
  review_before: string | null;
  answer: { option: string; label: string | null; by: string | null; at: string | null; via: string | null; quote: string | null } | null;
  void: { at: string | null; why: string | null } | null;
  lead: LeadMergeAsk | null;
};

const iso = (x: unknown) => (x ? new Date(String(x instanceof Date ? x.toISOString() : x)).toISOString() : null);

/** 一个任务的全部提案（任务视图、放行门对照、时间线、「等你」都读它） */
export async function backsOf(q: Queryable, taskId: string, now: Date): Promise<BackView[]> {
  const r = await q.query("select * from card where task_id = $1 and type = 'back' order by no", [taskId]);
  return r.rows.map((row) => {
    const c = CardRow.parse(row);
    const q0 = c.questions[0];
    const status = c.status === "pending" ? "pending" : c.status === "void" ? "void" : "authorized";
    const opt = c.answers?.q ? q0?.options.find((o) => o.id === c.answers!.q) : null;
    const end = c.status === "pending" ? now.getTime() : Date.parse(c.decided_at ?? c.created_at);
    return {
      code: c.code,
      status,
      status_label: status === "pending" ? "待答" : status === "void" ? "已作废" : `已授权 · 选了 ${opt?.id ?? ""}${opt ? `「${opt.label}」` : ""}`,
      case: c.payload.case as BackCase,
      case_label: String(c.payload.case_label ?? BACK_CASE_LABEL[c.payload.case as BackCase] ?? ""),
      title: c.title,
      asked_by: String(c.payload.asked_by ?? c.created_by),
      asked_at: iso(c.created_at)!,
      waited_minutes: Math.max(0, Math.round((end - Date.parse(c.created_at)) / 60000)),
      before: (c.payload.before as BackView["before"]) ?? [],
      question: q0 ?? null,
      // gix#10016（审核 RV-1731e6dc 第 2 条）：选项改审法时，按结构化的审法原样给人看（不靠选项文字）
      after: Object.fromEntries(Object.entries((c.payload.after as Record<string, { text: string; review?: ReviewPlan | null }>) ?? {}).map(([k, v]) => [k, { text: v.text, review_text: v.review ? planTextFull(v.review) : null }])),
      review_before: (c.payload.review_before as string | null | undefined) ?? null,
      answer: status === "authorized" && opt ? { option: opt.id, label: opt.label, by: c.decided_by, at: iso(c.decided_at), via: c.via, quote: c.quote } : null,
      void: status === "void" ? { at: iso(c.decided_at), why: (c.payload.void_why as string | undefined) ?? (c.payload.replaced_by ? `被 ${String(c.payload.replaced_by)} 替换` : null) } : null,
      lead: (c.payload.lead as LeadMergeAsk | null) ?? null,
    };
  });
}
