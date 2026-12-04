import type { ServiceDeps } from "../../context.ts";
import type { Actor } from "../../domain/actor.ts";
import { Project, type Project as ProjectT } from "../../domain/entities.ts";
import type { ReminderKind } from "../../domain/enums.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { scanBypass } from "../gate/service.ts";
import { advanceMergedTasks } from "../release/acceptance.ts";
import { forgeOf } from "../../forge/index.ts";
import { closeDeskTasks, schedulePostMerge, type DeskClose } from "../arch/post-merge.ts";

/**
 * 在途对账（G10）：只生成提醒（reminder 表），不进待确认（绕过合入门由 W2 出绕过卡，这里只挂提醒）。
 * 精简改造 B5（11-18）：只生成「卡住」stuck（租约到期 / 长时间没汇报）与绕过卡对应的 gate_bypass；
 * 「做完未推送」unpushed、「可能过期」maybe_stale 不再生成，库里还开着的这两类在下次对账时自动关闭（RETIRED_KINDS）。
 * 每次跑：按当前事实算出「该开着的提醒」集合 → 新的开、已有的刷新 last_seen、不再成立的自动关闭（resolved_at）。
 */

export interface ReconcileOptions {
  /** 做完未推送：B5 起不再生成，留着只为兼容已有配置 */
  unpushedHours: number;
  /** 卡住：在途轮次领取后超过 N 小时没汇报 */
  stuckHours: number;
  /** 绕过核对间隔（小时），默认每天一次 */
  bypassEveryHours: number;
}

export const DEFAULT_RECONCILE: ReconcileOptions = { unpushedHours: 4, stuckHours: 4, bypassEveryHours: 24 };

interface Want {
  kind: ReminderKind;
  key: string;
  taskId: string | null;
  cardId?: string | null;
  detail: Record<string, unknown>;
}

const SYSTEM: Actor = { kind: "system", id: "reconcile" };
/** B5 退役的提醒种类：不再生成，开着的下次对账关闭 */
const RETIRED_KINDS: ReminderKind[] = ["unpushed", "maybe_stale"];

const hoursAgo = (now: Date, iso: string) => (now.getTime() - Date.parse(iso)) / 3600000;

/** 先同步 MR 状态（开着的 task_mr 问 GitLab：合入 / 关闭）；统计与「做完未推送」都靠它。 */
async function syncMrs(deps: ServiceDeps, p: ProjectT): Promise<{ merged: number; errors: string[] }> {
  const open = await deps.db.query<{ mr_iid: number; task_id: string }>("select mr_iid, task_id from task_mr where project_id = $1 and state = 'opened'", [p.id]);
  let merged = 0;
  const errors: string[] = [];
  for (const m of open.rows) {
    try {
      const mr = await forgeOf(deps, p).getMr(p.gitlab_path, m.mr_iid);
      if (!mr || mr.state === "opened") continue;
      await runWrite(deps.db, SYSTEM, { action: `mr.${mr.state}`, projectId: p.id }, async (w) => {
        await w.tx.query("update task_mr set state = $3, head_sha = $4, merged_at = $5, updated_at = now() where project_id = $1 and mr_iid = $2", [p.id, m.mr_iid, mr.state, mr.sha, mr.merged_at]);
        w.emit({ action: `mr.${mr.state}`, projectId: p.id, subjectType: "task", subjectId: m.task_id, payload: { task_id: m.task_id, mr_iid: m.mr_iid, head_sha: mr.sha, merged_at: mr.merged_at } });
      });
      if (mr.state === "merged") {
        merged++;
        // 融合 W4 G11：GitLab 上合入的，按合入提交判（base = 合入提交第一父）；没有合入提交（快进合入）按头提交
        const head = mr.merge_commit_sha ?? mr.sha;
        schedulePostMerge(deps, { projectId: p.id, mrIid: m.mr_iid, taskId: m.task_id, base: head ? `${head}^1` : null, head: head ?? null });
      }
    } catch (e) {
      errors.push(`!${m.mr_iid}：${(e as Error).message}`);
    }
  }
  return { merged, errors };
}

