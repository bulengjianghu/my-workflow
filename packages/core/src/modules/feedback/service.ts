import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { actorText } from "../../domain/actor.ts";
import { forgeOf } from "../../forge/index.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { reviewPageUrl } from "../gate/gitlab.ts";
import { recordReportFindings } from "../review/service.ts";
import { lockTask, projectById, taskRef, type TaskRow } from "../task/repo.ts";

/**
 * 放行门追问 / 打回 / 校准（开始门与放行门改造 S7、S8；接口约定第 6 条）。
 * 追问锚在具体主张上（检查项 / 方案版本 / 任务模型 / 偏离项 / 文件），智能体回答附证据链接；
 * 打回带理由分类，direction（方向不对）用来校准开始门「信息齐备」的判断。
 */

export const AnchorKind = z.enum(["check", "plan", "intent", "deviation", "file"]);
export const Anchor = z.object({ kind: AnchorKind, ref: z.string().min(1).max(500) });
export type Anchor = z.infer<typeof Anchor>;

export const RejectReason = z.enum(["direction", "unclear", "evidence", "other"]);
export type RejectReason = z.infer<typeof RejectReason>;
export const REASON_LABEL: Record<RejectReason, string> = { direction: "方向不对", unclear: "看不懂", evidence: "证据不足", other: "其他" };

const CLOSED = ["done", "dropped", "shelved"];

export interface QuestionRow {
  id: string;
  code: string;
  no: number;
  task_id: string;
  text: string;
  anchor: Anchor | null;
  created_by: string;
  created_at: string;
}

async function checkAnchor(q: Queryable, task: TaskRow, a: Anchor): Promise<Anchor> {
  if (a.kind === "check") {
    const code = a.ref.trim().toUpperCase();
    const r = await q.query("select 1 from \"check\" where task_id = $1 and upper(code) = $2", [task.id, code]);
    if (!r.rows.length) throw new GixError("bad_input", `${task.code} 上没有检查项 ${a.ref}`, "anchor.ref 填本任务的检查项编号（C1、C2…）");
    return { kind: "check", ref: code };
  }
  if (a.kind === "plan") {
    const v = Number(a.ref.replace(/^v/i, ""));
    const r = Number.isInteger(v) && v >= 1 ? await q.query("select 1 from plan_doc where task_id = $1 and version = $2", [task.id, v]) : { rows: [] };
    if (!r.rows.length) throw new GixError("bad_input", `${task.code} 上没有第 ${a.ref} 版方案档案`, "anchor.ref 填方案档案版本号（如 2）");
    return { kind: "plan", ref: String(v) };
  }
  // intent / deviation / file：不核对（任务模型的条目与偏离项由视图给出，文件路径由人从改动里点）
  return a;
}

