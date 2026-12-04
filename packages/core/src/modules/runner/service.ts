import path from "node:path";
import type { ToolCtx } from "../../context.ts";
import { actorText, type Actor } from "../../domain/actor.ts";
import { RunSpec, type Project, type Task } from "../../domain/entities.ts";
import type { EvidenceOutcome, RunnerRunStatus } from "../../domain/enums.ts";
import type { RunnerRecord } from "../../ports/runner.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import type { Queryable } from "../../db/pool.ts";
import { createAsk } from "../card/ask.ts";
import { lockTask } from "../task/repo.ts";
import { archiveRaw } from "../evidence/archive.ts";
import { stableHash, stableJson } from "../evidence/hash.ts";
import { parseJunit, type JunitCase } from "../evidence/junit.ts";
import { parseTap } from "../evidence/tap.ts";
import { archGateFactsOf } from "../evidence/arch-gate.ts";
import { parseSketchCheck } from "../evidence/sketch.ts";
import { agreedSketchOf } from "../plan/start.ts";
import { forgeName, forgeOf, mrHeadRef, mrRef, targetRefFor } from "../../forge/index.ts";
import { caseResultsSummary, mapCaseResults } from "../evidence/cases.ts";
import { CheckCase } from "../../domain/entities.ts";
import { getCheck, getCheckById, loadTask, type CheckRow } from "../evidence/repo.ts";
import { noteTestChanged, testFilesOf, writeEvidence, type FetchedItem } from "../evidence/service.ts";
import { rejudgeIfJudged } from "../gate/service.ts";
import { headNote, resolveMrHead, type HeadSource } from "../gate/head.ts";
import { criteriaHashOf, judgeCheck, latestTaskMr } from "../verdict/service.ts";
import { judgeRunner } from "./judge.ts";
import { standingConsent } from "./grant.ts";

/**
 * 本机 runner（决策 R-D1…R-D9）：只接受「项目 + 任务 + 检查项（+ MR）」，命令只从检查项的 criteria.run 取；
 * 在本机仓库为 MR 头提交建临时干净 git worktree，交给 RunnerPort 执行；整份记录（失败、重跑也算）由 GIX 自己写成证据。
 * 调用方经手不了命令和结果。
 */

export const RUNNER_ACTOR: Actor = { kind: "system", id: "runner" };
export const runCode = (id: string): string => `RUN-${id.slice(0, 8)}`;

/** 本进程里在跑的执行（服务重启后库里 running 但这里没有的 = 中断） */
const inflight = new Map<string, Promise<void>>();

interface RunRow {
  id: string;
  project_id: string;
  task_id: string;
  check_id: string;
  mr_iid: number | null;
  commit_sha: string;
  spec: RunSpec;
  spec_hash: string;
  criteria_hash: string;
  status: RunnerRunStatus;
  card_id: string | null;
  consent: Record<string, unknown> | null;
  requested_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  evidence_id: string | null;
  outcome: EvidenceOutcome | null;
  summary: string | null;
  head_source: HeadSource | null;
}

export interface RunView {
  run: string;
  run_id: string;
  check: string;
  status: RunnerRunStatus;
  mr_iid: number | null;
  commit: string;
  commands: string[];
  side_effects: string[];
  consent: Record<string, unknown> | null;
  card: string | null;
  requested_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  outcome: EvidenceOutcome | null;
  summary: string | null;
  evidence_id: string | null;
  /** 头提交来源：null = GitLab 实时；否则 GIX 记录回退（R-D12） */
  head_source: HeadSource | null;
  /** 跑完写证据后该检查项在头提交上的判定 */
  verdict?: FetchedItem["verdict"] | null;
}

/** 检查项上登记的执行命令；没登记 → bad_input */
export function runSpecOf(check: CheckRow): RunSpec {
  const raw = check.criteria.run;
  if (!raw) throw new GixError("no_run_spec", `检查项 ${check.code} 没登记执行命令`, "先用 checks_upsert 给这条检查项加 run（commands / setup / timeout_sec …），再调 check_run");
  const p = RunSpec.safeParse(raw);
  if (!p.success) throw new GixError("bad_input", `检查项 ${check.code} 的执行命令格式不对：${p.error.issues[0]?.message ?? ""}`, "用 checks_upsert 重新登记 run");
  return p.data;
}

async function cardOf(q: Queryable, id: string | null, lock = false) {
  if (!id) return null;
  const r = await q.query(`select id, code, status, answers, decided_by, decided_at, via, quote from card where id = $1${lock ? " for update" : ""}`, [id]);
  return r.rows[0] ?? null;
}

