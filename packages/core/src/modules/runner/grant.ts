import type { ToolCtx } from "../../context.ts";
import { actorText } from "../../domain/actor.ts";
import { getProject } from "../../repo/project.ts";
import type { Queryable } from "../../db/pool.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { loadTask } from "../evidence/repo.ts";

/**
 * 副作用常驻授权（精简改造 B3）：人登记「某项目（可细到任务 + 检查项）允许某种副作用」。
 * check_run 遇副作用：每个副作用都有有效授权覆盖 → 直接跑；否则仍出发问卡。只给人。
 */

export const grantCode = (id: string): string => `RG-${id.slice(0, 8)}`;

interface GrantRow {
  id: string;
  project_id: string;
  task_id: string | null;
  task_code: string | null;
  check_code: string | null;
  effect: string;
  reason: string;
  granted_by: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface GrantView {
  grant: string;
  project: string;
  task: string | null;
  check: string | null;
  effect: string;
  reason: string;
  granted_by: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

const iso = (v: string | Date | null): string | null => (v == null ? null : new Date(v).toISOString());

const viewOf = (projectKey: string, g: GrantRow): GrantView => ({
  grant: grantCode(g.id),
  project: projectKey,
  task: g.task_code,
  check: g.check_code,
  effect: g.effect,
  reason: g.reason,
  granted_by: g.granted_by,
  created_at: iso(g.created_at)!,
  revoked_at: iso(g.revoked_at),
  revoked_by: g.revoked_by,
});

const SELECT = `select g.*, t.code as task_code from runner_grant g left join task t on t.id = g.task_id`;

/** 副作用值是否被授权关键词覆盖：相等或包含（关键词「出声」覆盖「会出声」） */
export const effectCovered = (sideEffect: string, keyword: string): boolean => {
  const s = sideEffect.trim();
  const k = keyword.trim();
  return !!k && (s === k || s.includes(k));
};

export interface StandingConsent {
  via: "standing";
  grant: string;
  by: string;
  at: string;
  reason: string;
  /** 不止一条授权才覆盖全时列全 */
  grants?: Array<{ grant: string; effect: string; by: string; at: string }>;
}

/**
 * 找能覆盖全部副作用的有效授权；有任何一个副作用没被覆盖 → null（仍出发问卡）。
 * lock：在开跑事务里传 true，对候选授权行 `for update`——撤销也是 update 同一行，二者按数据库顺序生效：
 * 撤销先提交 → 这里读不到它；这里先锁住 → 撤销等开跑事务提交后才生效（Codex 审核 F8）。
 */
export async function standingConsent(q: Queryable, projectId: string, taskId: string, checkCode: string, effects: string[], opts: { lock?: boolean } = {}): Promise<StandingConsent | null> {
  if (!effects.length) return null;
  const r = await q.query<GrantRow>(
    `${SELECT} where g.project_id = $1 and g.revoked_at is null
       and (g.task_id is null or g.task_id = $2) and (g.check_code is null or g.check_code = $3)
     order by g.created_at${opts.lock ? " for update of g" : ""}`,
    [projectId, taskId, checkCode],
  );
  const used: GrantRow[] = [];
  for (const e of effects) {
    const g = r.rows.find((x) => effectCovered(e, x.effect));
    if (!g) return null;
    if (!used.includes(g)) used.push(g);
  }
  const first = used[0]!;
  return {
    via: "standing",
    grant: grantCode(first.id),
    by: first.granted_by,
    at: iso(first.created_at)!,
    reason: first.reason,
    ...(used.length > 1 ? { grants: used.map((g) => ({ grant: grantCode(g.id), effect: g.effect, by: g.granted_by, at: iso(g.created_at)! })) } : {}),
  };
}

export interface AllowInput {
  project: string;
  effect: string;
  reason: string;
  task?: string;
  check?: string;
}

export async function allowEffect(ctx: ToolCtx, i: AllowInput): Promise<GrantView & { check_exists: boolean | null }> {
  const effect = i.effect.trim();
  if (!effect) throw new GixError("bad_input", "副作用关键词不能为空", "如 --effect 出声（与检查项 run.side_effects 的值匹配）");
  // 给了范围就不能是空的：空任务 / 空检查项若当成没给，授权会静默扩大到全任务 / 全项目（Codex 审核 F7）
  if (i.task !== undefined && !i.task.trim()) throw new GixError("bad_input", "task 是空的", "要授权全项目就别传 task；要限定任务就给任务号，如 #104");
  if (i.check !== undefined && !i.check.trim()) throw new GixError("bad_input", "check 是空的", "要授权整个任务就别传 check；要限定检查项就给编号，如 C5");
  if (i.check && !i.task) throw new GixError("bad_input", "给了检查项没给任务", "检查项编号按任务算：同时给 task（如 #104）和 check（如 C5）；不给任务 = 全项目");
  const lt = i.task ? await loadTask(ctx.deps.db, i.project, i.task.trim()) : null;
  const project = lt?.project ?? (await getProject(ctx.deps.db, i.project));
  const task = lt?.task ?? null;
  const checkCode = i.check ? i.check.trim().toUpperCase() : null;
  let checkExists: boolean | null = null;
  if (task && checkCode) {
    const c = await ctx.deps.db.query(`select 1 from "check" where task_id = $1 and code = $2 and status = 'active'`, [task.id, checkCode]);
    checkExists = !!c.rows[0];
  }
  const by = actorText(ctx.actor);
  const row = await runWrite(ctx.deps.db, ctx.actor, { action: "runner.grant", projectId: project.id, requestId: ctx.requestId }, async (w) => {
    const r = await w.tx.query<GrantRow>(
      `insert into runner_grant(project_id, task_id, check_code, effect, reason, granted_by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning *, null::text as task_code`,
      [project.id, task?.id ?? null, checkCode, effect, i.reason, by, ctx.deps.now().toISOString()],
    );
    const g = { ...r.rows[0]!, task_code: task?.code ?? null };
    w.emit({
      action: "runner.grant",
      projectId: project.id,
      subjectType: "runner_grant",
      subjectId: g.id,
      payload: { grant: grantCode(g.id), task_id: task?.id ?? null, task: task?.code ?? null, check: checkCode, effect, reason: i.reason, granted_by: by },
    });
    return g;
  });
  return { ...viewOf(project.key, row), check_exists: checkExists };
}

export async function listGrants(ctx: ToolCtx, i: { project: string; include_revoked?: boolean }): Promise<GrantView[]> {
  const project = await getProject(ctx.deps.db, i.project);
  const r = await ctx.deps.db.query<GrantRow>(`${SELECT} where g.project_id = $1 and ($2::boolean is true or g.revoked_at is null) order by g.created_at desc`, [project.id, i.include_revoked ?? null]);
  return r.rows.map((g) => viewOf(project.key, g));
}

export async function revokeGrant(ctx: ToolCtx, i: { grant: string; reason?: string }): Promise<GrantView> {
  const s = i.grant.trim().replace(/^RG-/i, "").toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(s)) throw new GixError("bad_input", `授权号格式不对：${i.grant}`, "授权号形如 RG-1a2b3c4d（gix3 runner list <项目> 看）");
  const r = await ctx.deps.db.query<GrantRow & { project_key: string }>(
    `select g.*, t.code as task_code, p.key as project_key from runner_grant g left join task t on t.id = g.task_id join project p on p.id = g.project_id where g.id::text like $1`,
    [`${s}%`],
  );
  if (r.rows.length > 1) throw new GixError("bad_input", `授权号 ${i.grant} 对上了不止一条`, "给更长的授权号");
  const g = r.rows[0];
  if (!g) throw notFound(`授权 ${i.grant}`, "gix3 runner list <项目> 看有哪些授权");
  if (g.revoked_at) throw new GixError("conflict", `${grantCode(g.id)} 已在 ${iso(g.revoked_at)} 撤销（${g.revoked_by ?? "—"}）`, "不用再撤");
  const by = actorText(ctx.actor);
  const at = ctx.deps.now().toISOString();
  await runWrite(ctx.deps.db, ctx.actor, { action: "runner.revoke", projectId: g.project_id, requestId: ctx.requestId }, async (w) => {
    const u = await w.tx.query(`update runner_grant set revoked_at = $2, revoked_by = $3 where id = $1 and revoked_at is null`, [g.id, at, by]);
    if (!u.rowCount) throw new GixError("conflict", `${grantCode(g.id)} 刚被撤销`, "不用再撤");
    w.emit({
      action: "runner.revoke",
      projectId: g.project_id,
      subjectType: "runner_grant",
      subjectId: g.id,
      payload: { grant: grantCode(g.id), task: g.task_code, check: g.check_code, effect: g.effect, revoked_by: by, reason: i.reason ?? null },
    });
  });
  return viewOf(g.project_key, { ...g, revoked_at: at, revoked_by: by });
}
