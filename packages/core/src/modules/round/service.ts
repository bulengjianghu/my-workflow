import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Actor } from "../../domain/actor.ts";
import { actorText } from "../../domain/actor.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { lockTask, type TaskRow } from "../task/repo.ts";

/**
 * 执行段（K1，X5；表名仍叫 round）：一个领取周期 = 一段执行。领取只做两件事：返回任务包 + 租约防撞车（2 小时，每 30 分钟续期）。
 * 不分种类、不看阶段；段里智能体自己报节点（milestone）。
 */

export interface RoundRow {
  id: string;
  task_id: string;
  n: number;
  actor: string;
  session_id: string | null;
  claimed_at: string;
  expires_at: string;
  renewed_at: string | null;
  ended_at: string | null;
  end_kind: "report" | "release" | "expired" | null;
  report: Record<string, unknown> | null;
}

/** 执行段的身份：智能体按入参会话 id（MCP 拿不到会话头，W0-D5），人按自己 */
export function roundActor(ctx: Actor, sessionId?: string | null): Actor {
  if (ctx.kind === "agent") {
    const id = sessionId?.trim() || (ctx.id !== "anonymous" ? ctx.id : "");
    if (!id) throw new GixError("need_session_id", "智能体领取 / 汇报 / 发问要带 sessionId", "入参加 sessionId（当前 Claude Code 会话 id）");
    return { kind: "agent", id };
  }
  return ctx;
}

export async function activeRound(q: Queryable, taskId: string): Promise<RoundRow | null> {
  const r = await q.query("select * from round where task_id = $1 and ended_at is null", [taskId]);
  return (r.rows[0] as RoundRow | undefined) ?? null;
}

/** client：MCP 客户端自报的名字（gix#10013，记进领取事件，交叉审核没执行记录时据它判执行者） */
export async function claimRound(w: WriteScope, deps: ServiceDeps, taskId: string, client: string | null = null): Promise<{ round: RoundRow; resumed: boolean; expired_previous: number | null }> {
  const task = await lockTask(w.tx, taskId);
  const who = actorText(w.actor);
  if (["done", "dropped", "shelved"].includes(task.status))
    throw new GixError("not_claimable", `${task.code} 已是「${task.status}」，不能领`, "已完成 / 不做 / 先放着的任务不能领；要接着做先让人改回进行中（task_set_status）");
  const now = deps.now();
  const cur = await activeRound(w.tx, task.id);
  let expiredPrev: number | null = null;
  if (cur) {
    if (cur.actor === who) {
      // gix#10013 审核意见：同一会话接着领（比如先经命令行领、或装机前就在做）时补记执行端，不重复记一次领取
      if (client) {
        const last = await w.tx.query<{ client: string }>(
          `select payload->>'client' as client from event where action in ('round.claim', 'round.client') and actor = $1 and payload->>'task_id' = $2
             and payload->>'client' is not null order by id desc limit 1`,
          [who, task.id],
        );
        if (last.rows[0]?.client !== client)
          w.emit({ action: "round.client", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, actor: who, client } });
      }
      return { round: cur, resumed: true, expired_previous: null };
    }
    if (Date.parse(cur.expires_at) > now.getTime())
      throw new GixError("round_busy", `${task.code} 正被 ${cur.actor} 做着（第 ${cur.n} 段），${new Date(cur.expires_at).toISOString()} 到期`, "同一任务同时只能一个人做；等对方汇报 / 释放，或到期后再领");
    await w.tx.query("update round set ended_at = expires_at, end_kind = 'expired' where id = $1", [cur.id]);
    w.emit({ action: "round.expire", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, actor: cur.actor } });
    expiredPrev = cur.n;
  }
  const lastN = (await w.tx.query<{ n: number }>("select coalesce(max(n), 0)::int as n from round where task_id = $1", [task.id])).rows[0]!.n;
  const expires = new Date(now.getTime() + deps.config.claimMinutes * 60000);
  const r = await w.tx.query(
    "insert into round(task_id, n, actor, session_id, claimed_at, expires_at) values ($1,$2,$3,$4,$5,$6) returning *",
    [task.id, lastN + 1, who, w.actor.kind === "agent" ? w.actor.id : null, now.toISOString(), expires.toISOString()],
  );
  const round = r.rows[0] as RoundRow;
  w.emit({ action: "round.claim", projectId: task.project_id, subjectType: "round", subjectId: round.id, payload: { task_id: task.id, task: task.code, n: round.n, actor: who, expires_at: round.expires_at, ...(client ? { client } : {}) } });
  return { round, resumed: false, expired_previous: expiredPrev };
}

