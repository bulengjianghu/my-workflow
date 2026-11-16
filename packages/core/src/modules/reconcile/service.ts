import picomatch from "picomatch";
import type { ServiceDeps } from "../../context.ts";
import type { Actor } from "../../domain/actor.ts";
import { Project, type Project as ProjectT } from "../../domain/entities.ts";
import type { ReminderKind } from "../../domain/enums.ts";
import { runWrite, type WriteScope } from "../../write/run-write.ts";
import { scanBypass } from "../gate/service.ts";
import { listChecks } from "../evidence/repo.ts";
import { testFilesOf } from "../evidence/service.ts";
import { retryPendingIssues } from "../intake/service.ts";
import { advanceMergedTasks } from "../release/acceptance.ts";

/**
 * 在途对账（G10）：只生成提醒（reminder 表），不进待确认（绕过合入门由 W2 出绕过卡，这里只挂提醒）。
 * 四种：做完未推送 unpushed / 卡住 stuck / 可能过期 maybe_stale / 绕过合入门 gate_bypass。
 * 每次跑：按当前事实算出「该开着的提醒」集合 → 新的开、已有的刷新 last_seen、不再成立的自动关闭（resolved_at）。
 */

export interface ReconcileOptions {
  /** 做完未推送：本地提交距今超过 N 小时 */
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
const ACTIVE_STAGES = ["intake", "plan", "verify_design", "implement", "review_verify"];
const CODE_RE = /(?:^|[^a-z0-9])([rb])-?(\d+)(?![0-9])/i;

const hoursAgo = (now: Date, iso: string) => (now.getTime() - Date.parse(iso)) / 3600000;

/** 先同步 MR 状态（开着的 task_mr 问 GitLab：合入 / 关闭）；统计与「做完未推送」都靠它。 */
async function syncMrs(deps: ServiceDeps, p: ProjectT): Promise<{ merged: number; errors: string[] }> {
  const open = await deps.db.query<{ mr_iid: number; task_id: string }>("select mr_iid, task_id from task_mr where project_id = $1 and state = 'opened'", [p.id]);
  let merged = 0;
  const errors: string[] = [];
  for (const m of open.rows) {
    try {
      const mr = await deps.ports.gitlab.getMr(p.gitlab_path, m.mr_iid);
      if (!mr || mr.state === "opened") continue;
      await runWrite(deps.db, SYSTEM, { action: `mr.${mr.state}`, projectId: p.id }, async (w) => {
        await w.tx.query("update task_mr set state = $3, head_sha = $4, merged_at = $5, updated_at = now() where project_id = $1 and mr_iid = $2", [p.id, m.mr_iid, mr.state, mr.sha, mr.merged_at]);
        w.emit({ action: `mr.${mr.state}`, projectId: p.id, subjectType: "task", subjectId: m.task_id, payload: { task_id: m.task_id, mr_iid: m.mr_iid, head_sha: mr.sha, merged_at: mr.merged_at } });
      });
      if (mr.state === "merged") merged++;
    } catch (e) {
      errors.push(`!${m.mr_iid}：${(e as Error).message}`);
    }
  }
  return { merged, errors };
}

async function wantUnpushed(deps: ServiceDeps, p: ProjectT, o: ReconcileOptions): Promise<Want[]> {
  const repo = p.local_repo_path!;
  const branches = await deps.ports.gitLocal.listBranches(repo);
  const out: Want[] = [];
  const now = deps.now();
  for (const b of branches) {
    if (b.name === p.default_branch || b.ahead <= 0) continue;
    const byMr = await deps.db.query<{ task_id: string }>("select task_id from task_mr where project_id = $1 and source_branch = $2 limit 1", [p.id, b.name]);
    let taskId = byMr.rows[0]?.task_id ?? null;
    if (!taskId) {
      const m = CODE_RE.exec(b.name);
      if (!m) continue;
      const t = await deps.db.query<{ id: string }>("select id from task where project_id = $1 and code = $2", [p.id, `${m[1]!.toUpperCase()}-${Number(m[2])}`]);
      taskId = t.rows[0]?.id ?? null;
    }
    if (!taskId) continue;
    const t = await deps.db.query<{ code: string; stage: string; has_mr: boolean }>(
      "select code, stage, exists(select 1 from task_mr m where m.task_id = t.id) as has_mr from task t where id = $1",
      [taskId],
    );
    const task = t.rows[0]!;
    if (task.has_mr || ["done", "dropped", "shelved"].includes(task.stage)) continue;
    if (hoursAgo(now, b.lastCommitAt) < o.unpushedHours) continue;
    out.push({
      kind: "unpushed",
      key: `branch:${b.name}`,
      taskId,
      detail: { task: task.code, branch: b.name, head: b.head, ahead: b.ahead, upstream: b.upstream, last_commit_at: b.lastCommitAt, text: `${task.code} 分支 ${b.name} 有 ${b.ahead} 个本地提交没进合入请求，最后一次提交 ${b.lastCommitAt}` },
    });
  }
  return out;
}

async function wantStuck(deps: ServiceDeps, p: ProjectT, o: ReconcileOptions): Promise<Want[]> {
  const now = deps.now();
  const r = await deps.db.query(
    `select r.id, r.n, r.kind, r.actor, r.claimed_at, r.renewed_at, r.expires_at, r.task_id, coalesce(t.code, rel.version) as code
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
        text: expired ? `${x.code} 第 ${x.n} 轮（${x.actor}）${expires} 已到期，没汇报也没释放` : `${x.code} 第 ${x.n} 轮（${x.actor}）领取 ${Math.floor(hoursAgo(now, claimed))} 小时还没汇报`,
      },
    });
  }
  return out;
}

async function wantStale(deps: ServiceDeps, p: ProjectT): Promise<Want[]> {
  const repo = p.local_repo_path!;
  const ref = (await deps.ports.gitLocal.revParse(repo, `origin/${p.default_branch}`)) ? `origin/${p.default_branch}` : p.default_branch;
  const tasks = await deps.db.query(
    `select t.id, t.code, t.impact_paths,
            (select row_to_json(pv) from (select impact_paths, locked_at, version from plan_version where task_id = t.id and status = 'locked' limit 1) pv) as plan,
            (select locked_at from verify_design where task_id = t.id and status = 'locked' limit 1) as verify_locked_at
       from task t where t.project_id = $1 and t.stage = any($2)`,
    [p.id, ACTIVE_STAGES],
  );
  const out: Want[] = [];
  for (const t of tasks.rows) {
    const plan = t.plan as { impact_paths: string[]; locked_at: string; version: number } | null;
    const units = (await listChecks(deps.db, t.id)).filter((c) => c.category === "unit" && c.test_fingerprint && c.fingerprint_locked_at);
    const watch: Array<{ what: "plan" | "test"; globs: string[]; since: string; ref: string }> = [];
    if (plan) watch.push({ what: "plan", globs: [...new Set([...(plan.impact_paths ?? []), ...(t.impact_paths ?? [])])], since: new Date(plan.locked_at).toISOString(), ref: `方案 v${plan.version}` });
    for (const c of units) {
      const files = testFilesOf(c);
      if (files.length) watch.push({ what: "test", globs: files, since: new Date(c.fingerprint_locked_at!).toISOString(), ref: `${c.code} 的测试` });
    }
    const hits: Array<{ what: string; ref: string; sha: string; title: string; at: string; files: string[] }> = [];
    for (const wv of watch.filter((x) => x.globs.length)) {
      const ms = wv.globs.map((g) => picomatch(g, { dot: true }));
      for (const c of await deps.ports.gitLocal.logSince(repo, ref, wv.since)) {
        const files = c.files.filter((f) => ms.some((m) => m(f)));
        if (files.length) hits.push({ what: wv.what, ref: wv.ref, sha: c.sha, title: c.title, at: c.authoredAt, files });
      }
    }
    if (!hits.length) continue;
    out.push({
      kind: "maybe_stale",
      key: `task:${t.id}`,
      taskId: t.id,
      detail: { task: t.code, branch: ref, hits, text: `${t.code} 锁定后 ${ref} 上有 ${hits.length} 个别人的提交改了相关文件：${[...new Set(hits.flatMap((h) => h.files))].slice(0, 5).join("、")}` },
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
  // F1-8：MR 已合入 → merge；合入后验收全过 → accept → done
  let advanced: Array<{ task: string; moved: string[] }> = [];
  try {
    advanced = await advanceMergedTasks(deps, p.id);
  } catch (e) {
    errors.push({ what: "advance", message: (e as Error).message });
  }
  // M-6：GitLab 不可达时立项记的「待建」issue，在这里重试
  let issues: { created: string[]; failed: string[] } = { created: [], failed: [] };
  const hasPending = await deps.db.query("select 1 from task_issue_pending p join task t on t.id = p.task_id where t.project_id = $1 limit 1", [p.id]);
  if (hasPending.rows.length) try {
    issues = await runWrite(deps.db, SYSTEM, { action: "reconcile.issue_retry", projectId: p.id }, (w) => retryPendingIssues(w, deps, p));
  } catch (e) {
    errors.push({ what: "issue_retry", message: (e as Error).message });
  }
  const kinds: ReminderKind[] = ["stuck"];
  const wants: Want[] = [...(await wantStuck(deps, p, cfg))];
  if (p.local_repo_path) {
    for (const [kind, fn] of [
      ["unpushed", () => wantUnpushed(deps, p, cfg)],
      ["maybe_stale", () => wantStale(deps, p)],
    ] as const) {
      try {
        wants.push(...(await fn()));
        kinds.push(kind);
      } catch (e) {
        errors.push({ what: kind, message: (e as Error).message });
      }
    }
  }
  let scanned: unknown = null;
  try {
    const b = await wantBypass(deps, p, cfg, opts.forceBypass ?? false);
    wants.push(...b.wants);
    kinds.push("gate_bypass");
    scanned = b.scanned;
  } catch (e) {
    errors.push({ what: "gate_bypass", message: (e as Error).message });
  }
  const res = await runWrite(deps.db, SYSTEM, { action: "reconcile.run", projectId: p.id }, async (w) => {
    const r = await applyWants(w, p, kinds, wants, deps.now());
    w.emit({ action: "reconcile.run", projectId: p.id, subjectType: "project", subjectId: p.id, payload: { kinds, opened: r.opened.length, resolved: r.resolved.length, errors: errors.length } });
    return r;
  });
  return { project: p.key, kinds, ...res, open: wants.map((x) => ({ kind: x.kind, key: x.key, ...x.detail })), mr_merged: mr.merged, advanced, issues, bypass_scan: scanned, errors };
}

/** 对账全部项目（定时任务调） */
export async function reconcileAll(deps: ServiceDeps, o: Partial<ReconcileOptions> = {}, opts: { project?: string; forceBypass?: boolean } = {}) {
  const r = await deps.db.query(opts.project ? "select * from project where key = $1" : "select * from project order by key", opts.project ? [opts.project] : []);
  const out = [];
  for (const row of r.rows) out.push(await reconcileProject(deps, Project.parse(row), o, opts));
  return out;
}
