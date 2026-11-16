import { actorText } from "../../domain/actor.ts";
import { ReviewFinding } from "../../domain/entities.ts";
import type { ToolCtx } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { allocNo } from "../../db/numbering.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { loadTask } from "../evidence/repo.ts";

/** 审核意见：只记事实与结论；未结论的意见挡合入门（G8）。 */

export interface AddInput {
  project: string;
  task: string;
  text: string;
  by_kind: "model" | "human";
  by?: string;
}

export async function addFinding(ctx: ToolCtx, i: AddInput) {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.add", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const round = await w.tx.query(`select id from round where task_id = $1 order by (ended_at is null) desc, n desc limit 1`, [task.id]);
    const r = await w.tx.query(`insert into review_finding(task_id, round_id, text, by_kind, by) values ($1,$2,$3,$4,$5) returning *`, [
      task.id,
      round.rows[0]?.id ?? null,
      i.text,
      i.by_kind,
      i.by ?? actorText(ctx.actor),
    ]);
    const f = ReviewFinding.parse(r.rows[0]);
    w.emit({ action: "review.add", projectId: project.id, subjectType: "review_finding", subjectId: f.id, payload: { task: task.code, by_kind: f.by_kind, by: f.by } });
    return f;
  });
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
  return runWrite(ctx.deps.db, ctx.actor, { action: "review.conclude", projectId: row.project_id, requestId: ctx.requestId }, async (w) => {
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
          [row.project_id, no, code, row.text + (i.detail ? `\n\n（审核结论：${i.detail}）` : ""), `${row.task_code} 审核意见 ${row.id}`, actorText(ctx.actor)],
        );
        [leadId, leadCode] = [l.rows[0].id, code];
        w.emit({ action: "lead.record", projectId: row.project_id, subjectType: "lead", subjectId: leadId!, payload: { code, source_type: "mr_review", from_finding: row.id } });
      }
    }
    const r = await w.tx.query(
      `update review_finding set conclusion = $2, conclusion_detail = $3, fix_commit = $4, lead_id = $5, concluded_at = $6 where id = $1 returning *`,
      [row.id, i.conclusion, i.detail ?? null, i.fix_commit ?? null, leadId, ctx.deps.now().toISOString()],
    );
    const f = ReviewFinding.parse(r.rows[0]);
    w.emit({ action: "review.conclude", projectId: row.project_id, subjectType: "review_finding", subjectId: f.id, payload: { task: row.task_code, conclusion: f.conclusion, lead: leadCode } });
    return { ...f, lead_code: leadCode };
  });
}

export async function openFindings(q: Queryable, taskId: string) {
  const r = await q.query(`select * from review_finding where task_id = $1 and conclusion = 'open' order by created_at`, [taskId]);
  return r.rows.map((x) => ReviewFinding.parse(x));
}
