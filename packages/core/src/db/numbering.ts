import type { Seq } from "../domain/enums.ts";
import type { Tx } from "./pool.ts";

/**
 * 分配对人编号。每项目一套：L-n（线索）、K-n（卡）（K1 起任务号 = GitLab issue 号，不再分配；计数器里旧的 R / B 序列留着不用）；
 * 检查项 C1.. 按任务内分配（scope = 任务 id）。
 * 必须在写事务里调用：upsert 拿行锁，并发事务排队，回滚则编号不消耗。
 */
export async function allocNo(tx: Tx, projectId: string, seq: Seq, scope = ""): Promise<{ no: number; code: string }> {
  if (seq === "C" && !scope) throw new Error("检查项编号必须给任务 id 作 scope");
  const r = await tx.query<{ last: number }>(
    `insert into counter(project_id, seq, scope, last) values ($1, $2, $3, 1)
     on conflict (project_id, seq, scope) do update set last = counter.last + 1
     returning last`,
    [projectId, seq, scope],
  );
  const no = r.rows[0]!.last;
  return { no, code: seq === "C" ? `C${no}` : `${seq}-${no}` };
}
