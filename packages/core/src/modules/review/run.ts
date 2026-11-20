import path from "node:path";
import type { ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import type { Project, Task } from "../../domain/entities.ts";
import type { ReviewRunStatus } from "../../domain/enums.ts";
import type { ReviewerKind, ReviewerRecord } from "../../ports/reviewer.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { archiveRaw } from "../evidence/archive.ts";
import { loadTask } from "../evidence/repo.ts";
import { resolveMrHead } from "../gate/head.ts";
import { lockTask } from "../task/repo.ts";
import { latestTaskMr } from "../verdict/service.ts";
import { finalizeInTx } from "./service.ts";
import { requireLiveReviewSession } from "./session.ts";
import { startContractOf } from "../plan/contract.ts";
import { latestStartDoc } from "../plan/start.ts";
import { hardOf } from "../task/hard.ts";
import { BY_LABEL, focusLines, planText, reviewerOptions, roundOf, type ConfiguredReview, type ReviewBy } from "./plan.ts";
import { stableJson } from "../evidence/hash.ts";

/**
 * gix#10006 / L-25：GIX 自己拉起交叉审核。
 * 执行者（或人）调 review_run → GIX 判执行者是哪种模型、选不同的审核者 → 在合入请求头提交的临时只读副本里无界面拉起 →
 * 审核者经 gix3 MCP 带 GIX 发的会话号自己记意见 → 结束后 GIX 归档原话、给这一轮补原始输出 → 到建议轮数只提示（over_limit），不出卡、不转等人，后续动作看没结论的意见。
 *
 * 精简改造 B2：不再发审核者专用令牌证明身份。意见归到哪次审核，按 GIX 随提示词下发的审核会话号（review-<run 前 8 位>，
 * 即 review_run.session_id）关联：审核者调用带 sessionId = 它，GIX 就把意见挂到那次正在审的 review_run。
 * 轮数上限（2 + 人放行次数）只作提示，不拦再审。
 */

export const REVIEW_RUN_ACTOR: Actor = { kind: "system", id: "review-run" };
export const MAX_REVIEW_ROUNDS = 2;

/** 本任务交叉审核建议轮数 = 2（gix#10016 起：开工约定里配了审法就是配的轮数）+ 人放行次数（gix#10010 / L-35） */
export async function roundLimit(q: Queryable, taskId: string, planRounds?: number | null): Promise<number> {
  const r = await q.query<{ n: number }>("select count(*)::int as n from review_allowance where task_id = $1", [taskId]);
  return (planRounds ?? MAX_REVIEW_ROUNDS) + (r.rows[0]?.n ?? 0);
}
export const reviewRunCode = (id: string): string => `RV-${id.slice(0, 8)}`;

/** 执行者种类 → 默认审核者（L-25：Claude 执行→Codex，Codex 执行→Opus，GLM 执行→Codex）；项目 review_defaults 可覆盖 */
export const DEFAULT_REVIEWERS: Record<ReviewerKind, ReviewerKind> = { claude: "codex", codex: "claude", glm: "codex" };

const inflight = new Map<string, Promise<void>>();

export interface ReviewRunRow {
  id: string;
  project_id: string;
  task_id: string;
  n: number | null;
  reviewer: ReviewerKind;
  executor_family: ReviewerKind | null;
  session_id: string;
  mr_iid: number | null;
  commit_sha: string;
  prompt: string;
  status: ReviewRunStatus;
  exit_code: number | null;
  timed_out: boolean;
  raw_ref: string | null;
  raw_sha256: string | null;
  error: string | null;
  findings: number | null;
  card_id: string | null;
  requested_by: string;
  created_at: string;
  finished_at: string | null;
  waived_by: string | null;
  waive_reason: string | null;
  waived_at: string | null;
  /** gix#10016：谁配的这一轮（旧记录为 null = 按今天的规则）、模型、推理强度、当时计划审几轮 */
  configured_by: ReviewBy | null;
  model: string | null;
  effort: string | null;
  plan_rounds: number | null;
}

/** 执行端 + 模型 → 模型种类；认不出返回 null */
export function familyOf(executor: string | null | undefined, model: string | null | undefined): ReviewerKind | null {
  if (model && /glm/i.test(model)) return "glm";
  if (executor === "codex" || (model && /^(gpt|o\d|codex)/i.test(model))) return "codex";
  if (executor === "claude_code" || (model && /claude|opus|sonnet|haiku|fable/i.test(model))) return "claude";
  return null;
}

/** gix#10013：MCP 客户端自报的名字 → 执行端（claude-code/… → claude_code，codex…/… → codex）；认不出返回 null */
export function clientExecutor(client: string | null | undefined): string | null {
  const name = client?.trim().split(/[\s/]/)[0]?.toLowerCase() ?? "";
  if (name === "claude-code") return "claude_code";
  if (name.startsWith("codex")) return "codex";
  return null;
}

/**
 * 执行者是哪种模型，依次看（取第一个认得出的）：
 * 1 调用方会话的执行记录 → 2 调用方会话领任务时记下的执行端（MCP 客户端自报的名字，gix#10013）→
 * 3 本任务最近一条执行记录 → 4 本任务最近一次领取记下的执行端（GIX 拉起的审核会话除外）。
 * 执行记录要等 Claude Code 停下来（Stop / SessionEnd 钩子）才报，长回合的会话调审核时常常还没有；领取一定先于审核。
 */
export interface ExecutorGuess {
  family: ReviewerKind | null;
  /** 依据只有客户端名字时，同一个客户端还可能跑的别的种类（Claude Code 也能接 GLM 后端，见 docs/决策.md RV-D7）；审核者不许选其中任何一种 */
  maybe: ReviewerKind[];
  source: string;
}

/** 客户端名字判出的种类，及同一客户端还可能跑的种类 */
function fromClient(client: string): { family: ReviewerKind | null; maybe: ReviewerKind[] } {
  const family = familyOf(clientExecutor(client), null);
  return { family, maybe: family === "claude" ? ["glm"] : [] };
}

export async function executorFamily(q: Queryable, taskId: string, callerSession: string | null): Promise<ExecutorGuess> {
  const missing: string[] = [];
  const trail = async (session: string | null) => {
    const r = session
      ? await q.query(`select executor, model, session_id from exec_trail where task_id = $1 and session_id = $2 order by updated_at desc limit 1`, [taskId, session])
      : await q.query(
          `select executor, model, session_id from exec_trail e where task_id = $1 and not exists (select 1 from review_run v where v.session_id = e.session_id)
            order by updated_at desc limit 1`,
          [taskId],
        );
    return r.rows[0] as { executor: string | null; model: string | null; session_id: string } | undefined;
  };
  /** 领取记录里的执行端：取最近一条认得出的（认不出的名字不遮蔽先前认得出的，审核第 2 轮意见）；都认不出时给最近一条供报错 */
  const claimed = async (session: string | null) => {
    const r = await q.query<{ client: string; actor: string }>(
      `select payload->>'client' as client, actor from event e where action in ('round.claim', 'round.client') and payload->>'task_id' = $1 and payload->>'client' is not null
         and ($2::text is null or actor = $2) and not exists (select 1 from review_run v where 'agent:' || v.session_id = e.actor)
       order by id desc limit 50`,
      [taskId, session ? `agent:${session}` : null],
    );
    return r.rows.find((x) => clientExecutor(x.client)) ?? r.rows[0];
  };
  if (callerSession) {
    const t = await trail(callerSession);
    const f = t ? familyOf(t.executor, t.model) : null;
    if (f) return { family: f, maybe: [], source: `调用方会话 ${callerSession} 的执行记录` };
    missing.push(t ? `调用方会话的执行记录认不出（${t.executor ?? "?"} / ${t.model ?? "?"}）` : "调用方会话没有执行记录");
    const c = await claimed(callerSession);
    const cf = c ? fromClient(c.client) : null;
    if (cf?.family) return { ...cf, source: `调用方会话 ${callerSession} 领任务时的执行端（${c!.client}）` };
    missing.push(c ? `领任务时的执行端认不出（${c.client}）` : "调用方会话领任务时没记下执行端");
  }
  const t = await trail(null);
  const f = t ? familyOf(t.executor, t.model) : null;
  if (f) return { family: f, maybe: [], source: `本任务最近的执行记录（会话 ${t!.session_id}）` };
  missing.push(t ? `本任务最近的执行记录认不出（${t.executor ?? "?"} / ${t.model ?? "?"}）` : "本任务没有执行记录");
  const c = await claimed(null);
  const cf = c ? fromClient(c.client) : null;
  if (cf?.family) return { ...cf, source: `本任务最近一次领取时的执行端（${c!.actor}，${c!.client}）` };
  missing.push(c ? `本任务最近一次领取的执行端认不出（${c.client}）` : "本任务领取时都没记下执行端（不是经 MCP 领的，或客户端没自报名字）");
  return { family: null, maybe: [], source: missing.join("；") };
}

async function previousFindings(q: Queryable, taskId: string): Promise<string> {
  const r = await q.query(
    `select f.text, f.conclusion, f.conclusion_detail, f.fix_commit from review_finding f join review_batch b on b.id = f.batch
      join review_run v on v.id = b.review_run_id where f.task_id = $1 and v.task_id = $1 and v.status = 'done' order by f.created_at`,
    [taskId],
  );
  return r.rows
    .map((f, i) => `${i + 1}. ${f.text}\n   执行者结论：${f.conclusion}${f.fix_commit ? `（提交 ${f.fix_commit}）` : ""}${f.conclusion_detail ? `；${f.conclusion_detail}` : ""}`)
    .join("\n");
}

export function buildPrompt(o: { project: Project; task: Task; n: number; sessionId: string; mrIid: number; commit: string; previous: string; max?: number; focus?: string[] }): string {
  const ref = `${o.project.key}${o.task.code.startsWith("#") ? o.task.code : `#${o.task.code}`}`;
  return [
    `你是 GIX 拉起的交叉审核者（第 ${o.n} 轮，建议 ${o.max ?? MAX_REVIEW_ROUNDS} 轮内收敛）。只读审核：不改任何文件、不提交、不推送。`,
    `任务：${ref}「${o.task.title}」`,
    `审核会话号：${o.sessionId} —— 你每次调用 gix3 工具都必须带 sessionId: "${o.sessionId}"，GIX 据此把你的意见归到这次审核。`,
    `当前目录是合入请求 !${o.mrIid} 头提交 ${o.commit} 的临时副本。改动：git diff ${o.project.default_branch}...HEAD（本机没有这个分支时用 origin/${o.project.default_branch}）。`,
    `方案与检查项：gix3 的 task_get { project: "${o.project.key}", task: "${o.task.code}", detail: "full", sessionId: "${o.sessionId}" }（只读）。`,
    "只报阻塞问题：会导致错误结果、数据丢失、安全问题、违反已写明的契约或约束，或测试证明不了它声称的事。风格、命名、可选优化不报。",
    // gix#10016：这个任务该重点看哪里（人写的提示 + 开工约定里的重点）
    o.focus?.length ? `这个任务重点看：\n${o.focus.join("\n")}` : "",
    `每条阻塞问题调一次 gix3 的 review_finding_add { project: "${o.project.key}", task: "${o.task.code}", text: "[严重度·类别] 现象、位置（文件:行）、怎么复现、建议", by_kind: "model", by: "<你的模型名>", sessionId: "${o.sessionId}" }；第一条返回 batch 后，后面每条都带上这个 batch。`,
    o.previous
      ? `上一轮的意见与执行者结论如下。这一轮只核对：这些问题是否真的解决（结论「不改」的理由是否站得住），以及修复带来的新阻塞问题。\n${o.previous}`
      : "",
    `全部意见记完后，必须调一次 gix3 的 review_done { project: "${o.project.key}", task: "${o.task.code}", findings: <你记了几条>, summary: "<一两句结论>", sessionId: "${o.sessionId}" } 交完成回执；没交回执、或条数和实际记的对不上，这次审核不算审完。`,
    "最后用一段话回复：报了几条、各一句话；没有阻塞问题就回复「没有阻塞问题」。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export interface ReviewRunView {
  run: string;
  run_id: string;
  n: number | null;
  /** 本任务建议轮数（人配的轮数，没配是 2；+ 人放行次数）；只作提示，不拦再审 */
  limit: number;
  /** gix#10016：谁配的（human / project / gix；旧记录 null）、这一轮的模型、推理强度、计划审几轮 */
  configured_by: ReviewBy | null;
  configured_label: string | null;
  model: string | null;
  effort: string | null;
  plan_rounds: number | null;
  /** 这一轮已超出建议轮数（只提示） */
  over_limit: boolean;
  reviewer: ReviewerKind;
  executor_family: ReviewerKind | null;
  session_id: string;
  status: ReviewRunStatus;
  mr_iid: number | null;
  commit: string;
  exit_code: number | null;
  timed_out: boolean;
  findings: number | null;
  open: number;
  batches: string[];
  card: string | null;
  error: string | null;
  /** 人决定这次不审（review_waive）：谁、理由、何时；error 仍是原失败原因 */
  waived: { by: string; reason: string; at: string | null } | null;
  raw_ref: string | null;
  requested_by: string;
  created_at: string;
  finished_at: string | null;
}

async function viewOf(q: Queryable, row: ReviewRunRow): Promise<ReviewRunView> {
  const b = await q.query<{ id: string; open: number }>(
    `select b.id, count(*) filter (where f.conclusion = 'open')::int as open from review_batch b left join review_finding f on f.batch = b.id
      where b.task_id = $1 and b.review_run_id = $2 group by b.id order by min(b.created_at)`,
    [row.task_id, row.id],
  );
  const limit = await roundLimit(q, row.task_id, row.plan_rounds);
  const card = row.card_id ? (await q.query<{ code: string }>("select code from card where id = $1", [row.card_id])).rows[0]?.code ?? null : null;
  return {
    run: reviewRunCode(row.id),
    run_id: row.id,
    n: row.n,
    limit,
    over_limit: (row.n ?? 0) > limit,
    configured_by: row.configured_by ?? null,
    configured_label: row.configured_by ? BY_LABEL[row.configured_by] : null,
    model: row.model ?? null,
    effort: row.effort ?? null,
    plan_rounds: row.plan_rounds ?? null,
    reviewer: row.reviewer,
    executor_family: row.executor_family,
    session_id: row.session_id,
    status: row.status,
    mr_iid: row.mr_iid,
    commit: row.commit_sha,
    exit_code: row.exit_code,
    timed_out: row.timed_out,
    findings: row.findings,
    open: b.rows.reduce((s, x) => s + x.open, 0),
    batches: b.rows.map((x) => x.id),
    card,
    error: row.error,
    waived: row.status === "waived" && row.waived_by ? { by: row.waived_by, reason: row.waive_reason ?? "", at: row.waived_at } : null,
    raw_ref: row.raw_ref,
    requested_by: row.requested_by,
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/** 库里 running、本进程却没在跑（服务重启过）→ 记中断 */
async function reapStale(ctx: ToolCtx, taskId: string): Promise<void> {
  const r = await ctx.deps.db.query<{ id: string }>(`select id from review_run where task_id = $1 and status = 'running'`, [taskId]);
  for (const x of r.rows)
    if (!inflight.has(x.id))
      await ctx.deps.db.query(`update review_run set status = 'aborted', finished_at = $2, error = coalesce(error, '审核中断（GIX 服务重启）：重新调 review_run') where id = $1 and status = 'running'`, [
        x.id,
        ctx.deps.now().toISOString(),
      ]);
}

export interface StartReviewInput {
  project: string;
  task: string;
  reviewer?: ReviewerKind;
  mr_iid?: number;
}

export async function startReview(ctx: ToolCtx, i: StartReviewInput): Promise<ReviewRunView> {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  if (["done", "dropped", "shelved"].includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不再审核");
  if (!project.local_repo_path)
    throw new GixError("bad_input", `项目 ${project.key} 没登记本机仓库`, `人用 gix3.sh project add ${project.key} <gitlab_path> <本机仓库> 登记后再审`);
  const mrIid = i.mr_iid ?? (await latestTaskMr(ctx.deps.db, task.id))?.mr_iid ?? null;
  if (!mrIid) throw new GixError("bad_input", "还没有合入请求，不知道审哪个提交", "先建合入请求并登记（本地托管用 mr_open），再调 review_run");
  if (i.mr_iid !== undefined) {
    // Codex r5 J3：显式给的 MR 必须登记在本任务名下（task_mr），否则会把别的任务的 MR 审核记到本任务、带进本任务的合入门
    const own = await ctx.deps.db.query<{ task_id: string; code: string }>(
      `select tm.task_id, t.code from task_mr tm join task t on t.id = tm.task_id where tm.project_id = $1 and tm.mr_iid = $2`,
      [project.id, i.mr_iid],
    );
    const o = own.rows[0];
    if (!o)
      throw new GixError("bad_input", `合入请求 !${i.mr_iid} 没登记到任何任务，不能当 ${task.code} 的审核对象`, `先用 round_report（带 mr_iid）把 !${i.mr_iid} 登记到 ${task.code}（本地托管用 mr_open），或不带 mr_iid 审本任务最近的合入请求`);
    if (o.task_id !== task.id)
      throw new GixError("bad_input", `合入请求 !${i.mr_iid} 登记在 ${o.code} 名下，不是 ${task.code} 的`, `审 ${task.code} 自己的合入请求：不带 mr_iid（取最近登记的），或改成登记在 ${task.code} 名下的 MR 号`);
  }

  await reapStale(ctx, task.id);
  // gix#10016：按开工约定里的审法审。免审 → 不拉起；要审 → 第 n 轮按第 n 行（超出沿用最后一行）；约定确认过的审法智能体改不了
  const contract = await startContractOf(ctx.deps.db, task.id);
  const cfg: ConfiguredReview | null = contract?.review ?? null;
  if (cfg?.mode === "skip")
    throw new GixError(
      "review_skipped",
      `${task.code} 的开工约定定了免审（${BY_LABEL[cfg.by]}：${planText(cfg)}），合入前不拉起审核者`,
      "合入门不会报审核缺项，放行门写明是开始门定的免审；真要审，先回开始门改审法（start_back，选项带 review）",
    );
  // 审核 RV-1731e6dc 第 4 条：看审法本身是否经人确认 / 授权，不看当前条文版本的确认状态
  const locked = !!contract?.review_locked;
  const n0 = (await ctx.deps.db.query<{ n: number }>(`select count(*)::int as n from review_run where task_id = $1 and status = 'done'`, [task.id])).rows[0]!.n + 1;
  const planned = cfg ? roundOf(cfg, n0) : null;
  if (locked && planned?.reviewer && i.reviewer && i.reviewer !== planned.reviewer)
    throw new GixError(
      "bad_input",
      `开工约定里第 ${n0} 轮配的审核者是 ${planned.reviewer}（${BY_LABEL[cfg!.by]}），不能自己换成 ${i.reviewer}`,
      "不带 reviewer 按约定审；真要换，回开始门改审法（start_back，选项带 review）",
    );
  const callerSession = ctx.actor.kind === "agent" && ctx.actor.id !== "anonymous" ? ctx.actor.id : null;
  const ex = await executorFamily(ctx.deps.db, task.id, callerSession);
  const pd = await ctx.deps.db.query<{ review_defaults: Partial<Record<ReviewerKind, ReviewerKind>> | null }>("select review_defaults from project where id = $1", [project.id]);
  const defaults = { ...DEFAULT_REVIEWERS, ...(pd.rows[0]?.review_defaults ?? {}) };
  // 只凭客户端名字时执行者可能是几种之一（Claude Code 可接 GLM）：默认审核者对这几种不一致就要人 / 智能体指定；审核者不能是其中任何一种
  const possible = ex.family ? [ex.family, ...ex.maybe] : [];
  const amb = ex.maybe.length ? `；只凭客户端名字分不清是 ${possible.join(" 还是 ")}` : "";
  const auto = ex.family ? defaults[ex.family] : null;
  if (!i.reviewer && !planned?.reviewer && auto && possible.some((f) => defaults[f] !== auto))
    throw new GixError(
      "bad_input",
      `执行者可能是 ${possible.join(" / ")}，项目默认审核者对它们不一样（依据：${ex.source}${amb}）`,
      `带 reviewer 指定审核者，不能是 ${possible.join(" / ")}`,
    );
  const reviewer = planned?.reviewer ?? i.reviewer ?? auto;
  if (!reviewer)
    throw new GixError(
      "bad_input",
      `认不出执行者是哪种模型：执行记录和领任务时记下的执行端都没拿到（${ex.source}）`,
      "带 reviewer 指定审核者：codex / claude / glm（不能和执行者同一种）；以后经 MCP 领任务（task_claim）GIX 会记下执行端",
    );
  if (ex.family && possible.includes(reviewer))
    throw new GixError(
      "bad_input",
      `审核者（${reviewer}）和执行者${ex.maybe.length ? "可能" : ""}是同一种模型（依据：${ex.source}${amb}）`,
      planned?.reviewer
        ? `开工约定里第 ${n0} 轮配的就是 ${reviewer}：回开始门把这一轮换成别的种类（start_back，选项带 review）`
        : `换一种：默认 ${defaults[ex.family]}${ex.maybe.length ? `，不能是 ${possible.join(" / ")}` : ""}；交叉审核要求审核者与执行者的会话和模型都不同`,
    );
  // 模型只在这一轮配的审核者就是实际拉起的种类时生效（配的是「默认审核者」时，模型跟不上种类，不带）
  const model = planned?.model && planned.reviewer === reviewer ? planned.model : null;
  const effort = planned?.effort ?? null;
  // 审核 RV-1731e6dc 第 6 条：配的是「默认审核者」时，按实际解析出的那一种核对它设不设得了强度；设不了就明说，不把没生效的强度记成用过
  if (effort && !(reviewerOptions(ctx.deps)[reviewer]?.efforts ?? []).includes(effort))
    throw new GixError(
      "bad_input",
      `开工约定里第 ${n0} 轮配了推理强度「${effort}」，但这一轮实际拉起的是 ${reviewer}，它设不了这个强度`,
      "回开始门改审法（start_back，选项带 review：这一轮写明审核者，或去掉强度）；不要绕开约定审",
    );
  const focus = cfg ? await reviewFocus(ctx.deps.db, task.id, contract!, cfg) : [];

  const head = (await resolveMrHead(ctx.deps, project, mrIid)).sha;
  const now = ctx.deps.now().toISOString();
  const row = await runWrite(ctx.deps.db, ctx.actor, { action: "review.run_start", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    // 锁住任务再查「在审 / 轮数」：并发调用排队，不会同时起同一轮（库里还有「一个任务只一次在审」的唯一约束兜底）
    await lockTask(w.tx, task.id);
    const busy = await w.tx.query<{ id: string }>(`select id from review_run where task_id = $1 and status = 'running' limit 1`, [task.id]);
    if (busy.rows[0]) throw new GixError("review_busy", `${reviewRunCode(busy.rows[0].id)} 还在审`, `等它结束：review_run_status run=${reviewRunCode(busy.rows[0].id)} wait_seconds=…`);
    const done = await w.tx.query<{ n: number }>(`select count(*)::int as n from review_run where task_id = $1 and status = 'done'`, [task.id]);
    const rounds = done.rows[0]!.n;
    // B2：轮数上限只作提示（view.over_limit），不拦；gix#10016：配了审法按配的轮数提示「超出你设的 N 轮」
    const limit = await roundLimit(w.tx, task.id, cfg ? cfg.rounds.length : null);
    const n = rounds + 1;
    if (cfg && n !== n0) throw new GixError("review_busy", "刚有一轮审完，轮次变了", "再调一次 review_run");
    // 审核 RV-1731e6dc 第 7 条：锁住任务后复核约定里的审法（回开始门授权也先锁任务）；读配置到这里之间改过 → 不按旧快照拉起
    const now2 = (await startContractOf(w.tx, task.id))?.review ?? null;
    if (stableJson(now2) !== stableJson(cfg)) throw new GixError("conflict", "开工约定里的审法刚改过", "重新调 review_run，按新的审法审（免审就不用审了）");
    const id = (await w.tx.query<{ id: string }>("select gen_random_uuid() as id")).rows[0]!.id;
    const sessionId = `review-${id.slice(0, 8)}`;
    const prompt = buildPrompt({ project, task, n, sessionId, mrIid, commit: head, previous: n > 1 ? await previousFindings(w.tx, task.id) : "", max: limit, focus });
    const r = await w.tx.query<ReviewRunRow>(
      `insert into review_run(id, project_id, task_id, n, reviewer, executor_family, session_id, mr_iid, commit_sha, prompt, status, requested_by, created_at, configured_by, model, effort, plan_rounds)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'running',$11,$12,$13,$14,$15,$16) returning *`,
      [id, project.id, task.id, n, reviewer, ex.family, sessionId, mrIid, head, prompt, actorText(ctx.actor), now, cfg?.by ?? null, model, effort, cfg ? cfg.rounds.length : null],
    );
    w.emit({
      action: "review.run_start", projectId: project.id, subjectType: "task", subjectId: task.id,
      payload: { task_id: task.id, run: reviewRunCode(id), n, reviewer, executor_family: ex.family, executor_source: ex.source, commit: head, mr_iid: mrIid, configured_by: cfg?.by ?? null, model, effort, plan_rounds: cfg ? cfg.rounds.length : null },
    });
    return r.rows[0]!;
  });

  const p = execute(ctx, project, task, row).finally(() => inflight.delete(row.id));
  inflight.set(row.id, p);
  return viewOf(ctx.deps.db, row);
}

async function execute(ctx0: ToolCtx, project: Project, task: Task, row: ReviewRunRow): Promise<void> {
  const ctx: ToolCtx = { ...ctx0, actor: REVIEW_RUN_ACTOR, requestId: null };
  let rec: ReviewerRecord;
  try {
    rec = await ctx.deps.ports.reviewer.review({
      runId: row.id,
      reviewer: row.reviewer,
      sessionId: row.session_id,
      repoPath: project.local_repo_path!,
      commit: row.commit_sha,
      prompt: row.prompt,
      workRoot: path.join(ctx.deps.config.dataDir, "review"),
      model: row.model,
      effort: row.effort,
    });
  } catch (e) {
    const at = ctx.deps.now().toISOString();
    rec = { started_at: at, finished_at: at, command: [], exit_code: null, timed_out: false, output: "", stdout: "", stderr: "", worktree: { path: "", created: false, removed: true }, env_error: `拉起审核者出错：${(e as Error)?.message ?? String(e)}` };
  }
  try {
    const exited = !rec.env_error && !rec.timed_out && rec.exit_code === 0;
    const raw = rec.output || rec.stdout;
    const arch = archiveRaw(
      ctx.deps.config.dataDir,
      JSON.stringify({ kind: "review-run", run: reviewRunCode(row.id), reviewer: row.reviewer, session_id: row.session_id, commit: row.commit_sha, prompt: row.prompt, ...rec }, null, 2),
    );
    await runWrite(ctx.deps.db, ctx.actor, { action: "review.run", projectId: project.id, requestId: null }, async (w) => {
      // 先锁住这次审核：与审核者的写入（review_finding_add / review_done 也先锁这一行）排队，收尾之后的迟到写入会重读到已结束而被拒
      await w.tx.query("select 1 from review_run where id = $1 for update", [row.id]);
      // 审核者在这次审核里建的批次（按 review_run_id 关联）：GIX 补原话（只补没收尾的）
      const batches = await w.tx.query<{ id: string; finalized_at: string | null }>(`select id, finalized_at from review_batch where task_id = $1 and review_run_id = $2`, [task.id, row.id]);
      for (const b of batches.rows)
        if (!b.finalized_at) await finalizeInTx(w, project.id, task, b.id, raw || "（审核者没有输出）", ctx.deps.now());
      const cnt = await w.tx.query<{ total: number; open: number }>(
        `select count(*)::int as total, count(*) filter (where f.conclusion = 'open')::int as open from review_finding f join review_batch b on b.id = f.batch where b.task_id = $1 and b.review_run_id = $2`,
        [task.id, row.id],
      );
      const { total, open } = cnt.rows[0]!;
      // 退出码 0 只说明进程结束；审完 = 交了完成回执、且回执条数与实际落账一致
      const rc = (await w.tx.query<{ receipt_at: string | null; receipt_findings: number | null }>(`select receipt_at, receipt_findings from review_run where id = $1`, [row.id])).rows[0]!;
      const error = !exited
        ? (rec.env_error ?? (rec.timed_out ? "审核超时，已停止" : `审核者退出码 ${rec.exit_code}`)) + (rec.stderr ? `：${rec.stderr.trim().split("\n").slice(-3).join(" / ")}` : "")
        : !rc.receipt_at
          ? "审核者没交完成回执（review_done），不算审完"
          : rc.receipt_findings !== total
            ? `完成回执说 ${rc.receipt_findings} 条，实际记下 ${total} 条：有意见没落账，不算审完`
            : null;
      const status: ReviewRunStatus = error ? "failed" : "done";
      // 精简改造审核第 2 轮 G12：到建议轮数只作提示（view.over_limit / next 文本），不再出 blocking 发问卡、不让任务转成等人；
      // 后续动作由没结论的意见决定。card_id 不再写，只留给以前出过卡的旧记录展示（不迁移）。
      await w.tx.query(
        `update review_run set status = $2, exit_code = $3, timed_out = $4, raw_ref = $5, raw_sha256 = $6, error = $7, findings = $8, finished_at = $9 where id = $1`,
        [row.id, status, rec.exit_code, rec.timed_out, arch.rawRef, arch.sha256, error ? error.slice(0, 2000) : null, total, ctx.deps.now().toISOString()],
      );
      w.emit({ action: "review.run", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, run: reviewRunCode(row.id), n: row.n, reviewer: row.reviewer, status, findings: total, open, error } });
    });
  } catch (e) {
    await ctx.deps.db
      .query(`update review_run set status = 'aborted', finished_at = $2, error = $3 where id = $1 and status = 'running'`, [row.id, ctx.deps.now().toISOString(), `收尾失败：${(e as Error).message}`.slice(0, 1000)])
      .catch(() => undefined);
  }
}

/** 审核者交完成回执（按审核会话号认出正在审的那一次；只交一次） */
export async function recordReceipt(ctx: ToolCtx, i: { project: string; task: string; findings: number; summary: string }) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  const sid = ctx.actor.kind === "agent" ? ctx.actor.id : "";
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.done", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    // 会话号是 GIX 分配的但不是这个任务的 / 那次审核已结束 → 明确拒（F4）；不是 GIX 分配的 → 不收
    const rr = await requireLiveReviewSession(w.tx, sid, task.id, task.code);
    if (!rr) throw new GixError("forbidden", "只有 GIX 拉起的审核者能交完成回执", "这一步由审核者在审核结束时调，带提示词里给的审核会话号 sessionId");
    const r = await w.tx.query(
      `update review_run set receipt_at = $3, receipt_findings = $4, receipt_summary = $5 where id = $1 and task_id = $2 and status = 'running' and receipt_at is null returning id`,
      [rr.id, task.id, ctx.deps.now().toISOString(), i.findings, i.summary],
    );
    if (!r.rows[0]) throw new GixError("conflict", "这次审核不在进行中、不是这个任务的，或已经交过回执", "回执只交一次");
    w.emit({ action: "review.done", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, run: reviewRunCode(rr.id), findings: i.findings } });
    return { run: reviewRunCode(rr.id), findings: i.findings };
  });
}