async function viewOf(ctx: ToolCtx, row: RunRow, checkCode?: string): Promise<RunView> {
  const card = await cardOf(ctx.deps.db, row.card_id);
  const code = checkCode ?? (await getCheckById(ctx.deps.db, row.check_id)).code;
  let verdict: RunView["verdict"] = undefined;
  if (row.evidence_id) {
    // 该检查项在这次执行的提交上「现在」的判定（runner 低于 CI：CI 有结论时以 CI 为准，所以不一定等于这次的结果）
    const v = await judgeCheck(ctx.deps.db, await getCheckById(ctx.deps.db, row.check_id), { headSha: row.commit_sha, packageFp: null });
    verdict = { state: v.state, subject_ref: v.subject_ref, reason: v.reason };
  }
  return {
    run: runCode(row.id),
    run_id: row.id,
    check: code,
    status: row.status,
    mr_iid: row.mr_iid,
    commit: row.commit_sha,
    head_source: row.head_source ?? null,
    commands: row.spec.commands,
    side_effects: row.spec.side_effects ?? [],
    consent: row.consent,
    card: card?.code ?? null,
    requested_by: row.requested_by,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    outcome: row.outcome,
    summary: row.summary,
    evidence_id: row.evidence_id,
    ...(verdict !== undefined ? { verdict } : {}),
  };
}

/** 库里 running、本进程却没在跑的（服务重启过）→ 记中断 */
async function reapStale(ctx: ToolCtx, checkId: string): Promise<void> {
  const r = await ctx.deps.db.query<{ id: string }>(`select id from runner_run where check_id = $1 and status = 'running'`, [checkId]);
  for (const x of r.rows)
    if (!inflight.has(x.id))
      await ctx.deps.db.query(`update runner_run set status = 'aborted', finished_at = $2, summary = coalesce(summary, '执行中断（GIX 服务重启），没有交证据：重新调 check_run') where id = $1 and status = 'running'`, [
        x.id,
        ctx.deps.now().toISOString(),
      ]);
}

export interface StartInput {
  project: string;
  task: string;
  check: string;
  mr_iid?: number;
}

/**
 * R-D7：有副作用的命令要人明确同意。人自己调 = 同意；
 * 精简改造 B3：每个副作用都被人登记的常驻授权（runner_grant）覆盖 = 同意（consent.via = standing）；
 * 否则智能体调 → GIX 出发问卡，人选「同意」后智能体再调一次才跑。
 */
const CONSENT_YES = "yes";

/**
 * 开跑事务里复核发现前提变了，回滚、整段重来：
 * 常驻授权已被撤销（重来时读不到被撤的授权 → 走同意卡流程）；或要复用的那条一次性同意绑定的 MR / 提交 / 命令已不是本次请求的（r3 H3，重来时锁内作废旧同意、重新发问）
 */
class RestartStart extends Error {}
/** 开跑事务里发现要复用的那条等同意执行已被别的调用启动 / 结束（r2 G5）：回滚，返回它的当前状态，不重复启动 */
class AlreadyMoved extends Error {
  readonly runId: string;
  constructor(runId: string) {
    super("already moved");
    this.runId = runId;
  }
}

async function runRow(ctx: ToolCtx, id: string): Promise<RunRow> {
  const r = await ctx.deps.db.query<RunRow>(`select * from runner_run where id = $1`, [id]);
  return r.rows[0]!;
}

type StartResult = { view: RunView; started: boolean; project: Project; task: Task };

export async function startRun(ctx: ToolCtx, i: StartInput): Promise<StartResult> {
  for (let n = 0; ; n++) {
    try {
      return await startRunOnce(ctx, i);
    } catch (e) {
      if (!(e instanceof RestartStart)) throw e;
      if (n >= 2) throw new GixError("conflict", "常驻授权 / 同意在开跑时被反复撤销 / 改动", "稍后再调 check_run");
    }
  }
}

