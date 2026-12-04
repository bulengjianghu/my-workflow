import type { Actor } from "../domain/actor.ts";
import { actorText } from "../domain/actor.ts";
import { withTx, type Db, type Tx } from "../db/pool.ts";
import { GixError } from "../tools/result.ts";

/** 一条 event（审计流水）。 */
export interface EventInput {
  action: string;
  projectId?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  payload?: Record<string, unknown>;
}

export interface WriteScope {
  tx: Tx;
  actor: Actor;
  /** 追加一条 event；一次写操作可以记多条（比如建任务 + 出立项卡）。 */
  emit(e: EventInput): void;
}

export interface WriteOp {
  /** 写操作名，如 lead.record；fn 没 emit 任何 event 时用它补一条 */
  action: string;
  projectId?: string | null;
  requestId?: string | null;
  /**
   * fn 一条都没 emit 时不补记 `action`（默认补）。只给「没事发生就不该留痕」的心跳式写操作用：
   * 对账空跑、门判时没补规则检查项（L-74）。别的写操作不要开，兜底保证每次写都有记录。
   */
  quiet?: boolean;
  /**
   * 这次写允许落在已归档的项目上（PA-D1）。只给归档 / 恢复项目自己的两个操作用；
   * 别的写涉及归档项目一律整体回滚并报 project_archived。
   */
  allowArchived?: boolean;
}

/** 这次写涉及的、已归档的项目（没有返回空数组） */
async function archivedTouched(tx: Tx, ids: Array<string | null | undefined>): Promise<Array<{ key: string; archived_at: string }>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return [];
  const r = await tx.query<{ key: string; archived_at: string }>("select key, archived_at from project where id = any($1::uuid[]) and archived_at is not null order by key", [uniq]);
  return r.rows;
}

/**
 * 所有写操作的唯一入口：同一事务里写业务表 + 写 event。
 * fn 抛错整体回滚（业务表与 event 都不落）。fn 里不 emit 也会记一条 `op.action`（`op.quiet` 时不记）。
 * PA-D1 兜底：事件涉及的任一项目已归档（且 op.allowArchived 没开）→ 抛 project_archived，整体回滚。
 * 写工具的入口另用 repo/project.ts 的 assertProjectActive 早拒绝，好在外部调用之前就给清楚的提示；这里保证漏网的也落不下。
 */
export async function runWrite<T>(db: Db, actor: Actor, op: WriteOp, fn: (w: WriteScope) => Promise<T>): Promise<T> {
  return withTx(db, async (tx) => {
    const events: EventInput[] = [];
    const out = await fn({ tx, actor, emit: (e) => events.push(e) });
    if (events.length === 0 && !op.quiet) events.push({ action: op.action, projectId: op.projectId ?? null });
    if (!op.allowArchived) {
      const archived = await archivedTouched(tx, [op.projectId, ...events.map((e) => e.projectId ?? op.projectId)]);
      if (archived.length)
        throw new GixError("project_archived", `项目 ${archived.map((p) => p.key).join("、")} 已归档，这次写（${op.action}）没有落库`, `归档项目只读，历史照常查；要继续用先恢复：gix3 project unarchive ${archived[0]!.key}`, undefined, "unsupported");
    }
    const who = actorText(actor);
    for (const e of events) {
      await tx.query(
        `insert into event(actor, action, project_id, subject_type, subject_id, payload, request_id)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [who, e.action, e.projectId ?? op.projectId ?? null, e.subjectType ?? null, e.subjectId ?? null, e.payload ?? {}, op.requestId ?? null],
      );
    }
    return out;
  });
}