/** 审核提示词里的重点：人写的提示 + 开工约定里的难撤回动作（智能体写的 + 按预计改动路径补的）、智能体定的取舍、选定的方向 */
async function reviewFocus(q: Queryable, taskId: string, c: NonNullable<Awaited<ReturnType<typeof startContractOf>>>, cfg: ConfiguredReview): Promise<string[]> {
  const doc = await latestStartDoc(q, taskId);
  const t = await q.query<{ impact_paths: string[] | null }>("select impact_paths from task where id = $1", [taskId]);
  const auto = [...(t.rows[0]?.impact_paths ?? []), ...(doc?.impact_paths ?? [])].flatMap((p) => hardOf(p));
  const hard = [...new Set([...(doc?.intent?.cost?.hard ?? []), ...auto])];
  return focusLines({
    note: cfg.note ?? null,
    hard,
    decided: c.items.filter((x) => x.origin === "ai").map((x) => x.text),
    direction: c.direction.map((d) => `${d.text} → ${d.label}`),
  });
}

export async function awaitReview(runId: string, ms: number): Promise<void> {
  const p = inflight.get(runId);
  if (!p || ms <= 0) return;
  let t: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((r) => (t = setTimeout(r, ms)))]);
  if (t) clearTimeout(t);
}

export async function listReviews(ctx: ToolCtx, i: { project: string; task: string; run?: string; limit?: number }): Promise<ReviewRunView[]> {
  const { task } = await loadTask(ctx.deps.db, i.project, i.task);
  await reapStale(ctx, task.id);
  if (i.run) {
    const s = i.run.trim().replace(/^RV-/i, "").toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(s)) throw new GixError("bad_input", `审核号格式不对：${i.run}`, "审核号形如 RV-1a2b3c4d（review_run 返回）");
    const r = await ctx.deps.db.query<ReviewRunRow>(`select * from review_run where task_id = $1 and id::text like $2`, [task.id, `${s}%`]);
    if (!r.rows[0]) throw notFound(`审核 ${i.run}`, "用 review_run_status（不带 run）列最近几次");
    return [await viewOf(ctx.deps.db, r.rows[0])];
  }
  const r = await ctx.deps.db.query<ReviewRunRow>(`select * from review_run where task_id = $1 order by created_at desc limit $2`, [task.id, i.limit ?? 10]);
  return Promise.all(r.rows.map((x) => viewOf(ctx.deps.db, x)));
}