async function myRound(w: WriteScope, task: TaskRow): Promise<RoundRow> {
  const cur = await activeRound(w.tx, task.id);
  const who = actorText(w.actor);
  if (!cur) throw new GixError("no_active_round", `${task.code} 没有在做的执行段`, `先领取：task_claim ${task.code}`);
  if (cur.actor !== who) throw new GixError("not_your_round", `${task.code} 第 ${cur.n} 段是 ${cur.actor} 领的`, "只能续期 / 释放 / 汇报自己领的；sessionId 要和领取时一致");
  return cur;
}

export async function renewRound(w: WriteScope, deps: ServiceDeps, taskId: string): Promise<RoundRow> {
  const task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const now = deps.now();
  if (Date.parse(cur.expires_at) <= now.getTime())
    throw new GixError("round_expired", `${task.code} 第 ${cur.n} 段已在 ${new Date(cur.expires_at).toISOString()} 到期`, `重新领取：task_claim ${task.code}（会拿到最新任务包）`);
  const expires = new Date(now.getTime() + deps.config.claimMinutes * 60000);
  const r = await w.tx.query("update round set expires_at = $2, renewed_at = $3 where id = $1 returning *", [cur.id, expires.toISOString(), now.toISOString()]);
  w.emit({ action: "round.renew", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, expires_at: expires.toISOString() } });
  return r.rows[0] as RoundRow;
}

export async function releaseRound(w: WriteScope, deps: ServiceDeps, taskId: string, reason: string): Promise<RoundRow> {
  const task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const r = await w.tx.query("update round set ended_at = $2, end_kind = 'release', report = $3 where id = $1 returning *", [cur.id, deps.now().toISOString(), JSON.stringify({ released_reason: reason })]);
  w.emit({ action: "round.release", projectId: task.project_id, subjectType: "round", subjectId: cur.id, payload: { task_id: task.id, task: task.code, n: cur.n, reason } });
  return r.rows[0] as RoundRow;
}

/** 执行节点：名字智能体自定 + 说明；有在做的执行段就挂上（不要求领取，不拦） */
export async function addMilestone(w: WriteScope, deps: ServiceDeps, taskId: string, name: string, note: string | null) {
  const task = await lockTask(w.tx, taskId);
  const cur = await activeRound(w.tx, task.id);
  const who = actorText(w.actor);
  const r = await w.tx.query(
    "insert into milestone(task_id, round_id, name, note, actor, created_at) values ($1,$2,$3,$4,$5,$6) returning *",
    [task.id, cur && cur.actor === who ? cur.id : null, name, note, who, deps.now().toISOString()],
  );
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  w.emit({ action: "milestone.add", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, name, note, round_n: cur && cur.actor === who ? cur.n : null } });
  return r.rows[0] as { id: string; name: string; note: string | null; created_at: string };
}

export interface ReportInput {
  done: string;
  decisions?: string[];
  remaining?: string;
  mr_url?: string;
  mr_iid?: number;
  source_branch?: string;
  head_sha?: string;
  changed_paths?: string[];
  evidence?: Array<string | Record<string, unknown>>;
  review_findings?: Array<{ text: string; by_kind: "model" | "human"; by: string; conclusion: "open" | "fixed" | "wont_fix" | "out_of_scope"; detail?: string; fix_commit?: string; lead?: string }>;
  /** 放行门：审核修过的有分量的问题一句人话（进审阅页可信度条） */
  review_risk?: string;
  log?: string;
  cost?: Record<string, unknown>;
}

