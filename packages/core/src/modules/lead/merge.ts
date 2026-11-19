import { Lead, type Project } from "../../domain/entities.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { lockTask, taskRef, type TaskRow } from "../task/repo.ts";

/**
 * 线索并入进行中的任务（gix#10011 / L-28）：原来 intake_draft link 到已有任务时静默返回成功、线索仍待立项、范围不变。
 * 一个事务里：task_lead 关联、线索 merged + merged_into、任务范围「做什么」追加、事件 lead.merge（每条线索）与 task.scope_append（一次）。
 * 锁顺序（所有立项 / 并入入口统一）：立项卡 → 线索（按编号）→ 任务，避免互相等锁（Codex RV-18c38571 03058b18）。
 * updates 关注这两类事件：领过这个任务的智能体在新动静里收到；任务页过程时间线出「并入线索 … 范围追加 …」。
 */

const STATUS_LABEL: Record<string, string> = { merged: "已合入", done: "完成", dropped: "不做", shelved: "先放着" };

/** 线索默认追加成的范围条目：有结论用结论，否则原话第一句（截 80 字） */
export function scopeItemOf(l: Pick<Lead, "code" | "text" | "conclusion">): string {
  const src = (l.conclusion ?? l.text).replace(/\s+/g, " ").trim();
  const first = src.split(/(?<=[。！？!?；;])/)[0] ?? src;
  const s = first.length > 80 ? `${first.slice(0, 79)}…` : first;
  return `${s}（并入 ${l.code}）`;
}

/**
 * 事务里按编号顺序锁线索并返回最新行（已锁过的再锁不阻塞）。
 * 用 FOR NO KEY UPDATE：只挡别的改写，不挡别处写 duplicate_of 等外键时对这行的 KEY SHARE 检查，
 * 不会和 lead_mark_duplicate 互等（Codex RV-9357e3cc 93917538）；本模块对线索的更新都不改键列。
 */
export async function lockLeads(w: WriteScope, ids: string[]): Promise<Lead[]> {
  if (!ids.length) return [];
  const r = await w.tx.query("select * from lead where id = any($1) order by no for no key update", [ids]);
  return r.rows.map((x) => Lead.parse(x));
}

/** 校验线索能并入：待立项、同项目、不在待定的立项卡里 */
export async function assertMergeable(w: WriteScope, project: Project, leads: Lead[], ownCard: string | null = null, ownBack: string | null = null): Promise<void> {
  for (const l of leads) {
    if (l.project_id !== project.id) throw new GixError("bad_input", `${l.code} 不是本项目的线索`, "只能并入同项目线索");
    if (l.status !== "pending") throw new GixError("lead_not_pending", `${l.code} 已是「${l.status}」`, "只能并入待立项的线索；用 lead_list 看状态");
    const other = await w.tx.query<{ code: string }>(
      "select code from card where project_id = $1 and type = 'intake' and status in ('pending','revise') and payload->'draft'->'lead_codes' ? $2 and ($3::text is null or code <> $3) limit 1",
      [project.id, l.code, ownCard],
    );
    if (other.rows[0]) throw new GixError("lead_not_pending", `${l.code} 已在立项卡 ${other.rows[0].code} 里`, `等 ${other.rows[0].code} 拍板，或带 card 重写那张卡时去掉它`);
    // P2：线索并入在做的任务要先回开始门授权；待授权期间这条线索不能再并到别处
    const back = await w.tx.query<{ code: string }>(
      "select code from card where project_id = $1 and type = 'back' and status = 'pending' and payload->'lead'->'leads' ? $2 and ($3::text is null or code <> $3) limit 1",
      [project.id, l.code, ownBack],
    );
    if (back.rows[0]) throw new GixError("lead_not_pending", `${l.code} 已在回开始门的提案 ${back.rows[0].code} 里等授权`, `等人答 ${back.rows[0].code}；没答就按原约定合入时这笔提案作废，线索回到待立项`);
  }
}

export interface MergeResult {
  task: TaskRow;
  ref: string;
  leads: string[];
  added: string[];
  /** 正在做这个任务的执行段（有人领着时）：会在 updates 里收到 */
  active_round: { n: number; actor: string } | null;
}

export async function mergeLeadsIntoTask(w: WriteScope, project: Project, task0: TaskRow, leads: Lead[], scopeDo?: string[], ownCard: string | null = null, ownBack: string | null = null): Promise<MergeResult> {
  if (!leads.length) throw new GixError("bad_input", "没给要并入的线索", "leads 填 L-n");
  // 先按编号锁线索、读最新状态（Codex RV-efa4919b ba60fbc8：并发下同一线索不能并进两个任务），再锁任务
  leads = await lockLeads(w, leads.map((l) => l.id));
  await assertMergeable(w, project, leads, ownCard, ownBack);
  const task = await lockTask(w.tx, task0.id);
  const ref = taskRef(project.key, task);
  if (task.status !== "open")
    throw new GixError("task_closed", `${ref} 已是「${STATUS_LABEL[task.status] ?? task.status}」，不能再并入线索`, "只能并进进行中的任务；这件事要另做就走立项（intake_draft）");
  const added = (scopeDo?.length ? scopeDo : leads.map(scopeItemOf)).map((s) => s.trim()).filter(Boolean);
  const cur = task.scope ?? {};
  const doList = [...(cur.do ?? [])];
  for (const a of added) if (!doList.includes(a)) doList.push(a);
  await w.tx.query("update task set scope = $2, updated_at = now() where id = $1", [task.id, JSON.stringify({ ...cur, do: doList })]);
  for (const l of leads) {
    await w.tx.query("insert into task_lead(task_id, lead_id) values ($1, $2) on conflict do nothing", [task.id, l.id]);
    const u = await w.tx.query("update lead set status = 'merged', merged_into = $2, updated_at = now() where id = $1 and status = 'pending'", [l.id, task.id]);
    if (!u.rowCount) throw new GixError("lead_not_pending", `${l.code} 已不是待立项（可能刚被并入别处）`, "用 lead_get 看它现在的去向");
    w.emit({ action: "lead.merge", projectId: project.id, subjectType: "lead", subjectId: l.id, payload: { lead: l.code, task_id: task.id, task: task.code, ref, into_open_task: true } });
  }
  const r = await w.tx.query<{ n: number; actor: string }>("select n, actor from round where task_id = $1 and ended_at is null order by n desc limit 1", [task.id]);
  w.emit({
    action: "task.scope_append",
    projectId: project.id,
    subjectType: "task",
    subjectId: task.id,
    payload: { task_id: task.id, task: task.code, ref, leads: leads.map((l) => l.code), added, active_round: r.rows[0] ?? null },
  });
  return { task: await lockTask(w.tx, task.id), ref, leads: leads.map((l) => l.code), added, active_round: r.rows[0] ?? null };
}
