import { createHash } from "node:crypto";
import { z } from "zod";
import { assertQuestions } from "./question-lint.ts";
import type { ServiceDeps } from "../../context.ts";
import { CardQuestion, type Lead, type Project } from "../../domain/entities.ts";
import { Severity, TaskKind } from "../../domain/enums.ts";
import { GixError, GixErrorWithDetails } from "../../tools/result.ts";
import { PortError } from "../../ports/index.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { createCard } from "../card/create.ts";
import { insertLead } from "../lead/index.ts";
import { createTaskFromIssue } from "../task/create.ts";
import { CardRow, lockTask, resolveCard, resolveLead, resolveProject, resolveTask, taskRef, TaskRow } from "../task/repo.ts";
import { forgeName, forgeOf } from "../../forge/index.ts";
import { assertProjectActive } from "../../repo/project.ts";
import { acceptRow, CheckInput, checkDraftChecks, ensureRuleChecks, upsertChecks } from "../plan/checks.ts";
import { insertStartDoc, Intent, intentCounts, intentHint, nextDocVersion, StoredIntent } from "../plan/start.ts";
import { lintText, normalizeIntent, type IntentLint } from "../plan/intent-lint.ts";
import { saveExplain, taskSlug } from "../plan/explain.ts";
import { lockLeads, mergeLeadsIntoTask, type MergeResult } from "../lead/merge.ts";
import { mergeNeedsProposal, proposeLeadMerge } from "../lead/propose.ts";
import { actorText } from "../../domain/actor.ts";
import { applyRevisions, cardItemsOf, confirmContract, confirmedReview, costBlock, itemsOfScope, itemsOfStatements, reviewBlock, rewriteOf, type CardItem, type Revision } from "../plan/contract.ts";
import { landingOf } from "../plan/structure.ts";
import { tierOf, tierForcedBy } from "../plan/tier.ts";
import type { Legend } from "../plan/legend.ts";
import { defaultReview, projectPolicy, suggestReview, type ReviewPlan } from "../review/plan.ts";
import type { DecideVia } from "../../domain/enums.ts";
import { similarLeads, type SimilarLead } from "../lead/similar.ts";

/**
 * 立项（K1，X2 / X9）：只给还没有 issue 的线索用。
 * - issue.mode = link（线索其实有 issue）：直接按那个 issue 建任务、并入线索，不出卡；
 * - issue.mode = create：出立项卡；人确认后 GIX 建 issue、再按 issue 建任务。
 *   一批线索全部已决定做 / 人在对话里明说就做 / 严重或线上回归缺陷：不出卡，直接建 issue + 任务（gix#10018：混批里只要有一条没决定做，照样出卡）。
 * 立项卡不挂任务（还没有 issue 就没有任务），草稿全部放在卡的 payload 里；「要改」后带 card 重写。
 * 开始门（S3）：草稿可带 intent（任务模型，结构同 plan_submit phase=start）。立项卡 payload 分两块：authorize（要不要做、轻重缓急）和 intent；
 * 建成任务后（卡确认，或不出卡直接建）这份任务模型自动写成任务的第一版开始档案（created_by = system:intake），领取后信息齐备就不再重复对齐。
 */

/** 立项写的开始档案署名 */
export const INTAKE_ACTOR = "system:intake";

export const IssuePlan = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("create").describe("确认后新建 issue") }),
  z.object({
    mode: z.literal("link"),
    main: z.number().int().positive().describe("线索其实已有 issue：直接按它建任务（不出立项卡）"),
    related: z.array(z.number().int().positive()).optional().describe("另外标关联的 issue"),
    parent: z.number().int().positive().optional().describe("拆分出的任务：父 issue"),
  }),
]);
export type IssuePlan = z.infer<typeof IssuePlan>;

export const IntakeInput = z.object({
  project: z.string().optional().describe("项目 key；只登记一个项目时可省"),
  card: z.string().optional().describe("立项卡被打回「要改」后重写草稿时，填原立项卡号 K-n"),
  kind: TaskKind,
  title: z.string().min(1).describe("任务标题（一句话，也是新 issue 的标题）"),
  leads: z.array(z.string()).default([]).describe("并入的线索编号 L-n（合并多条就列多条）"),
  duplicates: z.array(z.object({ lead: z.string(), of: z.string() })).optional().describe("判为重复的线索：lead 是 of 的重复"),
  split_out: z.array(z.object({ text: z.string().min(1), kind: TaskKind })).optional().describe("拆出去另立的部分：各记成一条新线索（执行中发现）"),
  summary: z.string().min(1).describe("整合结论：合并了哪些、拆出了什么、现象 / 目标是什么"),
  scope: z.object({ do: z.array(z.string()).min(1), not: z.array(z.string()).default([]) }).describe("范围：做什么 / 不做什么"),
  priority: z.object({ level: z.enum(["high", "medium", "low"]), reason: z.string().min(1) }).describe("轻重缓急与理由（缺陷写严重度 × 频率）"),
  severity: Severity.optional().describe("缺陷严重度：severe 严重 / online_regression 线上回归 → 不出立项卡"),
  paths: z.array(z.string()).default([]).describe("看过代码后判断会改到的路径 / glob"),
  depends_on: z.array(z.string()).optional().describe("依赖的任务（项目#号 / #号），要等它合入"),
  issue: IssuePlan,
  questions: z.array(CardQuestion).max(2).optional().describe("范围题 0–2 个（只问人比智能体判断得更好的取舍）"),
  decided_reason: z.string().optional().describe("人在对话里明说就做时，照抄人的原话（不出立项卡）"),
  intent: Intent.optional().describe("任务模型（同 plan_submit phase=start 的 intent），建成任务后成为第一版开始档案；写法见 gix-claim 的 start.md"),
  checks: z.array(CheckInput).max(30).optional().describe("检查项草案（第二轮 R1）：每项同 checks_upsert 的 checks[] 一项，不填 code；立项卡「怎么验收」逐条列出（按顺序编 C1..），人确认后建成检查项、拍进约定的检查项基线"),
  explain_html: z.string().optional().describe("任务说明图 HTML；与 explain_path 二选一；画不画见 gix-intake「任务说明图」"),
  explain_path: z.string().optional().describe("任务说明图本机文件绝对路径（.html，≤ 2MB）；与 explain_html 二选一"),
});
export type IntakeInput = z.infer<typeof IntakeInput>;