/** 记一条追问，编号 Q-n 每个项目一套：先拿项目级事务锁再取最大号，回滚则编号不消耗 */
export async function createQuestion(w: WriteScope, taskId: string, i: { text: string; anchor?: Anchor }): Promise<QuestionRow> {
  const task = await lockTask(w.tx, taskId);
  if (CLOSED.includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不追问");
  const anchor = i.anchor ? await checkAnchor(w.tx, task, i.anchor) : null;
  await w.tx.query("select pg_advisory_xact_lock(hashtext('gix3:feedback_question:' || $1))", [task.project_id]);
  const no = (await w.tx.query<{ n: number }>("select coalesce(max(no), 0)::int + 1 as n from feedback_question where project_id = $1", [task.project_id])).rows[0]!.n;
  const code = `Q-${no}`;
  const r = await w.tx.query<QuestionRow>(
    `insert into feedback_question(project_id, task_id, no, code, text, anchor, created_by) values ($1,$2,$3,$4,$5,$6,$7)
     returning id, code, no, task_id, text, anchor, created_by, created_at`,
    [task.project_id, task.id, no, code, i.text, anchor, actorText(w.actor)],
  );
  const row = r.rows[0]!;
  w.emit({ action: "question.ask", projectId: task.project_id, subjectType: "question", subjectId: row.id, payload: { question: code, task_id: task.id, task: task.code, text: i.text, anchor } });
  return row;
}

export async function resolveQuestion(q: Queryable, taskId: string, code: string): Promise<QuestionRow & { project_id: string }> {
  const r = await q.query<QuestionRow & { project_id: string }>(
    "select id, code, no, task_id, project_id, text, anchor, created_by, created_at from feedback_question where task_id = $1 and upper(code) = $2",
    [taskId, code.trim().toUpperCase()],
  );
  if (!r.rows[0]) throw new GixError("not_found", `本任务上没有追问 ${code}`, "question 填本任务的追问编号（Q-n）；updates 里 kind=human_question 的事件、task_get 里有");
  return r.rows[0];
}

export async function replyQuestion(w: WriteScope, taskId: string, i: { question: string; text: string; refs?: string[] }) {
  const task = await lockTask(w.tx, taskId);
  const qn = await resolveQuestion(w.tx, task.id, i.question);
  const refs = [...new Set((i.refs ?? []).map((x) => x.trim()).filter(Boolean))];
  const r = await w.tx.query<{ id: string; created_at: string }>(
    "insert into feedback_reply(question_id, text, refs, created_by) values ($1,$2,$3,$4) returning id, created_at",
    [qn.id, i.text, refs, actorText(w.actor)],
  );
  const again = (await w.tx.query<{ n: number }>("select count(*)::int as n from feedback_reply where question_id = $1", [qn.id])).rows[0]!.n > 1;
  w.emit({ action: "question.reply", projectId: task.project_id, subjectType: "question", subjectId: qn.id, payload: { question: qn.code, task_id: task.id, task: task.code, text: i.text, refs, again } });
  return { question: qn.code, task, refs, at: r.rows[0]!.created_at, again };
}

export interface RejectRow {
  id: string;
  task_id: string;
  mr_iid: number | null;
  reason: RejectReason;
  text: string;
  scope: "whole" | "part";
  anchor: (Anchor & { what?: string }) | null;
  consequence: string | null;
  created_by: string;
  created_at: string;
  /** 同一事务里记的人工审核意见（review_finding.id） */
  finding_id: string;
}

/** 打回对应的审核意见原文：带理由分类和原话；末尾带打回记录号，保证每次打回都是一条新意见（同原文的意见会被复用） */
export const rejectFindingText = (o: { reason: RejectReason; text: string; id: string; scope?: "whole" | "part"; what?: string | null }) =>
  o.scope === "part"
    ? `【人打回这一处 · ${o.what ?? "某处偏离"}】${o.text}（打回记录 ${o.id.slice(0, 8)}；撤出这处改动、重跑检查后用 review_finding_conclude 下结论 fixed；其余改动不动）`
    : `【人打回 · ${REASON_LABEL[o.reason]}】${o.text}（打回记录 ${o.id.slice(0, 8)}；处理后用 review_finding_conclude 下结论：修了 fixed / 不改 wont_fix 并说明）`;

/** 整单打回的后果（确认时给人看，原样存进打回记录） */
export const WHOLE_CONSEQUENCE = "这次合入停止，本轮结束，任务回到执行中；智能体按你的意见改，预计半天起（看意见要改多少）；现有改动留在合入请求的分支上，不删";
/** 只打回某一处、智能体没写打回代价时的后果 */
export const PART_CONSEQUENCE = "智能体撤出这处改动、重跑检查，大概多久看这处改动大小；其余改动不动；撤出之前不能合";

/**
 * 打回某一处的锚点：deviation 锚到放行门对照里的一张卡（d1 / g1，见 task/release.ts attentionOf）。
 * 智能体说明的卡（dN）取最新方案档案第 N 条偏离的标题和打回代价；GIX 自动看出的卡（gN）用人给的标题、通用后果。
 */
async function partOf(q: Queryable, task: TaskRow, a: Anchor & { what?: string }): Promise<{ anchor: Anchor & { what?: string }; consequence: string }> {
  if (a.kind !== "deviation") return { anchor: a, consequence: PART_CONSEQUENCE };
  const m = /^d(\d+)$/.exec(a.ref);
  if (m) {
    const doc = (await q.query<{ deviations: Array<{ what: string; back_cost?: string }> }>("select deviations from plan_doc where task_id = $1 order by version desc limit 1", [task.id])).rows[0];
    const d = doc?.deviations?.[Number(m[1]) - 1];
    if (!d) throw new GixError("bad_input", `${task.code} 最新方案里没有第 ${m[1]} 处偏离`, "anchor.ref 填放行门对照卡的编号（d1、d2…；GIX 自动看出的是 g1…）");
    return { anchor: { ...a, what: d.what }, consequence: d.back_cost || PART_CONSEQUENCE };
  }
  if (!/^g\d+$/.test(a.ref)) throw new GixError("bad_input", `打回锚点 ${a.ref} 认不出`, "anchor.ref 填放行门对照卡的编号（d1、g1…）");
  return { anchor: a, consequence: PART_CONSEQUENCE };
}

/** 选 MR：给了就核对属于本任务；没给取本任务最近登记的一个（优先没关的）；没有 MR 返回 null（只记打回、不写备注） */
async function pickMr(q: Queryable, task: TaskRow, mrIid?: number): Promise<number | null> {
  const r = await q.query<{ mr_iid: number }>(
    `select mr_iid from task_mr where task_id = $1 and ($2::int is null or mr_iid = $2)
      order by (state = 'opened') desc, created_at desc limit 1`,
    [task.id, mrIid ?? null],
  );
  if (mrIid !== undefined && !r.rows[0]) throw new GixError("bad_input", `!${mrIid} 不是 ${task.code} 登记的合入请求`, "mr_iid 填本任务登记过的合入请求号；不填自动取最近一个");
  return r.rows[0]?.mr_iid ?? null;
}

/**
 * 打回：记打回 + 同一事务里记一条人的审核意见（走 review 模块的 recordReportFindings，来源 human），意见号回填打回记录。
 * 未下结论的意见挡合入门（缺项 review_finding、who=agent），智能体下结论后门按现有规则放行。
 */
export async function createReject(
  w: WriteScope,
  deps: ServiceDeps,
  taskId: string,
  i: { mr_iid?: number; reason: RejectReason; text: string; anchor?: Anchor & { what?: string } },
): Promise<RejectRow> {
  const task = await lockTask(w.tx, taskId);
  if (CLOSED.includes(task.status) || task.status === "merged") throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "已合入 / 关了的任务不打回；要撤回走回退");
  const mr = await pickMr(w.tx, task, i.mr_iid);
  const part = i.anchor ? await partOf(w.tx, task, i.anchor) : null;
  const scope = part ? "part" : "whole";
  const consequence = part ? part.consequence : WHOLE_CONSEQUENCE;
  const ins = await w.tx.query<{ id: string }>(
    "insert into feedback_reject(project_id, task_id, mr_iid, reason, text, created_by, scope, anchor, consequence) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
    [task.project_id, task.id, mr, i.reason, i.text, actorText(w.actor), scope, part ? JSON.stringify(part.anchor) : null, consequence],
  );
  const id = ins.rows[0]!.id;
  const round = await w.tx.query<{ id: string }>("select id from round where task_id = $1 order by (ended_at is null) desc, n desc limit 1", [task.id]);
  // review_batch.round_id 可空（review_finding_add 没有执行段时也记 null）；recordReportFindings 的签名写成 string，这里照传
  const [f] = await recordReportFindings(w, task, (round.rows[0]?.id ?? null) as string, [
    { text: rejectFindingText({ reason: i.reason, text: i.text, id, scope, what: part?.anchor.what ?? null }), by_kind: "human", by: actorText(w.actor), conclusion: "open" },
  ], deps.now());
  const r = await w.tx.query<RejectRow>(
    `update feedback_reject set finding_id = $2 where id = $1
     returning id, task_id, mr_iid, reason, text, created_by, created_at, finding_id, scope, anchor, consequence`,
    [id, f!.id],
  );
  const row = r.rows[0]!;
  w.emit({ action: "review.reject", projectId: task.project_id, subjectType: "reject", subjectId: row.id, payload: { task_id: task.id, task: task.code, mr_iid: mr, reason: i.reason, text: i.text, finding_id: f!.id, scope, anchor: part?.anchor ?? null, consequence, at: deps.now().toISOString() } });
  return row;
}