async function wantStuck(deps: ServiceDeps, p: ProjectT, o: ReconcileOptions): Promise<Want[]> {
  const now = deps.now();
  const r = await deps.db.query(
    `select r.id, r.n, r.actor, r.claimed_at, r.renewed_at, r.expires_at, r.task_id, coalesce(t.code, rel.version) as code
       from round r left join task t on t.id = r.task_id left join release rel on rel.id = r.release_id
      where r.ended_at is null and coalesce(t.project_id, rel.project_id) = $1`,
    [p.id],
  );
  const out: Want[] = [];
  for (const x of r.rows) {
    const expires = new Date(x.expires_at).toISOString();
    const claimed = new Date(x.claimed_at).toISOString();
    const expired = Date.parse(expires) <= now.getTime();
    const long = hoursAgo(now, claimed) >= o.stuckHours;
    if (!expired && !long) continue;
    out.push({
      kind: "stuck",
      key: `round:${x.id}`,
      taskId: x.task_id,
      detail: {
        task: x.code, n: x.n, actor: x.actor, claimed_at: claimed, expires_at: expires, why: expired ? "expired" : "no_report",
        text: expired ? `${x.code} 第 ${x.n} 段（${x.actor}）${expires} 已到期，没汇报也没释放` : `${x.code} 第 ${x.n} 段（${x.actor}）领取 ${Math.floor(hoursAgo(now, claimed))} 小时还没汇报`,
      },
    });
  }
  return out;
}

async function wantBypass(deps: ServiceDeps, p: ProjectT, o: ReconcileOptions, force: boolean): Promise<{ wants: Want[]; scanned: unknown }> {
  const last = await deps.db.query<{ at: string }>("select at from event where project_id = $1 and action = 'reconcile.bypass_scan' order by id desc limit 1", [p.id]);
  let scanned: unknown = null;
  if (force || !last.rows[0] || hoursAgo(deps.now(), new Date(last.rows[0].at).toISOString()) >= o.bypassEveryHours) {
    scanned = await scanBypass(deps, SYSTEM, { project: p.key });
    await runWrite(deps.db, SYSTEM, { action: "reconcile.bypass_scan", projectId: p.id }, async (w) =>
      w.emit({ action: "reconcile.bypass_scan", projectId: p.id, subjectType: "project", subjectId: p.id, payload: scanned as Record<string, unknown> }),
    );
  }
  const cards = await deps.db.query("select id, code, task_id, subject_id, title from card where project_id = $1 and type = 'bypass' and status = 'pending'", [p.id]);
  return {
    scanned,
    wants: cards.rows.map((c) => ({ kind: "gate_bypass" as const, key: String(c.subject_id), taskId: c.task_id, cardId: c.id, detail: { card: c.code, mr: c.subject_id, text: c.title } })),
  };
}

/** 落提醒：按 kinds 范围对账（没算的种类不动） */
async function applyWants(w: WriteScope, p: ProjectT, kinds: ReminderKind[], wants: Want[], now: Date) {
  const opened: string[] = [];
  const resolved: string[] = [];
  const open = await w.tx.query("select id, kind, dedupe_key from reminder where project_id = $1 and resolved_at is null and kind = any($2)", [p.id, kinds]);
  for (const x of wants) {
    const cur = open.rows.find((r) => r.kind === x.kind && r.dedupe_key === x.key);
    if (cur) {
      await w.tx.query("update reminder set last_seen = $2, detail = $3 where id = $1", [cur.id, now.toISOString(), JSON.stringify(x.detail)]);
      continue;
    }
    const r = await w.tx.query(
      "insert into reminder(project_id, kind, task_id, dedupe_key, detail, card_id, first_seen, last_seen) values ($1,$2,$3,$4,$5,$6,$7,$7) returning id",
      [p.id, x.kind, x.taskId, x.key, JSON.stringify(x.detail), x.cardId ?? null, now.toISOString()],
    );
    w.emit({ action: "reminder.open", projectId: p.id, subjectType: "reminder", subjectId: r.rows[0].id, payload: { kind: x.kind, key: x.key, task_id: x.taskId, ...x.detail } });
    opened.push(`${x.kind}:${x.key}`);
  }
  for (const r of open.rows) {
    if (wants.some((x) => x.kind === r.kind && x.key === r.dedupe_key)) continue;
    await w.tx.query("update reminder set resolved_at = $2 where id = $1", [r.id, now.toISOString()]);
    w.emit({ action: "reminder.resolve", projectId: p.id, subjectType: "reminder", subjectId: r.id, payload: { kind: r.kind, key: r.dedupe_key } });
    resolved.push(`${r.kind}:${r.dedupe_key}`);
  }
  return { opened, resolved };
}