export interface IntakeResult {
  task: TaskRow | null;
  card: CardRow | null;
  skipped_reason: string | null;
  split_leads: string[];
  issue: { iid: number; url: string | null } | null;
  /** 建任务时写的开始档案版本（没带 intent 为 null） */
  start_version: number | null;
  /** readiness=ready 却有推断来源的提示（不拒） */
  intent_hint: string | null;
  /** gix#10011 攒批：同主题 / 同一块代码、还没并进这批的待立项线索（只提示） */
  batch_candidates: SimilarLead[];
  /** 一批线索太多时的提醒（只提示） */
  batch_note: string | null;
  /** P4：issue 指向的任务已开工——没并，在它上面发了回开始门提案（③ 范围或内容变了），等人授权 */
  back?: { task: string; card: string } | null;
  /** issue 指向已有任务时：线索并入了它（不再静默无效） */
  merged_into: { task: string; added: string[] } | null;
  /** gix#10018（L-45）：带的说明图没存下来的原因（存进卡 / 存进任务为 null）——不出卡又没建成新任务时，图没处放也要明说 */
  explain_note: string | null;
}

/** 一批超过这么多条线索就提醒「别大到难审难回退」 */
export const BATCH_WARN = 6;

/** gix#10018（L-45）：带了说明图、但这次没建成新任务（并入已有任务 / 发回开始门），图没处放时的说明 */
const DROPPED_EXPLAIN_NOTE = "草稿带的说明图没存进任务（这次没建新任务，图没处放）；要人看图就在那个任务上补交一版图解";

/**
 * 建成任务后把立项时的任务模型写成第一版开始档案（先补规则要求项，再快照基线）。
 * gix#10018（L-45）：不出卡直接建任务时，草稿带的说明图存为这版开始档案的任务图解（开工约定页能看到），不再悄悄丢掉；
 * 存不下来（写文件失败）不挡建任务，explain_note 里明说。
 */
async function intakeStartDoc(w: WriteScope, deps: ServiceDeps, project: Project, task: TaskRow, intent: StoredIntent | null | undefined, explainHtml: string | null, checks: CheckInput[] = []): Promise<{ version: number | null; explain_note: string | null; checks: string[] }> {
  // 第二轮 R1：草案里的检查项先建（编号按草案顺序 C1..，和卡上一致），再补规则要求项，再快照基线
  const made = await draftChecks(w, task, checks);
  if (!intent) return { version: null, explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null, checks: made };
  await ensureRuleChecks(w, task);
  const version = await nextDocVersion(w.tx, task.id);
  let file: string | null = null;
  let note: string | null = null;
  if (explainHtml) {
    try {
      file = await saveExplain(deps.config, project.key, taskSlug(task), version, explainHtml);
    } catch {
      note = "草稿带的说明图没存进任务（图解文件写入失败）；要人看图就在这版开始档案里补交一版图解";
    }
  }
  const doc = await insertStartDoc(w, deps, task, {
    intent, created_by: INTAKE_ACTOR,
    ...(file && explainHtml ? { version, explain_path: file, explain_sha256: createHash("sha256").update(explainHtml).digest("hex") } : {}),
  });
  return { version: doc.version, explain_note: note, checks: made };
}

/** 第二轮 R1：建立项草案里的检查项（任务刚建、还没有检查项时编号就是 C1..，和卡上「怎么验收」一致） */
async function draftChecks(w: WriteScope, task: TaskRow, checks: CheckInput[] | undefined): Promise<string[]> {
  if (!checks?.length) return [];
  return (await upsertChecks(w, task, checks, [])).added;
}

/** 第二轮 R1：卡上「怎么验收」一块（没带检查项草案为 null，界面不出这块） */
function acceptBlock(checks: CheckInput[] | undefined) {
  if (!checks?.length) return null;
  return {
    checks: checks.map(acceptRow),
    note: "确认立项后 GIX 按这里建检查项（编号同上），并拍进开工约定的检查项基线。开工后智能体还能增改检查项，不再找你确认；放行门会标出开工后加的、改过的",
  };
}

/** 立项卡上存的草稿（确认时据此建 issue + 任务） */
interface Draft {
  kind: "requirement" | "defect";
  title: string;
  summary: string;
  scope: { do: string[]; not: string[] };
  priority: { level: "high" | "medium" | "low"; reason: string };
  severity: z.infer<typeof Severity> | null;
  paths: string[];
  depends_on: string[];
  lead_codes: string[];
  /** 第二轮 R1：检查项草案（人确认 / 直接建任务时建成检查项；旧卡没有） */
  checks?: CheckInput[];
}