/**
 * 撤销打回（第 17 版 R5：能撤销）：打回记录本身不删，记下谁在什么时候撤销；对应的人工审核意见结论记成 withdrawn，不再挡门。
 * 不给 reject 时撤销本任务最近一条还在生效的打回。智能体已经处理过（意见有了结论）的打回不能再撤销。
 */
export async function withdrawReject(w: WriteScope, now: Date, taskId: string, i: { reject?: string; note?: string }) {
  const task = await lockTask(w.tx, taskId);
  const r = await w.tx.query<{ id: string; finding_id: string | null; scope: string; anchor: unknown; conclusion: string | null; text: string }>(
    `select r.id, r.finding_id, r.scope, r.anchor, r.text, f.conclusion from feedback_reject r left join review_finding f on f.id = r.finding_id
      where r.task_id = $1 and r.withdrawn_at is null and ($2::text is null or r.id::text like $2 || '%')
      order by r.created_at desc, r.id desc limit 1`,
    [task.id, i.reject ?? null],
  );
  const row = r.rows[0];
  if (!row) throw new GixError("not_found", `${task.code} 上没有还在生效的打回${i.reject ? ` ${i.reject}` : ""}`, "feedback.rejects 里 withdrawn_at 为空的才能撤销");
  if (row.conclusion && row.conclusion !== "open")
    throw new GixError("already_handled", `这条打回智能体已经处理过（审核意见结论：${row.conclusion}），不能再撤销`, "要改主意就再追问或再打回");
  // 打回记录的时间是库里的 now()（created_at 默认值），撤销也用库的时间，时间线先后才对得上；可控时钟只在它更晚时用
  const at = (
    await w.tx.query<{ at: string }>(
      "update feedback_reject set withdrawn_at = greatest(now(), $2::timestamptz, created_at), withdrawn_by = $3, withdrawn_note = $4 where id = $1 returning withdrawn_at as at",
      [row.id, now.toISOString(), actorText(w.actor), i.note ?? null],
    )
  ).rows[0]!.at;
  if (row.finding_id)
    await w.tx.query("update review_finding set conclusion = 'withdrawn', conclusion_detail = $2, concluded_at = $3 where id = $1 and conclusion = 'open'", [row.finding_id, `人撤销了打回${i.note ? `：${i.note}` : ""}`, at]);
  w.emit({ action: "review.reject_withdraw", projectId: task.project_id, subjectType: "reject", subjectId: row.id, payload: { task_id: task.id, task: task.code, scope: row.scope, anchor: row.anchor, finding_id: row.finding_id, note: i.note ?? null, at: now.toISOString() } });
  return { id: row.id, scope: row.scope as "whole" | "part", anchor: row.anchor, text: row.text, at, task };
}