export async function setReviewDefaults(ctx: ToolCtx, i: { project: string; defaults: Partial<Record<ReviewerKind, ReviewerKind>> }) {
  const p = await ctx.deps.db.query<{ id: string }>("select id from project where key = $1", [i.project]);
  if (!p.rows[0]) throw notFound(`项目 ${i.project}`, "project_list 看已登记项目");
  for (const [ex, rv] of Object.entries(i.defaults))
    if (ex === rv) throw new GixError("bad_input", `${ex} 执行配 ${rv} 审核：同一种模型不算交叉审核`, "审核者要和执行者不同");
  const merged = { ...DEFAULT_REVIEWERS, ...i.defaults };
  await runWrite(ctx.deps.db, ctx.actor, { action: "review.defaults", projectId: p.rows[0].id, requestId: ctx.requestId }, async (w) => {
    await w.tx.query("update project set review_defaults = $2 where id = $1", [p.rows[0]!.id, JSON.stringify(merged)]);
    w.emit({ action: "review.defaults", projectId: p.rows[0]!.id, subjectType: "project", subjectId: p.rows[0]!.id, payload: { defaults: merged } });
  });
  return merged;
}

/**
 * gix#10010 / L-35：人放行本任务再审一轮（轮数上限 +1）。只给人；必填原因；记事件 review.allow。
 * 典型场景：两轮用完后方向改了、代码大改，需要对新代码再做交叉审核。
 */