function issueBody(d: Draft, leads: Lead[]): string {
  const lines = [d.summary, "", "**做什么**", ...d.scope.do.map((x) => `- ${x}`)];
  if (d.scope.not.length) lines.push("", "**不做什么**", ...d.scope.not.map((x) => `- ${x}`));
  if (leads.length)
    lines.push("", "**来自线索**", ...leads.map((l) => `- ${l.code}（${l.source_type}）：${l.text}${l.source_ref ? ` ${l.source_ref}` : ""}${l.conclusion ? `\n  当前结论：${l.conclusion}` : ""}`));
  lines.push("", "（GIX 立项建）");
  return lines.join("\n");
}

/** 第二轮 R2：占着线索的立项卡摘要（卡号、标题、状态、条文要点、提交时间；不带条文全文和出处） */
export function holderOf(c: CardRow) {
  const items = ((c.payload.items as CardItem[] | undefined) ?? []).map((x) => ({ id: x.id, part: x.part, gist: (x.gist?.trim() || x.text).slice(0, 80) }));
  const d = c.payload.draft as Partial<Draft> | undefined;
  return {
    code: c.code,
    title: c.title.replace(/^立项 · /, ""),
    status: c.status,
    status_label: c.status === "revise" ? "被退回重写" : "等人确认",
    created_at: new Date(c.created_at as unknown as string).toISOString(),
    leads: d?.lead_codes ?? [],
    line: typeof c.payload.line === "string" ? c.payload.line : null,
    items,
    has_structure: !!(c.payload.landing || items.some((x) => /^a\d+$/.test(x.id))),
    checks: Array.isArray(c.payload.checks) ? (c.payload.checks as Array<{ name?: string }>).length : 0,
  };
}

/**
 * 线索 → 本次草稿：先按编号锁线索（锁顺序：立项卡 → 线索 → 任务，与 lead_merge / lead_amend 一致），在锁内复核状态与卡占用，
 * 之后才出卡 / 建 issue（Codex RV-18c38571 5c95d08f、203e3df4）。
 */
async function leadsOf(w: WriteScope, project: Project, codes: string[], ownCard: string | null): Promise<Lead[]> {
  const out: Lead[] = [];
  const resolved: Lead[] = [];
  for (const code of codes) {
    const l = await resolveLead(w.tx, code, project.key);
    if (l.project_id !== project.id) throw new GixError("bad_input", `${l.code} 不是本项目的线索`, "只能并入同项目线索");
    resolved.push(l);
  }
  const locked = new Map((await lockLeads(w, resolved.map((l) => l.id))).map((l) => [l.id, l]));
  for (const r0 of resolved) {
    const l = locked.get(r0.id)!;
    if (l.status !== "pending") throw new GixError("lead_not_pending", `${l.code} 已是「${l.status}」`, "只能并入待立项的线索；用 lead_list 看状态");
    const other = await w.tx.query<CardRow>(
      "select * from card where project_id = $1 and type = 'intake' and status in ('pending','revise') and payload->'draft'->'lead_codes' ? $2 and ($3::text is null or code <> $3) limit 1",
      [project.id, l.code, ownCard],
    );
    if (other.rows[0]) {
      // 第二轮 R2：把占着线索的那张卡摘要一起给，智能体不用写完整份草稿才发现、也不用再查一次
      const c = CardRow.parse(other.rows[0]);
      const holder = holderOf(c);
      throw new GixErrorWithDetails(
        "lead_not_pending",
        `${l.code} 已在立项卡 ${c.code}（${holder.status_label}，${holder.created_at.slice(0, 10)} 提交）里：「${holder.title}」`,
        `先看 details.card 里那张卡讲的是不是同一件事：是就带 card: ${c.code} 重写那张卡（沿用它的条文、补上要改的），不是就等 ${c.code} 拍板、或把这条线索从草稿里拿掉`,
        { lead: l.code, card: holder },
      );
    }
    out.push(l);
  }
  return out;
}

async function createIssueNow(deps: ServiceDeps, project: Project, d: Draft, leads: Lead[]) {
  try {
    return await forgeOf(deps, project).createIssue(project.gitlab_path, { title: d.title, description: issueBody(d, leads), labels: ["gix", d.kind === "defect" ? "bug" : "feature"] });
  } catch (e) {
    if (e instanceof PortError)
      throw new GixError(
        "port_error",
        `${forgeName(project)} 建 issue 失败：${e.message}`,
        project.forge === "gitlab" ? "任务要按 issue 建：GitLab 恢复可达（内网 / NO_PROXY）后再确认 / 重试" : `任务要按 issue 建：${forgeName(project)} 恢复可达（令牌 / 网络）后再确认 / 重试`,
      );
    throw e;
  }
}

async function depsOf(w: WriteScope, project: Project, refs: string[]): Promise<TaskRow[]> {
  const out: TaskRow[] = [];
  for (const d of refs) out.push(await resolveTask(w.tx, d, project.key));
  return out;
}

/**
 * 按 issue 建任务并并入线索。issue 已有任务（别处抢先建了：link 的 issue，或刚建的新 issue 被 task_open 抢建）时，
 * 在同一事务里把线索并进那个任务（范围追加、依赖补上），返回 merged —— 不会出现「立项成功、线索仍待立项」（Codex RV-4902afc2 2d581a3d）。
 * ownCard：本次立项自己占着线索的那张卡（确认中的卡 / 被重写的旧卡），并入时不算别处占用。
 */