export const REJECT_NOTE_HEAD = "**GIX 打回**";

export function rejectNoteBody(o: { reason: RejectReason; text: string; by: string; url: string }): string {
  return [
    `${REJECT_NOTE_HEAD}（${REASON_LABEL[o.reason]}）· ${o.by}`,
    "",
    o.text,
    "",
    `合入审阅页：${o.url}`,
    "",
    "这条备注由 GIX 在人打回时写入，和「GIX 合入门」备注分开；打回记录以 GIX 为准。",
  ].join("\n");
}

/** 在 MR 上另写一条打回备注；不抛：结果写回打回记录的 note_* 列 */
export async function writeRejectNote(deps: ServiceDeps, db: Queryable, rej: RejectRow, task: TaskRow): Promise<{ ok: boolean; id: string | null; error?: string; skipped?: boolean }> {
  if (rej.mr_iid === null) return { ok: false, id: null, skipped: true };
  const project = await projectById(db, task.project_id);
  let res: { ok: boolean; id: string | null; error?: string };
  try {
    const body = rejectNoteBody({ reason: rej.reason, text: rej.text, by: rej.created_by, url: reviewPageUrl(deps, project.key, task) });
    const note = await forgeOf(deps, project).addMrNote(project.gitlab_path, rej.mr_iid, body);
    res = { ok: true, id: String(note.id) };
  } catch (e) {
    res = { ok: false, id: null, error: (e as Error).message };
  }
  await db.query("update feedback_reject set note_id = $2, note_error = $3, note_at = $4 where id = $1", [rej.id, res.id, res.error ?? null, deps.now().toISOString()]);
  return res;
}