export async function allowReview(ctx: ToolCtx, i: { project: string; task: string; reason: string }): Promise<{ task: string; limit: number; rounds_done: number; allowances: number }> {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  if (["done", "dropped", "shelved"].includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不再审核");
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.allow", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    await lockTask(w.tx, task.id);
    await w.tx.query("insert into review_allowance(project_id, task_id, reason, granted_by, created_at) values ($1,$2,$3,$4,$5)", [project.id, task.id, i.reason, actorText(ctx.actor), ctx.deps.now().toISOString()]);
    const limit = await roundLimit(w.tx, task.id);
    const done = (await w.tx.query<{ n: number }>("select count(*)::int as n from review_run where task_id = $1 and status = 'done'", [task.id])).rows[0]!.n;
    w.emit({ action: "review.allow", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, reason: i.reason, limit, rounds_done: done } });
    return { task: task.code, limit, rounds_done: done, allowances: limit - MAX_REVIEW_ROUNDS };
  });
}

/**
 * 精简改造 B2：最近一次交叉审核没审成（failed / aborted）时，人可决定这次不审——把那一次记成 waived（留原因），
 * 合入门不再因它出缺项。只给人；原来的失败原因原样保留在 error 里，理由与操作者另存 waive_reason / waived_by（审核第 1 轮 F16）。
 */