async function buildTask(w: WriteScope, deps: ServiceDeps, project: Project, d: Draft, issue: { iid: number; title: string; description: string; state: "opened" | "closed"; labels: string[]; web_url: string; milestone: string | null }, plan: IssuePlan, via: "intake" | "card" | "post_merge" = "intake", ownCard: string | null = null) {
  const leads = d.lead_codes.length ? (await w.tx.query("select * from lead where project_id = $1 and code = any($2) order by no for update", [project.id, d.lead_codes])).rows as Lead[] : [];
  const { task, created } = await createTaskFromIssue(w, deps, project, issue, {
    kind: d.kind, leads, dependsOn: await depsOf(w, project, d.depends_on), summary: d.summary, scope: d.scope, priority: d.priority, severity: d.severity, paths: d.paths, via,
  });
  // issue 已被别处建成任务：createTaskFromIssue 返回已有任务、不动线索 → 同一事务里收尾（Codex RV-efa4919b fbc14ae1 / RV-4902afc2 2d581a3d / RV-9357e3cc 4ea502f0、d258a712）
  if (!created) {
    // link：issue 本来就有、任务是别人的 → 和「初查就已有任务」走完全同一条并入（只并线索、追加「做什么」；没线索报错；不动依赖 / 优先级 / 开始档案，Codex RV-9a38c073 b686290b）
    if (plan.mode === "link") {
      // P4：指向的任务已开工 → 不直接并，在那个任务上发回开始门提案（③ 范围或内容变了），和 lead_merge 同一条
      if (leads.length && (await mergeNeedsProposal(w.tx, task)))
        return { task, created, leads, merged: null, back: await proposeLeadMerge(w, deps, project, task, leads, { scopeDo: d.scope.do, askedBy: actorText(w.actor), ownCard, via: `立项「${d.title}」指向的 issue #${task.issue_iid} 已有任务` }) };
      return { task, created, leads, merged: await mergeLeadsIntoTask(w, project, task, leads, d.scope.do, ownCard) };
    }
    // create：issue 是这次立项刚建的，只是被抢先建了任务 → 把已批准的任务结构落到这个任务上
    const merged = await finishRaced(w, project, task, d, leads, ownCard, via === "card" && ownCard ? `card:${ownCard}` : null);
    for (const dep of await depsOf(w, project, d.depends_on))
      if (dep.id !== task.id) await w.tx.query("insert into task_dependency(task_id, depends_on) values ($1, $2) on conflict do nothing", [task.id, dep.id]);
    return { task: await lockTask(w.tx, task.id), created, leads, merged, back: null };
  }
  if (plan.mode === "link") {
    for (const iid of plan.related ?? []) await w.tx.query("insert into task_issue(task_id, role, issue_iid) values ($1, 'related', $2) on conflict do nothing", [task.id, iid]);
    if (plan.parent) await w.tx.query("insert into task_issue(task_id, role, issue_iid) values ($1, 'parent', $2) on conflict do nothing", [task.id, plan.parent]);
  }
  return { task, created, leads, merged: null, back: null };
}

/**
 * 这次立项刚建的 issue 被别处抢先建了任务：把已批准的任务结构落上去——线索并入、范围「做什么 / 不做什么」合并、任务类型按草稿、
 * 轻重缓急 / 一句话 / 严重度 / 影响路径补上（对方已有的不覆盖）；人确认立项卡时归为人确认建的（created_via = card，不标智能体自建，Codex RV-9a38c073 3ef8094b），
 * 建任务者 created_by 与最初的 task.create 事件保留。
 */
async function finishRaced(w: WriteScope, project: Project, task0: TaskRow, d: Draft, leads: Lead[], ownCard: string | null, ackBy: string | null): Promise<MergeResult> {
  let m: MergeResult;
  if (leads.length) m = await mergeLeadsIntoTask(w, project, task0, leads, d.scope.do, ownCard);
  else {
    const t = await lockTask(w.tx, task0.id);
    const doList = [...(t.scope.do ?? [])];
    const added = d.scope.do.filter((x) => !doList.includes(x));
    doList.push(...added);
    await w.tx.query("update task set scope = $2 where id = $1", [t.id, JSON.stringify({ ...t.scope, do: doList })]);
    if (added.length) w.emit({ action: "task.scope_append", projectId: project.id, subjectType: "task", subjectId: t.id, payload: { task_id: t.id, task: t.code, ref: taskRef(project.key, t), leads: [], added, active_round: null } });
    m = { task: t, ref: taskRef(project.key, t), leads: [], added, active_round: null };
  }
  const t = await lockTask(w.tx, task0.id);
  const not = [...(t.scope.not ?? [])];
  for (const x of d.scope.not) if (!not.includes(x)) not.push(x);
  await w.tx.query(
    `update task set scope = $2, kind = $9, priority = coalesce(priority, $3), priority_reason = coalesce(priority_reason, $4), summary = coalesce(summary, $5), severity = coalesce(severity, $6),
            created_via = case when $8::text like 'card:%' then 'card' else created_via end,
            impact_paths = array(select distinct unnest(impact_paths || $7::text[])),
            self_made_ack_at = case when $8::text is null then self_made_ack_at else coalesce(self_made_ack_at, now()) end,
            self_made_ack_by = case when $8::text is null then self_made_ack_by else coalesce(self_made_ack_by, $8) end,
            updated_at = now()
      where id = $1`,
    [t.id, JSON.stringify({ ...t.scope, not }), d.priority.level, d.priority.reason, d.summary, d.severity, d.paths, ackBy, d.kind],
  );
  return { ...m, task: await lockTask(w.tx, t.id) };
}