async function startRunOnce(ctx: ToolCtx, i: StartInput): Promise<StartResult> {
  const { project, task } = await loadTask(ctx.deps.db, i.project, i.task);
  if (["done", "dropped", "shelved"].includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不再跑");
  const check = await getCheck(ctx.deps.db, task.id, i.check.trim().toUpperCase());
  const spec = runSpecOf(check);
  if (!project.local_repo_path)
    throw new GixError("bad_input", `项目 ${project.key} 没登记本机仓库`, `人用 gix3.sh project add ${project.key} <gitlab_path> <本机仓库> 登记本机仓库路径后再跑`);
  const mrIid = i.mr_iid ?? (await latestTaskMr(ctx.deps.db, task.id))?.mr_iid ?? null;
  if (!mrIid) throw new GixError("bad_input", "不知道验哪个提交", "先建合入请求并 round_report 登记（或给 mr_iid）；runner 只在 MR 头提交上跑");
  // R-D12：GitLab 不通时退回 GIX 记录的头提交（必须在本机仓库里），来源记进执行与证据
  const mh = await resolveMrHead(ctx.deps, project, mrIid);
  const head = mh.sha;
  const headSource: HeadSource | null = mh.source.source === "gitlab" ? null : mh.source;
  const specHash = stableHash(spec);
  const critHash = criteriaHashOf(check);

  await reapStale(ctx, check.id);
  const busy = await ctx.deps.db.query<{ id: string }>(`select id from runner_run where check_id = $1 and status = 'running' limit 1`, [check.id]);
  if (busy.rows[0]) throw new GixError("runner_busy", `${check.code} 正在跑（${runCode(busy.rows[0].id)}）`, `等它跑完：check_run_status 带 run=${runCode(busy.rows[0].id)}、wait_seconds`);

  const by = actorText(ctx.actor);
  let consent: Record<string, unknown> | null = null;
  let reuse: RunRow | null = null;
  const effects = spec.side_effects ?? [];
  if (effects.length) {
    const standing = ctx.actor.kind === "human" ? null : await standingConsent(ctx.deps.db, project.id, task.id, check.code, effects);
    if (ctx.actor.kind === "human") consent = { by, via: "direct", at: ctx.deps.now().toISOString() };
    else if (standing) {
      consent = { ...standing };
      // 之前出过的同意发问卡：已被常驻授权覆盖，这条等同意的执行直接拿来跑，还没答的卡作废（不再等人）
      const pr = await ctx.deps.db.query<RunRow>(`select * from runner_run where check_id = $1 and status = 'awaiting_consent' and spec_hash = $2 order by created_at desc limit 1`, [check.id, specHash]);
      reuse = pr.rows[0] ?? null;
    } else {
      // r3 H4：出同意卡与开跑共用检查项行锁，「已有待同意执行」「在跑执行」都在锁内复核（consentTx）。
      // 事务外这一眼只为认出「我看到的那条等同意执行在我拿锁前已被别处启动」（r2 G5：返回它的当前状态，不重复启动）
      const seen = await ctx.deps.db.query<{ id: string }>(`select id from runner_run where check_id = $1 and status = 'awaiting_consent' order by created_at desc limit 1`, [check.id]);
      const d = await consentTx(ctx, { project, task, check, spec, specHash, critHash, mrIid, head, by, effects, seen: seen.rows[0]?.id ?? null });
      if (d.kind !== "consented") return { view: await viewOf(ctx, d.row, check.code), started: false, project, task };
      consent = d.consent;
      reuse = d.row;
    }
  }

  const now = ctx.deps.now().toISOString();
  let row: RunRow;
  try {
    row = await startTx(ctx, { project, task, check, spec, specHash, critHash, mrIid, head, headSource, by, now, effects, reuse, consent });
  } catch (e) {
    if (e instanceof AlreadyMoved) return { view: await viewOf(ctx, await runRow(ctx, e.runId), check.code), started: false, project, task };
    throw e;
  }

  const p = execute(ctx, project, task, check, row, spec).finally(() => inflight.delete(row.id));
  inflight.set(row.id, p);
  return { view: await viewOf(ctx, row, check.code), started: true, project, task };
}

/** 一次性同意绑定的对象：卡上展示的 MR、头提交与命令（spec_hash，含准备步骤） */
const boundTo = (r: Pick<RunRow, "mr_iid" | "commit_sha">): string => `!${r.mr_iid ?? "?"} @ ${r.commit_sha.slice(0, 8)}`;
function bindingDiff(row: RunRow, now: { specHash: string; mrIid: number; head: string }): string | null {
  const d: string[] = [];
  if (row.mr_iid !== now.mrIid || row.commit_sha !== now.head) d.push(`提交 ${boundTo(row)} → ${boundTo({ mr_iid: now.mrIid, commit_sha: now.head })}`);
  if (row.spec_hash !== now.specHash) d.push("执行命令改了");
  return d.length ? d.join("；") : null;
}

/** 作废一条等同意执行：行记 declined（没开跑，不计进 runner 时间），还没答的同意卡作废 */
async function expirePending(w: WriteScope, ctx: ToolCtx, project: Project, task: Task, row: RunRow, why: string): Promise<void> {
  await w.tx.query(`update runner_run set status = 'declined', finished_at = $2, summary = $3 where id = $1 and status = 'awaiting_consent'`, [row.id, ctx.deps.now().toISOString(), why.slice(0, 1000)]);
  if (!row.card_id) return;
  const v = await w.tx.query<{ code: string }>(`update card set status = 'void' where id = $1 and status = 'pending' returning code`, [row.card_id]);
  if (v.rows[0]) w.emit({ action: "card.void", projectId: project.id, subjectType: "card", subjectId: row.card_id, payload: { card: v.rows[0].code, task_id: task.id, run: runCode(row.id), why } });
}

/**
 * r4 I1：runner 写事务的锁顺序统一为「先任务行（lockTask，与 gate_check / createAsk / plan 同一把锁）、再检查项行」。
 * 门判先锁任务、再插 verdict（外键对检查项要 KEY SHARE）；若这里先 FOR UPDATE 检查项、建卡 / 插 runner_run 时再碰任务，
 * 两边交叉持锁会死锁（40P01）。同一检查项的开跑 / 出卡仍由检查项行锁串行化（任务锁已把同任务的都串行了，检查项锁留作显式语义）。
 */
async function lockTaskThenCheck(w: WriteScope, taskId: string, checkId: string): Promise<void> {
  await lockTask(w.tx, taskId);
  await w.tx.query(`select id from "check" where id = $1 for update`, [checkId]);
}

interface ConsentTxInput {
  project: Project;
  task: Task;
  check: CheckRow;
  spec: RunSpec;
  specHash: string;
  critHash: string;
  mrIid: number;
  head: string;
  by: string;
  effects: string[];
  /** 事务外看到的最近一条等同意执行 */
  seen: string | null;
}
type ConsentDecision = { kind: "wait" | "declined" | "moved"; row: RunRow } | { kind: "consented"; row: RunRow; consent: Record<string, unknown> };

/**
 * 智能体调、没被常驻授权覆盖时的同意流程（r3 H3 / H4），整段在任务行锁 + 检查项行锁里（先任务后检查项，r4 I1）：
 * - 已有等同意执行：卡没答且绑定一致 → 复用（返回同一张卡）；人答了同意且绑定一致 → 拿去开跑；
 *   绑定（MR / 头提交 / 命令）变了 → 作废旧的（没答的卡一并作废）、重新出卡；人没同意 → declined
 * - 没有 → 出发问卡 + 建一条等同意执行
 * 锁内只留最近一条等同意执行，更早的（并发遗留）一并作废，免得卡挂在「等你」。
 */
async function consentTx(ctx: ToolCtx, a: ConsentTxInput): Promise<ConsentDecision> {
  const { project, task, check, spec, specHash, critHash, mrIid, head, by, effects } = a;
  return runWrite(ctx.deps.db, ctx.actor, { action: "runner.consent_ask", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    await lockTaskThenCheck(w, task.id, check.id);
    if (a.seen) {
      // r2 G5：看到的那条已被别处启动 / 跑完 → 原样返回当前状态（被作废 / 拒绝的不算，按锁内现状继续）
      const cur = await w.tx.query<RunRow>(`select * from runner_run where id = $1`, [a.seen]);
      if (cur.rows[0] && ["running", "done", "aborted"].includes(cur.rows[0].status)) return { kind: "moved", row: cur.rows[0] };
    }
    const busy = await w.tx.query<{ id: string }>(`select id from runner_run where check_id = $1 and status = 'running' limit 1`, [check.id]);
    if (busy.rows[0]) throw new GixError("runner_busy", `${check.code} 正在跑（${runCode(busy.rows[0].id)}）`, `等它跑完：check_run_status 带 run=${runCode(busy.rows[0].id)}、wait_seconds`);
    const pend = (await w.tx.query<RunRow>(`select * from runner_run where check_id = $1 and status = 'awaiting_consent' order by created_at desc, id desc`, [check.id])).rows;
    const [latest, ...older] = pend;
    for (const o of older) await expirePending(w, ctx, project, task, o, `重复的等同意执行（并发遗留），以 ${runCode(latest!.id)} 为准`);
    if (latest) {
      const card = await cardOf(w.tx, latest.card_id, true);
      const diff = bindingDiff(latest, { specHash, mrIid, head });
      const yes = card?.status === "confirmed" && card.answers?.q === CONSENT_YES;
      if (!yes && card?.status !== "pending") {
        // 人没同意（选了不同意 / 卡被作废 …）
        const d = await w.tx.query<RunRow>(`update runner_run set status = 'declined', finished_at = $2, summary = '人没有同意运行' where id = $1 and status = 'awaiting_consent' returning *`, [
          latest.id,
          ctx.deps.now().toISOString(),
        ]);
        return { kind: "declined", row: d.rows[0]! };
      }
      if (!diff) {
        if (!yes) return { kind: "wait", row: latest };
        return { kind: "consented", row: latest, consent: { by: card.decided_by, via: card.via, at: card.decided_at, card: card.code, quote: card.quote ?? null } };
      }
      // r3 H3：一次性同意只对卡上展示的 MR / 提交 / 命令有效；变了就作废、重新问
      await expirePending(w, ctx, project, task, latest, `${card?.code ?? "同意卡"}${yes ? " 同意" : " 展示"}的是 ${boundTo(latest)}，本次请求已变（${diff}），${yes ? "这份同意不再有效" : "卡作废"}，重新发问`);
    }
    const card = await createAsk(
      w,
      ctx.deps,
      task.id,
      {
        question: `${check.code} 的命令有副作用（${effects.join("、")}），同意现在在本机跑吗？`,
        context: [`检查项：${check.code} ${check.name}`, `提交：${head.slice(0, 8)}（${mrRef(project, mrIid)} 头提交）`, `命令：${spec.commands.join(" && ")}`, spec.setup?.length ? `准备：${spec.setup.join(" && ")}` : "", "同意只对上面这个提交和命令有效：推了新提交或改了命令会重新问"].filter(Boolean).join("\n"),
        options: [
          { id: CONSENT_YES, label: "同意，现在跑" },
          { id: "no", label: "不同意" },
        ],
        why_human: `命令标了副作用（${effects.join("、")}），GIX 不静默执行；想以后不再逐次问，人可登记常驻授权：gix3 runner allow ${project.key} --effect <副作用> [--task '${task.code}' --check ${check.code}] --reason …`,
        mode: "blocking",
      },
      actorText(RUNNER_ACTOR),
    );
    const r = await w.tx.query<RunRow>(
      `insert into runner_run(project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, card_id, requested_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'awaiting_consent',$9,$10,$11) returning *`,
      [project.id, task.id, check.id, mrIid, head, stableJson(spec), specHash, critHash, card.id, by, ctx.deps.now().toISOString()],
    );
    await w.tx.query(`update card set payload = payload || $2::jsonb where id = $1`, [card.id, JSON.stringify({ runner_run: r.rows[0]!.id, check: check.code })]);
    w.emit({ action: "runner.consent_ask", projectId: project.id, subjectType: "check", subjectId: check.id, payload: { task_id: task.id, check: check.code, run: runCode(r.rows[0]!.id), card: card.code, side_effects: effects } });
    return { kind: "wait", row: r.rows[0]! };
  });
}

interface StartTxInput {
  project: Project;
  task: Task;
  check: CheckRow;
  spec: RunSpec;
  specHash: string;
  critHash: string;
  mrIid: number;
  head: string;
  headSource: HeadSource | null;
  by: string;
  now: string;
  effects: string[];
  reuse: RunRow | null;
  consent: Record<string, unknown> | null;
}

/** 开跑事务：先锁任务行、再锁检查项行（r4 I1）串行化同一检查项的开跑，事务内复核「没有在跑的」「要复用的那条仍在等同意」「常驻授权仍有效」 */
async function startTx(ctx: ToolCtx, a: StartTxInput): Promise<RunRow> {
  const { project, task, check, spec, specHash, critHash, mrIid, head, headSource, by, now, effects, reuse } = a;
  let consent = a.consent;
  return runWrite(ctx.deps.db, ctx.actor, { action: "runner.start", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    await lockTaskThenCheck(w, task.id, check.id);
    if (reuse) {
      const cur = await w.tx.query<RunRow>(`select * from runner_run where id = $1`, [reuse.id]);
      if (cur.rows[0]?.status !== "awaiting_consent") throw new AlreadyMoved(reuse.id);
      // r3 H3：一次性同意（卡）绑定卡上展示的 MR / 提交 / 命令；不一致就不开跑，重来时锁内作废、重新发问。常驻授权不绑提交
      if (consent?.via !== "standing" && bindingDiff(cur.rows[0], { specHash, mrIid, head })) throw new RestartStart();
    }
    const busy = await w.tx.query<{ id: string }>(`select id from runner_run where check_id = $1 and status = 'running' limit 1`, [check.id]);
    if (busy.rows[0]) throw new GixError("runner_busy", `${check.code} 正在跑（${runCode(busy.rows[0].id)}）`, `等它跑完：check_run_status 带 run=${runCode(busy.rows[0].id)}、wait_seconds`);
    if (consent?.via === "standing") {
      // F8：上面读授权在事务外，撤销可能已在其间提交——在开跑的同一事务里锁住授权行并复核仍有效，失效则不开跑
      const locked = await standingConsent(w.tx, project.id, task.id, check.code, effects, { lock: true });
      if (!locked) throw new RestartStart();
      consent = { ...locked };
    }
    const r = reuse
      ? await w.tx.query<RunRow>(
          `update runner_run set status = 'running', mr_iid = $2, commit_sha = $3, criteria_hash = $4, consent = $5, started_at = $6, head_source = $7 where id = $1 and status = 'awaiting_consent' returning *`,
          [reuse.id, mrIid, head, critHash, JSON.stringify(consent), now, headSource ? JSON.stringify(headSource) : null],
        )
      : await w.tx.query<RunRow>(
          `insert into runner_run(project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, consent, requested_by, created_at, started_at, head_source)
           values ($1,$2,$3,$4,$5,$6,$7,$8,'running',$9,$10,$11,$11,$12) returning *`,
          [project.id, task.id, check.id, mrIid, head, stableJson(spec), specHash, critHash, consent ? JSON.stringify(consent) : null, by, now, headSource ? JSON.stringify(headSource) : null],
        );
    if (!r.rows[0]) throw reuse ? new AlreadyMoved(reuse.id) : new GixError("conflict", "这次执行已经开始或已结束", "check_run_status 看状态");
    if (reuse?.card_id && consent?.via === "standing") {
      const v = await w.tx.query<{ code: string }>(`update card set status = 'void' where id = $1 and status = 'pending' returning code`, [reuse.card_id]);
      if (v.rows[0])
        w.emit({ action: "card.void", projectId: project.id, subjectType: "card", subjectId: reuse.card_id, payload: { card: v.rows[0].code, task_id: task.id, why: `副作用已被常驻授权 ${consent.grant} 覆盖` } });
    }
    if (consent?.via === "standing") {
      // r3 H4：常驻授权开跑后，这个检查项上别的等同意执行（并发遗留 / 旧命令的）都不再需要人答，作废，不留孤儿卡
      const rest = await w.tx.query<RunRow>(`select * from runner_run where check_id = $1 and status = 'awaiting_consent' and id <> $2`, [check.id, r.rows[0].id]);
      for (const o of rest.rows) await expirePending(w, ctx, project, task, o, `已由常驻授权 ${consent.grant} 开跑 ${runCode(r.rows[0].id)}，不再等这张卡`);
    }
    w.emit({ action: "runner.start", projectId: project.id, subjectType: "check", subjectId: check.id, payload: { task_id: task.id, check: check.code, run: runCode(r.rows[0].id), commit: head, mr_iid: mrIid, requested_by: by, consent, head_source: headSource } });
    return r.rows[0];
  });
}

/** 等某次执行跑完（最多 ms 毫秒）；不在本进程里跑的立即返回 */
export async function awaitRun(runId: string, ms: number): Promise<void> {
  const p = inflight.get(runId);
  if (!p || ms <= 0) return;
  let t: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((r) => (t = setTimeout(r, ms)))]);
  if (t) clearTimeout(t);
}