/** 执行段收尾汇报：结束这一段；带 mr_iid 时登记合入请求 ↔ 任务 */
export async function reportRound(w: WriteScope, deps: ServiceDeps, taskId: string, i: ReportInput): Promise<{ round: RoundRow }> {
  const task = await lockTask(w.tx, taskId);
  const cur = await myRound(w, task);
  const r = await w.tx.query("update round set ended_at = $2, end_kind = 'report', report = $3 where id = $1 returning *", [cur.id, deps.now().toISOString(), JSON.stringify(i)]);
  if (i.mr_iid) {
    // F2-1：MR 已登记在别的任务上——那个任务还没关（非 done / dropped）或 MR 已合入 → 拒；改挂只能人用 mr_reassign
    const owner = await w.tx.query<{ code: string; status: string; state: string }>(
      "select t.code, t.status, m.state from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2 and m.task_id <> $3 for update of m",
      [task.project_id, i.mr_iid, task.id],
    );
    const o = owner.rows[0];
    if (o && (!["done", "dropped"].includes(o.status) || o.state === "merged"))
      throw new GixError(
        "bad_input",
        `MR !${i.mr_iid} 已登记在 ${o.code}（${o.state === "merged" ? "已合入" : o.status}），不能改挂到 ${task.code}`,
        `MR !${i.mr_iid} 属于 ${o.code}；确实挂错了要人处理：人用 mr_reassign（project, mr_iid: ${i.mr_iid}, task: ${task.code}, reason）改挂。本次汇报先不带 mr_iid，或给 ${task.code} 另建合入请求`,
        { task: o.code },
      );
    await w.tx.query(
      `insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha) values ($1,$2,$3,$4,$5)
       on conflict (project_id, mr_iid) do update set task_id = excluded.task_id, source_branch = coalesce(excluded.source_branch, task_mr.source_branch),
         head_sha = coalesce(excluded.head_sha, task_mr.head_sha), updated_at = now()`,
      [task.project_id, i.mr_iid, task.id, i.source_branch ?? null, i.head_sha ?? null],
    );
  }
  await w.tx.query("update task set updated_at = now() where id = $1", [task.id]);
  w.emit({
    action: "round.report",
    projectId: task.project_id,
    subjectType: "round",
    subjectId: cur.id,
    payload: { task_id: task.id, task: task.code, n: cur.n, mr_iid: i.mr_iid ?? null, evidence: (i.evidence ?? []).length, review_findings: (i.review_findings ?? []).length, decisions: (i.decisions ?? []).length, duration_ms: deps.now().getTime() - Date.parse(cur.claimed_at), cost: i.cost ?? null },
  });
  return { round: r.rows[0] as RoundRow };
}

/** F2-1：人把 MR 改挂到另一个任务（智能体的 round_report 不许改挂未关闭任务的 MR） */
export async function reassignMr(w: WriteScope, task: TaskRow, mrIid: number, reason: string): Promise<{ mr_iid: number; from: string | null; to: string }> {
  const cur = await w.tx.query<{ code: string; task_id: string }>(
    "select t.code, m.task_id from task_mr m join task t on t.id = m.task_id where m.project_id = $1 and m.mr_iid = $2 for update of m",
    [task.project_id, mrIid],
  );
  const from = cur.rows[0]?.code ?? null;
  if (cur.rows[0]?.task_id === task.id) throw new GixError("bad_input", `MR !${mrIid} 已经登记在 ${task.code}`, "不用改挂");
  await w.tx.query(
    `insert into task_mr(project_id, mr_iid, task_id) values ($1,$2,$3)
     on conflict (project_id, mr_iid) do update set task_id = excluded.task_id, updated_at = now()`,
    [task.project_id, mrIid, task.id],
  );
  w.emit({ action: "task_mr.reassign", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, mr_iid: mrIid, from, to: task.code, reason } });
  return { mr_iid: mrIid, from, to: task.code };
}