/** 任务还没有开始档案（被抢建的任务一般没有）时才写立项的任务模型（说明图跟着存）；已有的不覆盖 */
async function startDocIfNone(w: WriteScope, deps: ServiceDeps, project: Project, task: TaskRow, intent: StoredIntent | null | undefined, explainHtml: string | null, checks: CheckInput[] = []): Promise<{ version: number | null; explain_note: string | null }> {
  if (!intent) return { version: null, explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null };
  const ex = await w.tx.query("select 1 from plan_doc where task_id = $1 and phase = 'start' limit 1", [task.id]);
  if (ex.rowCount) return { version: null, explain_note: explainHtml ? `草稿带的说明图没存进任务（${taskRef(project.key, task)} 已有开始档案，不覆盖）` : null };
  return intakeStartDoc(w, deps, project, task, intent, explainHtml, checks);
}

/** 重写成功（出新卡 / 直接建任务 / 并入已有任务）：旧卡作废（status=void + replaced_by / rewritten_by），不再占着线索、不再进「等你」 */
async function voidOld(w: WriteScope, project: Project, old: CardRow | null, by: string): Promise<void> {
  if (!old) return;
  await w.tx.query("update card set status = 'void', payload = payload || $2::jsonb where id = $1", [old.id, JSON.stringify({ rewritten_by: by, replaced_by: by })]);
  w.emit({ action: "card.void", projectId: project.id, subjectType: "card", subjectId: old.id, payload: { card: old.code, task_id: null, why: `立项卡重写为 ${by}`, replaced_by: by } });
}

/** 立项卡说明图的地址：卡还没挂任务，按卡号托管（GET /explain/<project>/intake/<K-n>） */
export const intakeExplainUrl = (cfg: Pick<ServiceDeps["config"], "publicUrl">, projectKey: string, card: string): string =>
  `${cfg.publicUrl.replace(/\/$/, "")}/explain/${projectKey}/intake/${card}`;

/** explainHtml：handler 里按 explain_html / explain_path 解析好的说明图（只在出立项卡时存；不出卡直接建任务时不用） */
/**
 * opts.via：不出卡直接建时记的来路（缺省 intake）。融合 W4 G11 合入后检查自建任务传 post_merge（不是工具入参，智能体传不了）。
 */