export interface Feedback {
  questions: Array<{ code: string; text: string; anchor: Anchor | null; at: string; by: string; reply: { text: string; refs: string[]; at: string; by: string } | null }>;
  rejects: Array<{
    id: string; reason: RejectReason; text: string; at: string; by: string; mr_iid: number | null;
    scope: "whole" | "part"; anchor: (Anchor & { what?: string }) | null; consequence: string | null;
    withdrawn: { at: string; by: string; note: string | null } | null;
    finding: { id: string; conclusion: string } | null; note: { ok: boolean; id: string | null; error: string | null } | null;
  }>;
}

/** 任务的追问（带最新回答）与打回，供任务视图接入（接口约定第 6 条） */
export async function feedbackOf(q: Queryable, taskId: string): Promise<Feedback> {
  const qs = await q.query(
    `select fq.code, fq.text, fq.anchor, fq.created_at as at, fq.created_by as by,
            r.text as r_text, r.refs as r_refs, r.created_at as r_at, r.created_by as r_by
       from feedback_question fq
       left join lateral (select * from feedback_reply x where x.question_id = fq.id order by x.created_at desc, x.id desc limit 1) r on true
      where fq.task_id = $1 order by fq.no`,
    [taskId],
  );
  const rs = await q.query(
    `select r.id, r.reason, r.text, r.created_at as at, r.created_by as by, r.mr_iid, r.note_id, r.note_error, r.note_at, r.finding_id, f.conclusion as finding_conclusion,
            r.scope, r.anchor, r.consequence, r.withdrawn_at, r.withdrawn_by, r.withdrawn_note
       from feedback_reject r left join review_finding f on f.id = r.finding_id where r.task_id = $1 order by r.created_at, r.id`,
    [taskId],
  );
  return {
    questions: qs.rows.map((x) => ({
      code: x.code,
      text: x.text,
      anchor: x.anchor ?? null,
      at: x.at,
      by: x.by,
      reply: x.r_at ? { text: x.r_text, refs: x.r_refs ?? [], at: x.r_at, by: x.r_by } : null,
    })),
    rejects: rs.rows.map((x) => ({
      id: x.id,
      scope: x.scope,
      anchor: x.anchor ?? null,
      consequence: x.consequence ?? null,
      withdrawn: x.withdrawn_at ? { at: x.withdrawn_at, by: x.withdrawn_by, note: x.withdrawn_note ?? null } : null,
      reason: x.reason,
      text: x.text,
      at: x.at,
      by: x.by,
      mr_iid: x.mr_iid ?? null,
      finding: x.finding_id ? { id: x.finding_id, conclusion: x.finding_conclusion } : null,
      note: x.note_at ? { ok: !!x.note_id, id: x.note_id ?? null, error: x.note_error ?? null } : null,
    })),
  };
}

