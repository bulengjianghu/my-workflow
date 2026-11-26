import type { Actor } from "../domain/actor.ts";
import { actorText } from "../domain/actor.ts";
import { withTx, type Db, type Tx } from "../db/pool.ts";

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
}

/**
 * 所有写操作的唯一入口：同一事务里写业务表 + 写 event。
 * fn 抛错整体回滚（业务表与 event 都不落）。fn 里不 emit 也会记一条 `op.action`（`op.quiet` 时不记）。
 */
export async function runWrite<T>(db: Db, actor: Actor, op: WriteOp, fn: (w: WriteScope) => Promise<T>): Promise<T> {
  return withTx(db, async (tx) => {
    const events: EventInput[] = [];
    const out = await fn({ tx, actor, emit: (e) => events.push(e) });
    if (events.length === 0 && !op.quiet) events.push({ action: op.action, projectId: op.projectId ?? null });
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