export async function intakeDraft(w: WriteScope, deps: ServiceDeps, i0: IntakeInput, explainHtml: string | null = null, intentLint: IntentLint | null = null, opts: { via?: "intake" | "post_merge"; legend?: Legend | null } = {}): Promise<IntakeResult> {
  const via = opts.via ?? "intake";
  assertQuestions(i0.questions);
  // 任务模型：旧写法归一（「智能体定」→ agent），连同 GIX 的核对结果一起存（IQ-D3）
  const i: Omit<IntakeInput, "intent"> & { intent?: StoredIntent } = i0.intent ? { ...i0, intent: { ...normalizeIntent(i0.intent), lint: intentLint } } : (i0 as Omit<IntakeInput, "intent">);
  const hintOf = (x: StoredIntent) => [intentHint(x), intentLint ? lintText(intentLint) : null].filter(Boolean).join(" ") || null;
  const tx = w.tx;
  let old: CardRow | null = null;
  if (i.card) {
    old = await resolveCard(tx, i.card, i.project);
    // 先锁旧卡再复核状态：和 card_decide 抢同一张卡时只有一方成功（Codex RV-18c38571 e86e48e2）
    old = CardRow.parse((await tx.query("select * from card where id = $1 for update", [old.id])).rows[0]);
    // 「要改」的卡按人的意见重写；还没拍板（pending）的卡也能替换（如把攒批候选并进来，Codex RV-efa4919b 0f1a9989），旧卡作废、新卡重新等人
    if (old.type !== "intake" || !["revise", "pending"].includes(old.status)) throw new GixError("bad_input", `${old.code} 不是还没确认的立项卡`, "只有「要改」或还在等人确认的立项卡能重写");
  }
  const project = old ? (await tx.query("select * from project where id = $1", [old.project_id])).rows[0] as Project : await resolveProject(tx, i.project);
  // PA-D1：归档项目只读。放在最前面——不出卡的立项会在托管端建 issue，不能等写事务末尾的兜底来拒（那样 issue 已经建出去了）
  assertProjectActive(project);
  // 草稿线索 + 判重涉及的线索一次按编号锁齐，后面再改 duplicate_of 不会打乱锁序（Codex RV-4902afc2 15610227）
  const preIds: string[] = [];
  for (const code of new Set([...i.leads, ...(i.duplicates ?? []).flatMap((x) => [x.lead, x.of])])) preIds.push((await resolveLead(tx, code, project.key)).id);
  await lockLeads(w, preIds);
  const leads = await leadsOf(w, project, i.leads, old?.code ?? null);
  if (i.checks?.length) await checkDraftChecks(tx, project.id, i.checks);
  await depsOf(w, project, i.depends_on ?? []);
  for (const d of i.duplicates ?? []) {
    const a = await resolveLead(tx, d.lead, project.key);
    const b = await resolveLead(tx, d.of, project.key);
    await tx.query("update lead set duplicate_of = $2 where id = $1", [a.id, b.id]);
    w.emit({ action: "lead.mark_duplicate", projectId: project.id, subjectType: "lead", subjectId: a.id, payload: { lead: a.code, of: b.code } });
  }
  const split: string[] = [];
  for (const s of i.split_out ?? []) split.push((await insertLead(w, project.id, { kind: s.kind, text: s.text, source_type: "during_work", source_ref: `立项「${i.title}」时拆出` })).code);
  const draft: Draft = {
    kind: i.kind, title: i.title, summary: i.summary, scope: { do: i.scope.do, not: i.scope.not ?? [] }, priority: i.priority, severity: i.severity ?? null,
    paths: i.paths, depends_on: i.depends_on ?? [], lead_codes: leads.map((l) => l.code),
    ...(i.checks?.length ? { checks: i.checks } : {}),
  };

  // gix#10011 攒批：同主题 / 同一块代码、还没并进来的待立项线索（只提示，不挡）
  const probe = [i.title, i.summary, ...i.scope.do, ...leads.map((l) => `${l.text}\n${l.conclusion ?? ""}`)].join("\n");
  const batch_candidates = await similarLeads(tx, project.id, probe, { exclude: leads.map((l) => l.code), paths: i.paths });
  const batch_note = leads.length > BATCH_WARN ? `这一批并了 ${leads.length} 条线索：注意别大到难审、难回退，必要时拆成两批` : null;
  const extra = { batch_candidates, batch_note, merged_into: null as { task: string; added: string[] } | null, back: null as { task: string; card: string } | null };

  // 线索其实有 issue：直接成任务（立项卡只用于没 issue 的线索）
  if (i.issue.mode === "link") {
    // issue 已有任务：按并入处理（L-28：原来这里静默返回成功、线索仍待立项、范围不变）
    const ex = await tx.query("select * from task where project_id = $1 and issue_iid = $2", [project.id, i.issue.main]);
    if (ex.rows[0]) {
      const t0 = TaskRow.parse(ex.rows[0]);
      // P4（M3，P2-D9 的尾巴）：那个任务已开工——并入会扩大它的范围，改为在它上面发回开始门提案，人授权「并入」后才并
      if (leads.length && (await mergeNeedsProposal(w.tx, t0))) {
        const ref = taskRef(project.key, t0);
        const back = await proposeLeadMerge(w, deps, project, t0, leads, { scopeDo: i.scope.do, askedBy: actorText(w.actor), ownCard: old?.code ?? null, via: `立项「${i.title}」指向的 issue #${i.issue.main} 已有任务` });
        await voidOld(w, project, old, ref);
        return {
          task: t0, card: null, skipped_reason: `#${i.issue.main} 已有任务 ${ref} 且已开工：并入会扩大它的范围，已在它上面发回开始门 ${back.code} 等人授权；授权「并入」前线索不并、${ref} 照原约定做`, split_leads: split,
          issue: { iid: i.issue.main, url: t0.issue_url ?? null }, start_version: null, intent_hint: null, ...extra, back: { task: ref, card: back.code },
          explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null,
        };
      }
      const m = await mergeLeadsIntoTask(w, project, t0, leads, i.scope.do, old?.code ?? null);
      await voidOld(w, project, old, m.ref);
      return {
        task: m.task, card: null, skipped_reason: `#${i.issue.main} 已有任务 ${m.ref}：线索 ${m.leads.join("、")} 并入它，范围追加 ${m.added.length} 条`, split_leads: split,
        issue: { iid: i.issue.main, url: m.task.issue_url ?? null }, start_version: null, intent_hint: null, ...extra, merged_into: { task: m.ref, added: m.added },
        explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null,
      };
    }
    const iss = await forgeOf(deps, project).getIssue(project.gitlab_path, i.issue.main).catch((e) => {
      if (e instanceof PortError) throw new GixError("port_error", `读不到 GitLab issue #${i.issue.mode === "link" ? i.issue.main : ""}：${e.message}`, "GitLab 恢复可达后重试");
      throw e;
    });
    if (!iss) throw new GixError("bad_input", `GitLab 上没有 issue #${i.issue.main}`, "核对 issue 号，或改成 issue.mode=create（出立项卡，确认后新建 issue）");
    const b = await buildTask(w, deps, project, draft, iss, i.issue, via, old?.code ?? null);
    if (b.back) {
      const ref = taskRef(project.key, b.task);
      await voidOld(w, project, old, ref);
      return {
        task: b.task, card: null, skipped_reason: `#${iss.iid} 已有任务 ${ref} 且已开工：并入会扩大它的范围，已在它上面发回开始门 ${b.back.code} 等人授权；授权「并入」前线索不并、${ref} 照原约定做`, split_leads: split,
        issue: { iid: iss.iid, url: iss.web_url || null }, start_version: null, intent_hint: null, ...extra, back: { task: ref, card: b.back.code },
        explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null,
      };
    }
    if (b.merged) {
      const m = b.merged;
      await voidOld(w, project, old, m.ref);
      return {
        task: m.task, card: null, skipped_reason: `#${iss.iid} 已有任务 ${m.ref}：线索 ${m.leads.join("、")} 并入它，范围追加 ${m.added.length} 条`, split_leads: split,
        issue: { iid: iss.iid, url: iss.web_url || null }, start_version: null, intent_hint: null, ...extra, merged_into: { task: m.ref, added: m.added },
        explain_note: explainHtml ? DROPPED_EXPLAIN_NOTE : null,
      };
    }
    const task = b.task;
    const start = await intakeStartDoc(w, deps, project, task, i.intent, explainHtml, i.checks);
    await voidOld(w, project, old, taskRef(project.key, task));
    return { task, card: null, skipped_reason: `已有 issue #${iss.iid}，直接成任务`, split_leads: split, issue: { iid: iss.iid, url: iss.web_url || null }, start_version: start.version, explain_note: start.explain_note, intent_hint: i.intent ? hintOf(i.intent) : null, ...extra };
  }

  const skip: string[] = [];
  const decidedLeads = leads.filter((l) => l.decided).map((l) => l.code);
  // gix#10018（L-45）：混批里只要有一条线索没决定做，照样出立项卡——没决定的那几条要人拍「要不要做」，任务理解整份给人看（卡上已决定的标「已决定做」）；
  // 全部线索都决定过，才因「已决定做」不出卡直接建
  if (leads.length && decidedLeads.length === leads.length) skip.push(`线索 ${decidedLeads.join("、")} 已决定做`);
  if (i.decided_reason) skip.push(`人已明说就做：「${i.decided_reason}」`);
  if (i.kind === "defect" && i.severity === "severe") skip.push("严重缺陷");
  if (i.kind === "defect" && i.severity === "online_regression") skip.push("线上回归缺陷");
  if (skip.length) {
    const iss = await createIssueNow(deps, project, draft, leads);
    const b = await buildTask(w, deps, project, draft, iss, i.issue, via, old?.code ?? null);
    if (b.merged) {
      await voidOld(w, project, old, b.merged.ref);
      const ms = await startDocIfNone(w, deps, project, b.task, i.intent, explainHtml, i.checks);
      return {
        task: b.task, card: null, skipped_reason: `新 issue #${iss.iid} 被别处抢先建了任务 ${b.merged.ref}：立项内容落到它上面`, split_leads: split,
        issue: { iid: iss.iid, url: iss.web_url || null }, start_version: ms.version, explain_note: ms.explain_note, intent_hint: i.intent ? hintOf(i.intent) : null, ...extra, merged_into: { task: b.merged.ref, added: b.merged.added },
      };
    }
    const task = b.task;
    const start = await intakeStartDoc(w, deps, project, task, i.intent, explainHtml, i.checks);
    await voidOld(w, project, old, taskRef(project.key, task));
    return { task, card: null, skipped_reason: skip.join("；"), split_leads: split, issue: { iid: iss.iid, url: iss.web_url || null }, start_version: start.version, explain_note: start.explain_note, intent_hint: i.intent ? hintOf(i.intent) : null, ...extra };
  }
  // 第二轮 R1：立项卡就是开始门——结构条文（a1..）跟在任务模型条文后面上卡，连同落点；检查项草案列成「怎么验收」
  const items = i.intent ? cardItemsOf(i.intent) : itemsOfScope(draft.scope);
  const cost = costBlock(i.intent?.cost, i.paths);
  // 第三轮 S3：GIX 按草稿判档（智能体不能自己定）；人在被重写的那张卡上点过「改成标准档」就照标准档
  const tier = tierOf({ structure: i.intent?.structure, hard: [...(cost?.hard ?? []), ...(cost?.hard_auto ?? [])], hard_arch: cost?.hard_arch ?? [], paths: i.paths ?? [], files: i.intent?.cost?.files ?? null, forcedBy: tierForcedBy(old) });
  const card = await createCard(w, {
    projectId: project.id,
    type: "intake",
    subjectType: "intake",
    title: `立项 · ${i.title}`,
    questions: i.questions ?? [],
    payload: {
      draft,
      leads: leads.map((l) => ({ code: l.code, kind: l.kind, text: l.text, conclusion: l.conclusion, source_type: l.source_type, source_ref: l.source_ref, recorder: l.recorder, created_at: l.created_at, duplicate_of: l.duplicate_of })),
      batch_candidates,
      batch_note,
      summary: i.summary,
      split_out: split,
      duplicates: i.duplicates ?? [],
      scope: draft.scope,
      priority: i.priority,
      severity: i.severity ?? null,
      issue: i.issue,
      rewrite_of: old?.code ?? null,
      // 开始门（S3）：第一层两块。authorize = 要不要做（线索才有）+ 轻重缓急；intent = 任务模型（推断项就地标注，范围题在 questions）
      authorize: {
        leads: leads.map((l) => ({ code: l.code, kind: l.kind, text: l.text, conclusion: l.conclusion, source_type: l.source_type, decided: l.decided })),
        priority: i.priority,
        severity: i.severity ?? null,
        depends_on: draft.depends_on,
      },
      intent: i.intent ? { ...i.intent, ...intentCounts(i.intent), hint: intentHint(i.intent) } : null,
      // P1：和开始门卡同一套确认组件——条文带 id（逐条标对错、就地改写），一句话、值不值得做、代价；重写时只露出相对旧卡改了什么
      items,
      line: i.intent?.line?.trim() || i.summary,
      worth: `${{ high: "高", medium: "中", low: "低" }[i.priority.level]} · ${i.priority.reason}`,
      cost,
      tier,
      landing: landingOf(i.intent?.structure),
      // 第三轮 S2：落点图例（架构台 arch summary 的结果；没改结构为 null）
      legend: opts.legend ?? null,
      accept: acceptBlock(i.checks),
      rewrite: old ? rewriteOf(old, items, { title: old.title === `立项 · ${i.title}` ? null : { from: old.title.replace(/^立项 · /, ""), to: i.title } }) : null,
      // gix#10016：「怎么审」预填（项目默认优先，没设用 GIX 按预计改动路径和难撤回动作算的建议）
      review: await reviewBlock(tx, deps, null, defaultReview(await projectPolicy(tx, project.id), suggestReview({ paths: i.paths ?? [], hard: i.intent?.cost?.hard ?? [], lines: i.intent?.cost?.lines ?? null }))),
    },
  });
  if (explainHtml) {
    const file = await saveExplain(deps.config, project.key, `intake-${card.code}`, 1, explainHtml);
    const url = intakeExplainUrl(deps.config, project.key, card.code);
    await tx.query("update card set explain_url = $2, payload = payload || $3::jsonb where id = $1", [card.id, url, JSON.stringify({ explain_path: file })]);
    card.explain_url = url;
    card.payload = { ...card.payload, explain_path: file };
  }
  // 重写成功：旧卡作废（与发问卡 replaces 同一约定：status=void + replaced_by），不再占着线索、不再进「等你」
  await voidOld(w, project, old, card.code);
  return { task: null, card, skipped_reason: null, split_leads: split, issue: null, start_version: null, explain_note: null, intent_hint: i.intent ? hintOf(i.intent) : null, ...extra };
}