/** 失败的执行也要一份记录（端口抛错 = 环境异常） */
function crashRecord(commit: string, at: string, err: unknown): RunnerRecord {
  return {
    commit,
    started_at: at,
    finished_at: at,
    fetch: { needed: false, ok: false, detail: null },
    worktree: { path: "", created: false, head: null, clean_before: null, dirty_after: [], removed: true },
    linked: [],
    env: {},
    steps: [],
    test_files: [],
    junit: null,
    tap: null,
    env_error: `runner 自身出错：${(err as Error)?.message ?? String(err)}`,
  };
}

/** 合入请求的目标分支写成 runner 能直接用的引用：本地托管 = 本机分支名；GitLab = origin/<分支>（取不到 MR 时用项目默认分支） */
export async function targetRefOf(ctx: ToolCtx, project: Project, mrIid: number | null): Promise<string | null> {
  let branch: string | null = null;
  if (mrIid)
    try {
      branch = (await forgeOf(ctx.deps, project).getMr(project.gitlab_path, mrIid))?.target_branch ?? null;
    } catch {
      branch = null;
    }
  return targetRefFor(project, branch || project.default_branch);
}

async function execute(ctx0: ToolCtx, project: Project, task: Task, check0: CheckRow, row: RunRow, spec: RunSpec): Promise<void> {
  const ctx: ToolCtx = { ...ctx0, actor: RUNNER_ACTOR, requestId: null };
  const dataDir = ctx.deps.config.dataDir;
  let rec: RunnerRecord;
  // 融合 W1 收尾 G-8：目标分支注入成 $GIX_TARGET_REF（本地托管 = 分支名，GitLab = origin/<分支>），runner 再解析出 $GIX_TARGET_SHA
  const targetRef = await targetRefOf(ctx, project, row.mr_iid);
  // 融合 W2 G7：约定里有草图时交给 runner 写成临时文件（$GIX_SKETCH），架构检查的命令拿它跑 arch sketch-check
  const agreed = check0.category === "architecture" ? await agreedSketchOf(ctx.deps.db, task.id).catch(() => null) : null;
  try {
    rec = await ctx.deps.ports.runner.run({
      runId: row.id,
      repoPath: project.local_repo_path!,
      commit: row.commit_sha,
      mrIid: row.mr_iid,
      // GH-D6：本机缺提交时兜底 fetch 的引用按托管端（GitHub 是 refs/pull/<n>/head）；不给 = 用 runner 默认的 GitLab 写法
      ...(row.mr_iid && project.forge !== "gitlab" ? { mrHeadRef: mrHeadRef(project, row.mr_iid) } : {}),
      spec,
      testFiles: testFilesOf(check0),
      workRoot: path.join(dataDir, "runner"),
      targetRef,
      sketch: agreed?.sketch ?? null,
    });
  } catch (e) {
    rec = crashRecord(row.commit_sha, ctx.deps.now().toISOString(), e);
  }
  try {
    const j = judgeRunner(rec);
    // 完整 stdout / stderr、junit 原文各自归档（按内容寻址），一份总记录指向它们
    const steps = rec.steps.map((s) => {
      const out = archiveRaw(dataDir, s.stdout);
      const err = archiveRaw(dataDir, s.stderr);
      const { stdout: _o, stderr: _e, ...rest } = s;
      return { ...rest, stdout_ref: out.rawRef, stdout_sha256: out.sha256, stdout_bytes: Buffer.byteLength(s.stdout), stderr_ref: err.rawRef, stderr_sha256: err.sha256, stderr_bytes: Buffer.byteLength(s.stderr) };
    });
    const junitArch = rec.junit?.xml ? archiveRaw(dataDir, rec.junit.xml) : null;
    const tapArch = rec.tap?.content ? archiveRaw(dataDir, rec.tap.content) : null;
    // 逐用例清单（gix#10002）：junit 优先，其次 TAP（node --test / vitest --reporter=tap 重定向成的文件）。
    // 只做展示与情形对应，不参与判定（判定仍看退出码，决策 R-D5）。
    let all: JunitCase[] = [];
    let caseSource: "junit" | "tap" | null = null;
    if (rec.junit?.xml)
      try {
        all = parseJunit(rec.junit.xml);
        caseSource = "junit";
      } catch {
        all = [];
      }
    if (all.length === 0 && rec.tap?.content)
      try {
        all = parseTap(rec.tap.content);
        caseSource = all.length ? "tap" : null;
      } catch {
        all = [];
      }
    // 融合 W1 收尾 G-3：失败用例带上报告里的 message（arch gate 的 TAP 在这里放第一条原则原文），审阅页在失败用例下显示
    const cases = all.slice(0, 500).map((c) => ({ name: c.name, status: c.status, file: c.classname, ...(c.failure?.message ? { message: c.failure.message.slice(0, 2000) } : {}) }));
    // 融合 W2 G7：草图核对的 JSON（检查项 run.sketch_check 指的文件）存档并压进 facts.sketch_check
    const sketchArch = rec.sketch_check?.content ? archiveRaw(dataDir, rec.sketch_check.content) : null;
    const sketchCheck = rec.sketch_check ? parseSketchCheck(rec.sketch_check.content) : null;
    // 融合 W4 补丁 C-1(a)：架构检查的 gate JSON（stdout）里约定内、描述待跟上的新依赖，存进 facts.arch_gate，放行门只提示
    const archGate = check0.category === "architecture" ? archGateFactsOf(rec.steps) : null;
    // 情形 ↔ 用例：判据里的每条情形，到逐用例清单里找它的用例，一条情形一个结果（找不到 = 没对上，不改整体结论）
    const caseDefs = Array.isArray(check0.criteria.cases) ? CheckCase.array().safeParse(check0.criteria.cases) : null;
    const caseResults = caseDefs?.success ? mapCaseResults(caseDefs.data, all) : [];
    const tf = rec.test_files.length ? { fingerprint: stableHash(rec.test_files.map((f) => `${f.path}:${f.sha256 ?? "-"}`)), files: rec.test_files.map((f) => ({ path: f.path, content_sha256: f.sha256 })) } : null;
    const bundle = archiveRaw(
      dataDir,
      stableJson({
        kind: "runner-record",
        run: runCode(row.id),
        check: check0.code,
        commit: rec.commit,
        mr_iid: row.mr_iid,
        spec,
        requested_by: row.requested_by,
        consent: row.consent,
        started_at: rec.started_at,
        finished_at: rec.finished_at,
        fetch: rec.fetch,
        worktree: rec.worktree,
        linked: rec.linked,
        env: rec.env,
        steps,
        test_files: rec.test_files,
        junit: rec.junit ? { path: rec.junit.path, ref: junitArch?.rawRef ?? null, sha256: junitArch?.sha256 ?? null, truncated: rec.junit.truncated } : null,
        tap: rec.tap ? { path: rec.tap.path, ref: tapArch?.rawRef ?? null, sha256: tapArch?.sha256 ?? null, truncated: rec.tap.truncated } : null,
        sketch_check: rec.sketch_check ? { path: rec.sketch_check.path, ref: sketchArch?.rawRef ?? null, sha256: sketchArch?.sha256 ?? null, truncated: rec.sketch_check.truncated } : null,
        target: rec.target ?? null,
        env_refs: rec.env_refs ?? {},
        env_error: rec.env_error,
        judge: { outcome: j.outcome, reason: j.reason },
      }),
    );
    const finished = ctx.deps.now().toISOString();
    const sumText = `本机 runner ${runCode(row.id)}：${j.reason}${caseResultsSummary(caseResults) ? `；${caseResultsSummary(caseResults)}` : ""}${headNote(row.head_source, forgeName(project)) ? `；${headNote(row.head_source, forgeName(project))}` : ""}`;
    const item = await runWrite(ctx.deps.db, ctx.actor, { action: "runner.run", projectId: project.id, requestId: null }, async (w) => {      // 判据可能在跑的过程中被改：证据记开跑时的判据哈希；按当前检查项判定（改过就不算，F1-5）
      const check = await getCheckById(w.tx, check0.id);
      if (tf && check.test_fingerprint && tf.fingerprint !== check.test_fingerprint) await noteTestChanged(w, project, task, check, tf, row.commit_sha);
      const ev = await writeEvidence(ctx, w, project, task, check, {
        check_id: check.id,
        source: "runner",
        level: "runner",
        subject_fingerprint: null,
        commit_sha: row.commit_sha,
        criteria_hash: row.criteria_hash,
        env: { ...rec.env, worktree_clean: rec.worktree.clean_before },
        outcome: j.outcome,
        raw_ref: bundle.rawRef,
        raw_sha256: bundle.sha256,
        facts: {
          reason: j.reason,
          summary: sumText,
          // 融合 W1 收尾 G-4：没有回退记录时按项目的代码平台写来源（本地托管不再写成 gitlab）
          head_source: row.head_source ?? { source: project.forge === "local" ? "local" : "gitlab" },
          run: runCode(row.id),
          mr_iid: row.mr_iid,
          commands: spec.commands,
          setup: spec.setup ?? [],
          steps: steps.map((s) => ({ phase: s.phase, command: s.command, exit_code: s.exit_code, timed_out: s.timed_out, duration_ms: s.duration_ms, stdout_ref: s.stdout_ref, stderr_ref: s.stderr_ref })),
          worktree_clean: rec.worktree.clean_before,
          sched: { pri: rec.env.sched_pri ?? null, nice: rec.env.sched_nice ?? null, class: rec.env.sched_class ?? null },
          worktree_head: rec.worktree.head,
          dirty_after: rec.worktree.dirty_after,
          linked: rec.linked,
          env_error: rec.env_error,
          started_at: rec.started_at,
          finished_at: rec.finished_at,
          requested_by: row.requested_by,
          consent: row.consent,
          ...(tf ? { test_fingerprint: tf.fingerprint, test_files: tf.files } : {}),
          cases,
          ...(caseSource ? { case_source: caseSource } : {}),
          ...(caseResults.length ? { case_results: caseResults } : {}),
          junit_ref: junitArch?.rawRef ?? null,
          tap_ref: tapArch?.rawRef ?? null,
          // 融合 W1 收尾 G-8：注入的目标分支与它当时的提交
          ...(rec.target ? { target_ref: rec.target.ref, target_sha: rec.target.sha } : {}),
          // 融合 W1 收尾 G-6（契约 §0.1 P10）：requires.env 里指向 git 目录的变量（如 $ARCH_DESK）检出的提交，只记不钉；环境异常时也记
          ...(rec.env_refs && Object.keys(rec.env_refs).length ? { env_refs: rec.env_refs } : {}),
          ...(sketchCheck ? { sketch_check: sketchCheck, sketch_check_ref: sketchArch?.rawRef ?? null } : {}),
          ...(archGate ? { arch_gate: archGate } : {}),
        },
        job_ref: `runner:${runCode(row.id)}`,
      });
      await w.tx.query(`update runner_run set status = 'done', finished_at = $2, evidence_id = $3, outcome = $4, summary = $5 where id = $1`, [row.id, finished, ev.evidence_id, j.outcome, sumText]);
      w.emit({
        action: "runner.run",
        projectId: project.id,
        subjectType: "check",
        subjectId: check.id,
        payload: { task_id: task.id, check: check.code, run: runCode(row.id), commit: row.commit_sha, mr_iid: row.mr_iid, outcome: j.outcome, reason: j.reason, evidence_id: ev.evidence_id, exit_code: j.step?.exit_code ?? null, head_note: headNote(row.head_source, forgeName(project)) || null },
      });
      return ev;
    });
    // K3-D8：证据变了，门判过的开着的合入请求自动重判
    if (item) await rejudgeIfJudged(ctx, task.id);
  } catch (e) {
    await ctx.deps.db
      .query(`update runner_run set status = 'aborted', finished_at = $2, summary = $3 where id = $1 and status = 'running'`, [row.id, ctx.deps.now().toISOString(), `交证据失败：${(e as Error).message}`.slice(0, 1000)])
      .catch(() => undefined);
  }
}