/** 领任务的智能体还没回答的追问（updates 推送用）：me = 当前在途执行段的 actor */
export async function unansweredFor(q: Queryable, me: string, projectKey?: string | null) {
  const r = await q.query(
    `select fq.code, fq.text, fq.anchor, fq.created_at as at, fq.created_by as by, t.code as task, p.key as project
       from feedback_question fq
       join task t on t.id = fq.task_id
       join project p on p.id = fq.project_id
       join round rd on rd.task_id = fq.task_id and rd.ended_at is null and rd.actor = $1
      where not exists (select 1 from feedback_reply x where x.question_id = fq.id)
        and t.status not in ('done', 'dropped', 'shelved')
        and ($2::text is null or p.key = $2)
      order by fq.created_at, fq.no`,
    [me, projectKey ?? null],
  );
  return r.rows.map((x) => ({
    kind: "human_question" as const,
    question: x.code as string,
    task: taskRef(x.project as string, { code: x.task as string }),
    text: x.text as string,
    anchor: (x.anchor ?? null) as Anchor | null,
    at: x.at as string,
    by: x.by as string,
  }));
}

/**
 * 开始判断校准（S8）：按任务看第一版开始档案（plan_doc.phase = 'start'）的 readiness，以及有没有以「方向不对」打回。
 * 依赖 P1 迁移 1007 加的 plan_doc.phase / intent 列。
 */
export async function calibration(q: Queryable, project: { id: string; key: string }, since?: string | null) {
  const r = await q.query(
    `with first_start as (
       select distinct on (d.task_id) d.task_id, d.version, d.intent->>'readiness' as readiness, d.created_at
         from plan_doc d where d.phase = 'start' order by d.task_id, d.version
     ), rej as (
       select task_id, count(*)::int as n,
              count(*) filter (where reason = 'direction')::int as direction,
              count(*) filter (where reason = 'unclear')::int as unclear,
              count(*) filter (where reason = 'evidence')::int as evidence,
              count(*) filter (where reason = 'other')::int as other
         from feedback_reject group by task_id
     )
     select t.code, t.title, t.status, fs.version, fs.readiness, fs.created_at as start_at,
            coalesce(rej.n, 0) as rejects, coalesce(rej.direction, 0) as direction, coalesce(rej.unclear, 0) as unclear,
            coalesce(rej.evidence, 0) as evidence, coalesce(rej.other, 0) as other
       from task t
       left join first_start fs on fs.task_id = t.id
       left join rej on rej.task_id = t.id
      where t.project_id = $1 and (fs.task_id is not null or rej.task_id is not null)
        and ($2::timestamptz is null or coalesce(fs.created_at, t.created_at) >= $2::timestamptz)
      order by coalesce(fs.created_at, t.created_at), t.code`,
    [project.id, since ?? null],
  );
  const tasks = r.rows.map((x) => ({
    task: taskRef(project.key, { code: x.code as string }),
    title: (x.title ?? null) as string | null,
    status: x.status as string,
    readiness: (x.readiness ?? null) as "ready" | "needs_alignment" | null,
    start_version: (x.version ?? null) as number | null,
    start_at: (x.start_at ?? null) as string | null,
    rejects: { total: x.rejects as number, direction: x.direction as number, unclear: x.unclear as number, evidence: x.evidence as number, other: x.other as number },
  }));
  const bucket = (rd: string | null) => {
    const ts = tasks.filter((t) => t.readiness === rd);
    const dir = ts.filter((t) => t.rejects.direction > 0).length;
    return { tasks: ts.length, rejected_direction: dir, ratio: ts.length ? Math.round((dir / ts.length) * 1000) / 1000 : null };
  };
  return { tasks, summary: { ready: bucket("ready"), needs_alignment: bucket("needs_alignment"), no_start: bucket(null) } };
}