/** 立项卡确认：建 issue → 按 issue 建任务（并入线索、依赖）。返回 effects（含 task_id）。 */
export async function confirmIntake(
  w: WriteScope,
  deps: ServiceDeps,
  card: CardRow,
  c: { answers: Record<string, string>; revisions: Revision[]; via: DecideVia; quote: string | null; review?: ReviewPlan | null } = { answers: {}, revisions: [], via: "ui", quote: null },
): Promise<{ task_id: string; task: string; issue: { iid: number; url: string | null }; start_version: number | null }> {
  const project = (await w.tx.query("select * from project where id = $1", [card.project_id])).rows[0] as Project;
  // PA-D1：归档时在途的立项卡不动，但人确认时不能再去托管端建 issue（下面建 issue 在写事务的兜底之前）
  assertProjectActive(project);
  const d = card.payload.draft as Draft;
  // 卡已被 card_decide 锁住；再按编号锁线索、复核，之后才在 GitLab 建 issue（不留没有任务的 issue，Codex RV-18c38571 203e3df4）
  const ids = d.lead_codes.length ? (await w.tx.query<{ id: string }>("select id from lead where project_id = $1 and code = any($2)", [project.id, d.lead_codes])).rows.map((r) => r.id) : [];
  const leads = await lockLeads(w, ids);
  for (const l of leads) if (l.status !== "pending") throw new GixError("lead_not_pending", `${l.code} 已是「${l.status}」`, "线索在别处被处理了；立项卡驳回后重新立项");
  // gix#10016（审核 RV-1731e6dc 第 1 条）：人配的审法先校验、归一，再去建 issue——校验失败不能留下孤立的 issue
  const review = await confirmedReview(w.tx, deps, null, card, c.review);
  const iss = await createIssueNow(deps, project, d, leads);
  const b = await buildTask(w, deps, project, d, iss, card.payload.issue as IssuePlan, "card", card.code);
  const task = b.task;
  await w.tx.query("update card set task_id = $2 where id = $1", [card.id, task.id]);
  // P1：立项卡确认 = 开工约定的确认（修掉「确认后来历不变」）：人看过的条文来历变成「你确认过的」，改写 / 删掉按修订生效，方向的验收进约定和检查项；
  // 写一版开始档案（最终条文）+ 一条确认记录。被抢建的任务已有开始档案就不覆盖（那是别人的约定）。
  const pi = card.payload.intent as StoredIntent | undefined;
  const items = (card.payload.items as CardItem[] | undefined) ?? (pi ? itemsOfStatements(normalizeIntent(StoredIntent.parse({ statements: pi.statements, readiness: pi.readiness, reason: pi.reason })).statements) : itemsOfScope(d.scope));
  const { final } = applyRevisions(items, c.revisions, card.code);
  let start_version: number | null = null;
  const hasStart = b.merged ? (await w.tx.query("select 1 from plan_doc where task_id = $1 and phase = 'start' limit 1", [task.id])).rowCount : 0;
  if (!hasStart) {
    // 第二轮 R1：人在卡上看过的检查项草案先建成检查项（编号按卡上的 C1..），再补规则要求项；confirmContract 写开始档案时一并拍进基线
    await draftChecks(w, task, d.checks);
    await ensureRuleChecks(w, task);
    start_version = (
      await confirmContract(w, deps, task, {
        card, final, revisions: c.revisions, answers: c.answers, line: String(card.payload.line ?? d.summary),
        // 第二轮 R1（L-88）：结构约定随立项卡确认进约定（第二轮前这里漏了 structure，确认后的档案没有落点）
        base: pi ? { worth: pi.worth, cost: pi.cost, lint: pi.lint ?? null, plain: pi.plain, no_explain: pi.no_explain, structure: pi.structure } : null,
        explain: typeof card.payload.explain_path === "string" ? { path: card.payload.explain_path, sha256: null } : null,
        review,
        via: c.via, quote: c.quote,
      })
    ).doc_version;
  }
  return { task_id: task.id, task: taskRef(project.key, task), issue: { iid: iss.iid, url: iss.web_url || null }, start_version };
}

/** 立项卡「先放着」/「不做」：线索 parked / rejected。 */
export async function closeIntake(w: WriteScope, card: CardRow, decision: "shelve" | "reject", reason: string | null): Promise<void> {
  const d = card.payload.draft as Draft | undefined;
  if (!d?.lead_codes.length) return;
  // gix#10018（审核 RV-b2cb251c）：混批立项卡上「先放着 / 不做」只管没决定的线索——已决定做的是人早先拍过的，留在待立项，不跟着搁置或驳回
  await w.tx.query(`update lead set status = $3, withdraw_reason = coalesce($4, withdraw_reason), updated_at = now() where project_id = $1 and code = any($2) and status = 'pending' and not decided`, [
    card.project_id, d.lead_codes, decision === "shelve" ? "parked" : "rejected", reason,
  ]);
}