export async function waiveReview(ctx: ToolCtx, i: { project: string; task: string; reason: string }): Promise<{ task: string; run: string; was: string }> {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  await reapStale(ctx, task.id);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.waive", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    await lockTask(w.tx, task.id);
    const last = (await w.tx.query<{ id: string; status: string; error: string | null }>("select id, status, error from review_run where task_id = $1 order by created_at desc limit 1", [task.id])).rows[0];
    if (!last) throw notFound(`${task.code} 的交叉审核`, "没拉起过交叉审核，合入门不要求它");
    if (!["failed", "aborted"].includes(last.status))
      throw new GixError("bad_input", `最近一次交叉审核 ${reviewRunCode(last.id)} 是「${last.status}」，不是没审成`, "只有最近一次没审成（failed / aborted）时才能决定不审");
    // F16：原失败原因 error 原样保留；豁免理由、操作者、时间另存，事件里也带原失败原因
    const by = actorText(ctx.actor);
    await w.tx.query("update review_run set status = 'waived', waived_by = $2, waive_reason = $3, waived_at = $4 where id = $1", [last.id, by, i.reason, ctx.deps.now().toISOString()]);
    w.emit({ action: "review.waive", projectId: project.id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, run: reviewRunCode(last.id), was: last.status, reason: i.reason, by, error: last.error } });
    return { task: task.code, run: reviewRunCode(last.id), was: last.status };
  });
}
