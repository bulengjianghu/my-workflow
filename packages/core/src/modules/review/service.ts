import { actorText } from "../../domain/actor.ts";
import { ReviewFinding } from "../../domain/entities.ts";
import type { ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { allocNo } from "../../db/numbering.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { loadTask } from "../evidence/repo.ts";

/** 审核意见：只记事实与结论；未结论的意见挡合入门（G8）。 */

export interface AddInput {
  project: string;
  task: string;
  text: string;
  by_kind: "model" | "human";
  by?: string;
  /** 同一轮审核的意见带同一个 batch（第一条返回的 batch）；不给 = 新开一轮 */
  batch?: string;
  /** 审核者自身会话；与当前执行段相同时记录为同会话审核。 */
  reviewer_session_id?: string;
  reviewer_executor?: string;
  /** 新开审核轮次时保存的审核提示词与原始输出。 */
  prompt?: string;
  raw_output?: string;
}

async function verifyReviewer(w: WriteScope, taskId: string, sessionId: string, executor: string) {
  const r = await w.tx.query(
    `select 1 from trail_session s join exec_trail e on e.task_id = s.task_id and e.session_id = s.session_id
      where s.task_id = $1 and s.session_id = $2 and e.executor = $3 limit 1`,
    [taskId, sessionId, executor],
  );
  return r.rows.length > 0;
}

export async function addFinding(ctx: ToolCtx, i: AddInput) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.add", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const round = await w.tx.query(`select id, session_id from round where task_id = $1 order by (ended_at is null) desc, n desc limit 1`, [task.id]);
    let batch = i.batch;
    if (batch) {
      const b = await w.tx.query("select id from review_batch where task_id = $1 and id = $2", [task.id, batch]);
      if (!b.rows[0]) throw new GixError("bad_input", `批次 ${batch} 不是这个任务的审核意见批次`, "batch 填同一轮第一条意见返回的 batch；新开一轮不填");
      if (i.reviewer_session_id || i.reviewer_executor || i.prompt || i.raw_output)
        throw new GixError("bad_input", "同一审核轮次的上下文只在第一条意见保存", "后续意见只传 batch 和 text；新一轮不传 batch");
    } else {
      if (i.by_kind === "model" && (!i.reviewer_session_id || !i.reviewer_executor || !i.prompt))
        throw new GixError("bad_input", "模型审核必须记录审核者会话、执行端和提示词", "新建模型审核轮次时带 reviewer_session_id、reviewer_executor、prompt；审核完成后用 review_batch_finalize 补完整原始输出");
      const identityVerified = i.by_kind === "model" ? await verifyReviewer(w, task.id, i.reviewer_session_id!, i.reviewer_executor!) : false;
      const same = i.reviewer_session_id
        ? await w.tx.query("select 1 from round where task_id = $1 and session_id = $2 limit 1", [task.id, i.reviewer_session_id])
        : { rows: [] };
      const sameAsExecutor = same.rows.length > 0;
      const b = await w.tx.query(
        `insert into review_batch(task_id, round_id, reviewer_session_id, reviewer_executor, prompt, raw_output, same_as_executor, identity_verified, finalized_at, audit_protocol, created_by, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11) returning id`,
        [task.id, round.rows[0]?.id ?? null, i.reviewer_session_id ?? null, i.reviewer_executor ?? null, i.prompt ?? null, i.raw_output ?? null, sameAsExecutor, identityVerified, i.raw_output ? ctx.deps.now().toISOString() : null, actorText(ctx.actor), ctx.deps.now().toISOString()],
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

export async function finalizeBatch(ctx: ToolCtx, i: { project: string; task: string; batch: string; raw_output: string }) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.finalize", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const b = await w.tx.query("select * from review_batch where task_id = $1 and id = $2", [task.id, i.batch]);
    if (!b.rows[0]) throw notFound(`审核批次 ${i.batch}`, "batch 填 review_finding_add 返回的 batch");
    if (!b.rows[0].reviewer_session_id || !b.rows[0].reviewer_executor) throw new GixError("bad_input", "只有模型审核批次可以补原始输出", "使用模型审核首条意见返回的 batch");
    const identityVerified = await verifyReviewer(w, task.id, b.rows[0].reviewer_session_id, b.rows[0].reviewer_executor);
    const r = await w.tx.query("update review_batch set raw_output = $3, identity_verified = $4, finalized_at = $5 where task_id = $1 and id = $2 and finalized_at is null returning *", [task.id, i.batch, i.raw_output, identityVerified, ctx.deps.now().toISOString()]);
    if (!r.rows[0]) throw new GixError("conflict", "该审核批次已经收尾，不能覆盖原始输出", "原始输出只允许补一次");
    w.emit({ action: "review.finalize", projectId: project.id, subjectType: "review_batch", subjectId: i.batch, payload: { task: task.code } });
    return r.rows[0];
  });
}

export async function getBatch(ctx: ToolCtx, i: { project: string; task: string; batch: string }) {
  const { task } = await loadTask(ctx.deps.db, i.project, i.task);
  const r = await ctx.deps.db.query("select id, reviewer_session_id, reviewer_executor, prompt, raw_output, same_as_executor, identity_verified, finalized_at, created_at from review_batch where task_id = $1 and id = $2", [task.id, i.batch]);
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
  if (row.conclusion !== "open") throw new GixError("conflict", `审核意见已有结论（${row.conclusion}）`, "不重复下结论");
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.conclude", projectId: row.project_id, requestId: ctx.requestId }, (w) => concludeInTx(w, row, i, ctx.deps.now()));
}

/** 下结论（写事务内）：范围外没给线索号时自动录一条线索（W2-D7）。round_report 汇报带结论时也走这里（W3-D10）。 */
export async function concludeInTx(
  w: WriteScope,
  row: { id: string; project_id: string; task_code: string; text: string },
  i: Pick<ConcludeInput, "conclusion" | "detail" | "fix_commit" | "lead">,
  now: Date,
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
    w.emit({ action: "review.conclude", projectId: row.project_id, subjectType: "review_finding", subjectId: f.id, payload: { task: row.task_code, conclusion: f.conclusion, lead: leadCode } });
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