/** 查执行：给 run 查那一次；否则列该检查项（或整个任务）最近的执行 */
export async function listRuns(ctx: ToolCtx, i: { project: string; task: string; check?: string; run?: string; limit?: number }): Promise<RunView[]> {
  const { task } = await loadTask(ctx.deps.db, i.project, i.task);
  if (i.run) {
    const s = i.run.trim().replace(/^RUN-/i, "").toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(s)) throw new GixError("bad_input", `执行号格式不对：${i.run}`, "执行号形如 RUN-1a2b3c4d（check_run 返回）");
    const r = await ctx.deps.db.query<RunRow>(`select * from runner_run where task_id = $1 and id::text like $2`, [task.id, `${s}%`]);
    if (!r.rows[0]) throw notFound(`执行 ${i.run}`, "用 check_run_status（不带 run）列最近的执行");
    if (r.rows[0].status === "running" && !inflight.has(r.rows[0].id)) await reapStale(ctx, r.rows[0].check_id);
    const again = await ctx.deps.db.query<RunRow>(`select * from runner_run where id = $1`, [r.rows[0].id]);
    return [await viewOf(ctx, again.rows[0]!)];
  }
  let checkId: string | null = null;
  if (i.check) {
    checkId = (await getCheck(ctx.deps.db, task.id, i.check.trim().toUpperCase())).id;
    await reapStale(ctx, checkId);
  }
  const r = await ctx.deps.db.query<RunRow>(
    `select * from runner_run where task_id = $1 ${checkId ? "and check_id = $3" : ""} order by created_at desc limit $2`,
    checkId ? [task.id, i.limit ?? 5, checkId] : [task.id, i.limit ?? 10],
  );
  return Promise.all(r.rows.map((x) => viewOf(ctx, x)));
}
