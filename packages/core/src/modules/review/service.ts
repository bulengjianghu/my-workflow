import { actorText } from "../../domain/actor.ts";
import { ReviewFinding } from "../../domain/entities.ts";
import type { ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { allocNo } from "../../db/numbering.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { loadTask } from "../evidence/repo.ts";
import { requireLiveReviewSession } from "./session.ts";
import { projectById } from "../task/repo.ts";
import { forgeName, forgeOf } from "../../forge/index.ts";

/** 审核意见：只记事实与结论；未结论的意见挡合入门（G8）。 */

export interface AddInput {
  project: string;
  task: string;
  text: string;
  by_kind: "model" | "human";
  by?: string;
  /** 同一轮审核的意见带同一个 batch（第一条返回的 batch）；不给 = 新开一轮 */
  batch?: string;
  /** 审核者执行端（自报，如 codex / claude_code）；审核者会话取调用方身份 agent:<sessionId>，不再由入参自报。 */
  reviewer_executor?: string;
  /** 新开审核轮次时保存的审核提示词与原始输出。 */
  prompt?: string;
  raw_output?: string;
}

/** MCP 没带 sessionId 时的兜底身份（server/auth.ts MCP_FALLBACK_ACTOR），不能当审核者会话。 */
const ANONYMOUS = "anonymous";

/**
 * 审核者会话（gix#10006；精简改造 B2 去掉专用令牌）：会话号一律取调用方身份（入参 sessionId → actor agent:<id>）。
 * 会话号等于本任务正在审的 review_run.session_id（GIX 随提示词下发）→ 意见归到那次审核（identity_verified = 关联上 GIX 拉起的审核，
 * 批次记 review_run_id），提示词 / 执行端取服务端记录；会话号是 GIX 分配的、但不是这个任务的或那次审核已结束 → 拒（F4，不退回自报）；
 * 其他会话号是自报的，只算「已登记」。
 */
export function reviewerSessionOf(ctx: ToolCtx): string {
  if (ctx.actor.kind !== "agent" || !ctx.actor.id || ctx.actor.id === ANONYMOUS)
    throw new GixError("bad_input", "模型审核要带审核者自己的会话号", "审核者调用 review_finding_add 时带 sessionId（审核者自己的会话号，不是执行者的）");
  return ctx.actor.id;
}

export async function addFinding(ctx: ToolCtx, i: AddInput) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.add", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const round = await w.tx.query(`select id, session_id from round where task_id = $1 order by (ended_at is null) desc, n desc limit 1`, [task.id]);
    // 按审核会话号关联到本任务正在审的那一次（B2：不再要求专用令牌）；GIX 分配的会话号串任务 / 审完迟到 → 拒（F4）
    const sid = ctx.actor.kind === "agent" ? ctx.actor.id : "";
    const launched = await requireLiveReviewSession(w.tx, sid, task.id, task.code);
    if (launched && i.by_kind !== "model") throw new GixError("bad_input", "GIX 拉起的审核者只记模型审核意见", "by_kind 填 model");
    let batch = i.batch;
    if (batch) {
      // 追加：锁住这一轮，只许同一审核者、同一种意见、还没收尾时追加（否则意见和原话对不上）
      const b = await w.tx.query("select id, reviewer_session_id, finalized_at, review_run_id from review_batch where task_id = $1 and id = $2 for update", [task.id, batch]);
      if (!b.rows[0]) throw new GixError("bad_input", `批次 ${batch} 不是这个任务的审核意见批次`, "batch 填同一轮第一条意见返回的 batch；新开一轮不填");
      if (i.reviewer_executor || i.prompt || i.raw_output)
        throw new GixError("bad_input", "同一审核轮次的上下文只在第一条意见保存", "后续意见只传 batch 和 text；新一轮不传 batch");
      if (b.rows[0].finalized_at) throw new GixError("conflict", "这一轮已经收尾（补过原话），不能再追加意见", "新意见另开一轮：不带 batch");
      const owner = b.rows[0].reviewer_session_id as string | null;
      if (owner ? i.by_kind !== "model" || reviewerSessionOf(ctx) !== owner : i.by_kind !== "human")
        throw new GixError("forbidden", owner ? "只有这一轮的审核者本人能追加模型意见" : "这一轮是人工意见，不能追加模型意见", "带你自己的 sessionId；自己的意见另开一轮");
      if ((b.rows[0].review_run_id ?? null) !== (launched?.id ?? null))
        throw new GixError("forbidden", "这一轮和你的审核会话不是同一次审核", "带这次审核第一条意见返回的 batch；新开一轮不带 batch");
    } else {
      const model = i.by_kind === "model";
      const reviewerSession = model ? reviewerSessionOf(ctx) : null;
      const prompt = launched?.prompt ?? i.prompt;
      const reviewerExecutor = launched?.reviewer ?? i.reviewer_executor;
      // GIX 拉起的审核结束后由 GIX 补完整原话；审核者中途给的不算收尾（否则后面的意见追加不进来）
      const rawOutput = launched ? undefined : i.raw_output;
      if (model && (!reviewerExecutor || !prompt))
        throw new GixError("bad_input", "模型审核必须记录审核者执行端和提示词", "新建模型审核轮次时带 reviewer_executor、prompt（和 sessionId）；原始输出可同时带 raw_output（有就存，没有不挡门）");
      const identityVerified = !!launched;
      // 审核者会话号与本任务任何一段执行的会话号相同 → 同会话审核（只标注，不拒）
      const same = reviewerSession
        ? await w.tx.query("select 1 from round where task_id = $1 and session_id = $2 limit 1", [task.id, reviewerSession])
        : { rows: [] };
      const sameAsExecutor = same.rows.length > 0;
      const b = await w.tx.query(
        `insert into review_batch(task_id, round_id, reviewer_session_id, reviewer_executor, prompt, raw_output, same_as_executor, identity_verified, finalized_at, finalized_by, audit_protocol, created_by, created_at, review_run_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12,$13) returning id`,
        [task.id, round.rows[0]?.id ?? null, reviewerSession, reviewerExecutor ?? null, prompt ?? null, rawOutput ?? null, sameAsExecutor, identityVerified, rawOutput ? ctx.deps.now().toISOString() : null, rawOutput ? actorText(ctx.actor) : null, actorText(ctx.actor), ctx.deps.now().toISOString(), launched?.id ?? null],
      );
      batch = b.rows[0]!.id as string;
    }
    const r = await w.tx.query(`insert into review_finding(task_id, round_id, batch, text, by_kind, by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [
      task.id,
      round.rows[0]?.id ?? null,
      batch,
      i.text,
      i.by_kind,
      i.by ?? actorText(ctx.actor),
      ctx.deps.now().toISOString(),
    ]);
    const f = ReviewFinding.parse(r.rows[0]);
    w.emit({ action: "review.add", projectId: project.id, subjectType: "review_finding", subjectId: f.id, payload: { task: task.code, by_kind: f.by_kind, by: f.by, batch } });
    return f;
  });
}

/**
 * 收尾：把审核者的完整原始输出补进批次（只一次）。审核者自己在会话里拿不到 `codex exec -o` 写出的文件，
 * 所以由执行者（或 GIX 的 review_run）在审核进程结束后补；服务端记下收尾人（finalized_by），审阅页看得到是谁补的。
 */
export async function finalizeBatch(ctx: ToolCtx, i: { project: string; task: string; batch: string; raw_output: string }) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.finalize", projectId: project.id, requestId: ctx.requestId }, async (w) => finalizeInTx(w, project.id, task, i.batch, i.raw_output, ctx.deps.now()));
}

export async function finalizeInTx(w: WriteScope, projectId: string, task: { id: string; code: string }, batch: string, rawOutput: string, now: Date) {
  const b = await w.tx.query("select * from review_batch where task_id = $1 and id = $2", [task.id, batch]);
  if (!b.rows[0]) throw notFound(`审核批次 ${batch}`, "batch 填 review_finding_add 返回的 batch");
  if (!b.rows[0].reviewer_session_id) throw new GixError("bad_input", "只有模型审核批次可以补原始输出", "使用模型审核首条意见返回的 batch");
  const r = await w.tx.query(
    "update review_batch set raw_output = $3, finalized_at = $4, finalized_by = $5 where task_id = $1 and id = $2 and finalized_at is null returning *",
    [task.id, batch, rawOutput, now.toISOString(), actorText(w.actor)],
  );
  if (!r.rows[0]) throw new GixError("conflict", "该审核批次已经收尾，不能覆盖原始输出", "原始输出只允许补一次");
  w.emit({ action: "review.finalize", projectId, subjectType: "review_batch", subjectId: batch, payload: { task: task.code, by: actorText(w.actor) } });
  return r.rows[0];
}

export async function getBatch(ctx: ToolCtx, i: { project: string; task: string; batch: string }) {
  const { task } = await loadTask(ctx.deps.db, i.project, i.task);
  const r = await ctx.deps.db.query("select id, reviewer_session_id, reviewer_executor, prompt, raw_output, same_as_executor, identity_verified, finalized_at, finalized_by, audit_protocol, protocol_note, created_at from review_batch where task_id = $1 and id = $2", [task.id, i.batch]);
  if (!r.rows[0]) throw notFound(`审核批次 ${i.batch}`, "batch 填 review_finding_add 返回的 batch");
  return r.rows[0];
}

export interface ConcludeInput {
  project: string;
  finding: string;
  conclusion: "fixed" | "wont_fix" | "out_of_scope";
  detail?: string;
  fix_commit?: string;
  lead?: string;
}

export async function concludeFinding(ctx: ToolCtx, i: ConcludeInput) {
  if (i.conclusion === "fixed" && !i.fix_commit) throw new GixError("bad_input", "「已改」要给改它的提交", "fix_commit = 提交号");
  if (i.conclusion === "wont_fix" && !i.detail) throw new GixError("bad_input", "「不改」要写理由", "detail = 为什么不改");
  const r0 = await ctx.deps.db.query(`select f.*, t.project_id, t.code as task_code from review_finding f join task t on t.id = f.task_id join project p on p.id = t.project_id where p.key = $1 and f.id::text like $2`, [
    i.project,
    `${i.finding.toLowerCase().replace(/^f-/, "")}%`,
  ]);
  if (r0.rows.length !== 1) throw notFound(`审核意见 ${i.finding}`, "用 review_finding_add 返回的 id（或其前 8 位）");
  const row = r0.rows[0];
  // 第二轮 R4（L-90）：结论下错了，合入前可以改一次（撤回的意见、合入后、改过一次的不能再改）
  let change: { from: string } | null = null;
  if (row.conclusion !== "open") {
    if (row.conclusion === "withdrawn") throw new GixError("conflict", "审核意见已撤回", "撤回的意见不用下结论");
    const merged = await ctx.deps.db.query("select 1 from task_mr where task_id = $1 and state = 'merged' limit 1", [row.task_id]);
    if (merged.rows[0]) throw new GixError("conflict", `审核意见已有结论（${row.conclusion}），任务已合入`, "合入后结论不能再改");
    const changed = await ctx.deps.db.query("select 1 from event where action = 'review.conclude' and subject_type = 'review_finding' and subject_id = $1 and payload->>'changed_from' is not null limit 1", [row.id]);
    if (changed.rows[0]) throw new GixError("conflict", `审核意见的结论已改过一次（现在是 ${row.conclusion}）`, "结论只能改一次；还要改请人在审阅页处理");
    change = { from: row.conclusion as string };
  }
  // 第二轮 R4（L-90）：「已改」的提交要在这个任务的合入请求上找得到，存完整提交号
  const fix = i.conclusion === "fixed" ? await resolveFixCommit(ctx, row, i.fix_commit!) : null;
  const i2 = fix ? { ...i, fix_commit: fix } : i;
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.conclude", projectId: row.project_id, requestId: ctx.requestId }, (w) => concludeInTx(w, row, i2, ctx.deps.now(), change));
}

/**
 * 第二轮 R4（L-90）：fix_commit 要是真提交，且在这个任务的合入请求上（是合入请求的头提交，或托管端说这个提交属于它）。
 * 任务还没有合入请求时只核提交在不在。返回完整提交号。托管端不通报 port_error（过一会重试）。
 */
async function resolveFixCommit(ctx: ToolCtx, row: { task_id: string; project_id: string; task_code: string }, ref: string): Promise<string> {
  const want = ref.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(want)) throw new GixError("bad_input", `fix_commit「${ref}」不是提交号`, "填改它的那个提交的提交号（7–40 位十六进制，git rev-parse HEAD 拿到的）");
  const mrs = (await ctx.deps.db.query<{ mr_iid: number; head_sha: string | null }>("select mr_iid, head_sha from task_mr where task_id = $1", [row.task_id])).rows;
  // 就是合入请求现在的头提交（最常见）：不用问托管端
  const head = mrs.find((m) => m.head_sha?.toLowerCase().startsWith(want.toLowerCase()))?.head_sha;
  if (head) return head.toLowerCase();
  const project = await projectById(ctx.deps.db, row.project_id);
  const forge = forgeOf(ctx.deps, project);
  const c = await forge.getCommit(project.gitlab_path, want.toLowerCase());
  if (!c) throw new GixError("bad_input", `fix_commit ${want} 在${forgeName(project)}上找不到`, "先把改动推到合入请求的分支上，再用推上去的提交号下结论");
  const sha = c.id.toLowerCase();
  if (!mrs.length) return sha;
  const on = new Set((await forge.listMrsForCommit(project.gitlab_path, sha)).map((m) => m.iid));
  if (mrs.some((m) => on.has(m.mr_iid))) return sha;
  throw new GixError("bad_input", `fix_commit ${sha.slice(0, 8)} 不在 ${row.task_code} 的合入请求（${mrs.map((m) => `!${m.mr_iid}`).join("、")}）上`, "填这个任务合入请求分支上的那个提交；提交在别的分支上就先合过来再下结论");
}

/** 下结论（写事务内）：范围外没给线索号时自动录一条线索（W2-D7）。round_report 汇报带结论时也走这里（W3-D10）。 */
export async function concludeInTx(
  w: WriteScope,
  row: { id: string; project_id: string; task_code: string; text: string },
  i: Pick<ConcludeInput, "conclusion" | "detail" | "fix_commit" | "lead">,
  now: Date,
  change: { from: string } | null = null,
) {
  {
    let leadId: string | null = null;
    let leadCode: string | null = null;
    if (i.conclusion === "out_of_scope") {
      if (i.lead) {
        const l = await w.tx.query(`select id, code from lead where project_id = $1 and code = $2`, [row.project_id, i.lead]);
        if (!l.rows[0]) throw notFound(`线索 ${i.lead}`, "先 lead_record 录线索，或不给 lead 由 GIX 自动录一条");
        [leadId, leadCode] = [l.rows[0].id, l.rows[0].code];
      } else {
        // 范围外 → 自动录成线索（原文 + 来源 = 合入请求审核），决策 W2-D7
        const { no, code } = await allocNo(w.tx, row.project_id, "L");
        const l = await w.tx.query(
          `insert into lead(project_id, no, code, kind, text, source_type, source_ref, recorder) values ($1,$2,$3,'requirement',$4,'mr_review',$5,$6) returning id`,
          [row.project_id, no, code, row.text + (i.detail ? `\n\n（审核结论：${i.detail}）` : ""), `${row.task_code} 审核意见 ${row.id}`, actorText(w.actor)],
        );
        [leadId, leadCode] = [l.rows[0].id, code];
        w.emit({ action: "lead.record", projectId: row.project_id, subjectType: "lead", subjectId: leadId!, payload: { code, source_type: "mr_review", from_finding: row.id } });
      }
    }
    const r = await w.tx.query(
      `update review_finding set conclusion = $2, conclusion_detail = $3, fix_commit = $4, lead_id = $5, concluded_at = $6 where id = $1 returning *`,
      [row.id, i.conclusion, i.detail ?? null, i.fix_commit ?? null, leadId, now.toISOString()],
    );
    const f = ReviewFinding.parse(r.rows[0]);
    w.emit({ action: "review.conclude", projectId: row.project_id, subjectType: "review_finding", subjectId: f.id, payload: { task: row.task_code, conclusion: f.conclusion, lead: leadCode, ...(change ? { changed_from: change.from } : {}) } });
    return { ...f, lead_code: leadCode };
  }
}

export interface ReportFinding {
  text: string;
  by_kind: "model" | "human";
  by: string;
  conclusion: "open" | "fixed" | "wont_fix" | "out_of_scope";
  detail?: string;
  fix_commit?: string;
  lead?: string;
}

export function checkConclusion(f: Pick<ReportFinding, "conclusion" | "fix_commit" | "detail">): void {
  if (f.conclusion === "fixed" && !f.fix_commit) throw new GixError("bad_input", "「已改」要给改它的提交", "fix_commit = 提交号");
  if (f.conclusion === "wont_fix" && !f.detail) throw new GixError("bad_input", "「不改」要写理由", "detail = 为什么不改");
}

/**
 * 汇报里的审核意见落表（W3-D10）：同任务同原文已有的不重复记；有结论且原来未结论的补结论；返回各条 id 与结论。
 */
export async function recordReportFindings(w: WriteScope, task: { id: string; project_id: string; code: string }, roundId: string, list: ReportFinding[], now: Date) {
  const out: Array<{ id: string; text: string; conclusion: string; lead: string | null; existed: boolean }> = [];
  let batch: string | null = null;
  for (const f of list) {
    checkConclusion(f);
    const ex = await w.tx.query(`select * from review_finding where task_id = $1 and text = $2 order by created_at limit 1`, [task.id, f.text]);
    let row = ex.rows[0] ? ReviewFinding.parse(ex.rows[0]) : null;
    const existed = !!row;
    if (!row) {
      // 新的模型审核意见只能由审核者本人 review_finding_add；已有意见（含模型的）照常可在汇报里补结论
      if (f.by_kind === "model")
        throw new GixError("bad_input", `round_report 不能代录新的模型审核意见：${f.text.slice(0, 60)}`, "由审核者本人调用 review_finding_add；round_report 只收人工意见，以及已有意见（原文一致）的结论");
      if (!batch) batch = (await w.tx.query(`insert into review_batch(task_id, round_id, created_by, created_at) values ($1,$2,$3,$4) returning id`, [task.id, roundId, actorText(w.actor), now.toISOString()])).rows[0]!.id as string;
      const r = await w.tx.query(`insert into review_finding(task_id, round_id, batch, text, by_kind, by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [task.id, roundId, batch, f.text, f.by_kind, f.by, now.toISOString()]);
      row = ReviewFinding.parse(r.rows[0]);
      w.emit({ action: "review.add", projectId: task.project_id, subjectType: "review_finding", subjectId: row.id, payload: { task: task.code, by_kind: row.by_kind, by: row.by, via: "round_report" } });
    }
    let lead: string | null = null;
    if (f.conclusion !== "open" && row.conclusion === "open") {
      const c = await concludeInTx(w, { id: row.id, project_id: task.project_id, task_code: task.code, text: row.text }, { ...f, conclusion: f.conclusion }, now);
      row = c;
      lead = c.lead_code;
    }
    out.push({ id: row.id, text: row.text, conclusion: row.conclusion, lead, existed });
  }
  return out;
}

export async function openFindings(q: Queryable, taskId: string) {
  const r = await q.query(`select * from review_finding where task_id = $1 and conclusion = 'open' order by created_at`, [taskId]);
  return r.rows.map((x) => ReviewFinding.parse(x));
}