export async function reconcileProject(deps: ServiceDeps, p: ProjectT, o: Partial<ReconcileOptions> = {}, opts: { forceBypass?: boolean } = {}) {
  const cfg = { ...DEFAULT_RECONCILE, ...o };
  const errors: Array<{ what: string; message: string }> = [];
  const mr = await syncMrs(deps, p);
  errors.push(...mr.errors.map((m) => ({ what: "mr_sync", message: m })));
  // F1-8：MR 已合入 → merged；合入后验收全过 → done
  let advanced: Array<{ task: string; moved: string[] }> = [];
  try {
    advanced = await advanceMergedTasks(deps, p.id);
  } catch (e) {
    errors.push({ what: "advance", message: (e as Error).message });
  }
  // 65 号 C-1：合入后自建的说明书任务没有合入请求，执行机在描述分支上找带 GIX-Task 的提交收尾
  let deskClosed: DeskClose[] = [];
  try {
    deskClosed = (await closeDeskTasks(deps, p.id)).filter((x) => x.done);
  } catch (e) {
    errors.push({ what: "desk_task", message: (e as Error).message });
  }
  // B5：退役的种类也纳入对账范围、但不产生 want → 还开着的自动关闭
  const kinds: ReminderKind[] = ["stuck", ...RETIRED_KINDS];
  const wants: Want[] = [...(await wantStuck(deps, p, cfg))];
  let scanned: unknown = null;
  try {
    const b = await wantBypass(deps, p, cfg, opts.forceBypass ?? false);
    wants.push(...b.wants);
    kinds.push("gate_bypass");
    scanned = b.scanned;
  } catch (e) {
    errors.push({ what: "gate_bypass", message: (e as Error).message });
  }
  // L-74：空跑（没开 / 关提醒、没出错）不记事件，审计日志只记状态变化
  const res = await runWrite(deps.db, SYSTEM, { action: "reconcile.run", projectId: p.id, quiet: true }, async (w) => {
    const r = await applyWants(w, p, kinds, wants, deps.now());
    if (r.opened.length || r.resolved.length || errors.length) w.emit({ action: "reconcile.run", projectId: p.id, subjectType: "project", subjectId: p.id, payload: { kinds, opened: r.opened.length, resolved: r.resolved.length, errors: errors.length } });
    return r;
  });
  return { project: p.key, kinds, ...res, open: wants.map((x) => ({ kind: x.kind, key: x.key, ...x.detail })), mr_merged: mr.merged, advanced, desk_closed: deskClosed.map((x) => ({ task: x.task, commit: x.commit })), bypass_scan: scanned, errors };
}

/** 对账全部项目（定时任务调）。PA-D1：归档项目跳过——它们只读，对账要写的 MR 状态、提醒对它们也落不下。 */
export async function reconcileAll(deps: ServiceDeps, o: Partial<ReconcileOptions> = {}, opts: { project?: string; forceBypass?: boolean } = {}) {
  // 指定的项目已归档时查询结果是空的，调用方（reconcile_run 工具）自己按「找不到项目」报
  const r = await deps.db.query(
    opts.project ? "select * from project where key = $1 and archived_at is null" : "select * from project where archived_at is null order by key",
    opts.project ? [opts.project] : [],
  );
  const out = [];
  for (const row of r.rows) out.push(await reconcileProject(deps, Project.parse(row), o, opts));
  return out;
}
