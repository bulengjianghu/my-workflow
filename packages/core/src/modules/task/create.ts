import type { CoreConfig, ServiceDeps } from "../../context.ts";
import { actorText } from "../../domain/actor.ts";
import type { Lead, Project } from "../../domain/entities.ts";
import type { Severity, TaskKind } from "../../domain/enums.ts";
import type { GlIssue } from "../../ports/gitlab.ts";
import { PortError } from "../../ports/index.ts";
import { GixError, notFound } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { assertProjectActive } from "../../repo/project.ts";
import { lockTask, resolveIssueRef, taskRef, TaskRow } from "./repo.ts";
import { forgeName, forgeOf } from "../../forge/index.ts";

/**
 * 任务 = 托管端上的 issue（K1，X9；GitLab / GitHub / 本地托管，GH-D1）。已有 issue 直接建任务（不出立项卡）；线索没 issue 时立项卡确认后先建 issue 再走这里。
 * 托管端上只写一条评论：GIX 任务页链接 + 一行状态（状态变了改这条评论）。
 */

/** issue 标签里有 bug / defect / 缺陷 / 故障 → 缺陷，否则需求 */
export const kindFromLabels = (labels: readonly string[]): TaskKind => (labels.some((l) => /bug|defect|缺陷|故障/i.test(l)) ? "defect" : "requirement");

/** 审阅页地址（原型第 4 版 Z3：#/tasks/<项目>-<iid>） */
export const taskPageUrl = (cfg: Pick<CoreConfig, "publicUrl">, projectKey: string, t: Pick<TaskRow, "code" | "issue_iid">): string =>
  `${cfg.publicUrl.replace(/\/$/, "")}/ui/#/tasks/${projectKey}-${t.issue_iid ?? encodeURIComponent(t.code)}`;

export const ISSUE_NOTE_HEAD = "**GIX 任务页**";
export const issueNoteBody = (url: string, line: string) => `${ISSUE_NOTE_HEAD}：${url}\n\n状态：${line}`;

/**
 * 写 / 改 issue 上那条评论（不抛：GitLab 不通时记事件 task.issue_note_failed，下次状态变化再试）。
 * 必须在写事务里调。
 */
export async function syncIssueNote(w: WriteScope, deps: ServiceDeps, project: Project, task: Pick<TaskRow, "id" | "project_id" | "code" | "issue_iid" | "issue_note_id">, line: string): Promise<void> {
  if (!task.issue_iid) return;
  const body = issueNoteBody(taskPageUrl(deps.config, project.key, task), line);
  try {
    let id = task.issue_note_id;
    if (id) {
      const n = await forgeOf(deps, project).updateIssueNote(project.gitlab_path, task.issue_iid, Number(id), body);
      if (!n) id = null;
    }
    if (!id) {
      const n = await forgeOf(deps, project).addIssueNote(project.gitlab_path, task.issue_iid, body);
      id = String(n.id);
      await w.tx.query("update task set issue_note_id = $2 where id = $1", [task.id, id]);
    }
    w.emit({ action: "task.issue_note", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, note_id: id, line } });
  } catch (e) {
    if (!(e instanceof PortError)) throw e;
    w.emit({ action: "task.issue_note_failed", projectId: task.project_id, subjectType: "task", subjectId: task.id, payload: { task_id: task.id, task: task.code, line, error: e.message } });
  }
}

export interface CreateFromIssueOpts {
  kind?: TaskKind;
  leads?: Lead[];
  dependsOn?: Array<Pick<TaskRow, "id">>;
  summary?: string | null;
  scope?: { do?: string[]; not?: string[] };
  priority?: { level: "high" | "medium" | "low"; reason: string } | null;
  severity?: Severity | null;
  paths?: string[];
  /** 从哪来：task_open / task_claim / intake（立项不出卡直接建）/ card（人确认立项卡后建） */
  via: "open" | "claim" | "intake" | "card" | "post_merge";
}

/**
 * 按 issue 建任务（同项目同 issue 已有任务就返回它，created=false，线索不动——由调用方决定是否并入）。必须在写事务里调。
 * 先插后查（on conflict do nothing）：没有「查无任务 → 插入」之间的竞争窗口（Codex RV-18c38571 9b9c2398 / RV-4902afc2 1acba243）。
 */
export async function createTaskFromIssue(w: WriteScope, deps: ServiceDeps, project: Project, issue: GlIssue, o: CreateFromIssueOpts): Promise<{ task: TaskRow; created: boolean }> {
  const kind = o.kind ?? kindFromLabels(issue.labels);
  const r = await w.tx.query(
    `insert into task(project_id, no, code, kind, title, issue_iid, issue_url, summary, scope, priority, priority_reason, severity, impact_paths, status, created_by, created_via)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open',$14,$15) on conflict do nothing returning *`,
    [
      project.id, issue.iid, `#${issue.iid}`, kind, issue.title, issue.iid, issue.web_url || null, o.summary ?? null, JSON.stringify(o.scope ?? {}),
      o.priority?.level ?? null, o.priority?.reason ?? null, o.severity ?? null, o.paths ?? [], actorText(w.actor), o.via,
    ],
  );
  // 先查后插之间别的会话建成了同一 issue 的任务（唯一约束冲突）：按已存在返回，交给调用方处理（Codex RV-18c38571 9b9c2398）
  if (!r.rows[0]) {
    const again = await w.tx.query("select * from task where project_id = $1 and issue_iid = $2", [project.id, issue.iid]);
    if (!again.rows[0]) throw new GixError("conflict", `建任务冲突：${project.key}#${issue.iid}`, "稍后重试");
    return { task: TaskRow.parse(again.rows[0]), created: false };
  }
  const task = TaskRow.parse(r.rows[0]);
  await w.tx.query("insert into task_issue(task_id, role, issue_iid, issue_url) values ($1, 'main', $2, $3) on conflict do nothing", [task.id, issue.iid, issue.web_url || null]);
  for (const d of o.dependsOn ?? []) {
    if (d.id === task.id) throw new GixError("bad_input", "任务不能依赖自己", "depends_on 去掉自己");
    await w.tx.query("insert into task_dependency(task_id, depends_on) values ($1, $2) on conflict do nothing", [task.id, d.id]);
  }
  for (const l of o.leads ?? []) {
    await w.tx.query("insert into task_lead(task_id, lead_id) values ($1, $2) on conflict do nothing", [task.id, l.id]);
    // 带 pending 条件原子更新：并发下同一线索不会被并进两个任务（Codex RV-efa4919b ba60fbc8）
    const u = await w.tx.query("update lead set status = 'merged', merged_into = $2, updated_at = now() where id = $1 and status = 'pending'", [l.id, task.id]);
    if (!u.rowCount) throw new GixError("lead_not_pending", `${l.code} 已不是待立项（可能刚被并入别处）`, "用 lead_get 看它现在的去向");
    w.emit({ action: "lead.merge", projectId: project.id, subjectType: "lead", subjectId: l.id, payload: { lead: l.code, task_id: task.id, task: task.code } });
  }
  w.emit({
    action: "task.create",
    projectId: project.id,
    subjectType: "task",
    subjectId: task.id,
    payload: { task_id: task.id, task: task.code, ref: taskRef(project.key, task), kind, via: o.via, issue_iid: issue.iid, leads: (o.leads ?? []).map((l) => l.code), ...(selfMadeOf(task) ? { self_made: true } : {}) },
  });
  await syncIssueNote(w, deps, project, task, "GIX 已接手 · 进行中");
  return { task: await lockTask(w.tx, task.id), created: true };
}

/**
 * 任务参数 → 任务；任务还没有但托管端上有这个 issue → 直接建任务（K1-D2：task_open 与 task_claim 都走这里）。
 * 参数认不出 / 不是 issue 号（旧编号）时返回 null，调用方按旧编号找。
 */
export async function ensureTaskForIssue(w: WriteScope, deps: ServiceDeps, ref: string, projectKey: string | null | undefined, o: Omit<CreateFromIssueOpts, "via"> & { via: CreateFromIssueOpts["via"] }): Promise<{ task: TaskRow; project: Project; created: boolean } | null> {
  const ir = await resolveIssueRef(w.tx, ref, projectKey);
  if (!ir) return null;
  // PA-D1：归档项目只读；开任务 / 领取都是写，动手之前就说清楚
  assertProjectActive(ir.project);
  const ex = await w.tx.query("select * from task where project_id = $1 and issue_iid = $2", [ir.project.id, ir.iid]);
  if (ex.rows[0]) return { task: TaskRow.parse(ex.rows[0]), project: ir.project, created: false };
  const where = forgeName(ir.project);
  let issue: GlIssue | null;
  try {
    issue = await forgeOf(deps, ir.project).getIssue(ir.project.gitlab_path, ir.iid);
  } catch (e) {
    if (e instanceof PortError) throw new GixError("port_error", `读不到 ${where} 上的 issue ${ir.project.key}#${ir.iid}：${e.message}`, ir.project.forge === "github" ? "GitHub 恢复可达 / 令牌有效后重试；任务要按 issue 建，读不到 issue 就建不了" : "GitLab 恢复可达（内网 / NO_PROXY）后重试；任务要按 issue 建，读不到 issue 就建不了");
    throw e;
  }
  if (!issue) throw notFound(`${where} 上的 issue ${ir.project.key}#${ir.iid}`, `核对 issue 号（项目 ${ir.project.gitlab_path}）；还没有 issue 的事先录线索再立项（lead_record → intake_draft）`);
  if (issue.state === "closed") throw new GixError("bad_input", `issue ${ir.project.key}#${ir.iid} 已关闭`, `关闭的 issue 不建任务；要做先在 ${where} 上重开`);
  const out = await createTaskFromIssue(w, deps, ir.project, issue, o);
  return { ...out, project: ir.project };
}

/* ───────── 智能体自建（gix#10011，K-20 q1 = visible：不硬拦，标出来、人能留着或不做） ───────── */

export const VIA_LABEL: Record<string, string> = { open: "task_open 建", claim: "领 issue 时顺手建", intake: "立项时直接建（没出立项卡）", card: "人确认立项卡后建", post_merge: "合入后发现说明书过期自建" };

export interface SelfMade {
  by: string;
  /** 建任务的时间（「等你」里算等了多久） */
  at: string;
  via: string | null;
  via_label: string;
  /** 人看过（留着）；null = 还没看，进「等你」 */
  ack: { at: string; by: string } | null;
}

/**
 * 建任务的是智能体 = 智能体自建。人确认立项卡后建的（created_via = card）不算：
 * 哪怕是智能体在对话里按人的原话代录确认（card_decide via=chat，事务身份是智能体），任务也是人发起的（Codex RV-efa4919b 5580aeff）。
 */
export function selfMadeOf(t: Pick<TaskRow, "created_by" | "created_at" | "created_via" | "self_made_ack_at" | "self_made_ack_by">): SelfMade | null {
  if (!t.created_by.startsWith("agent:") || t.created_via === "card") return null;
  return {
    by: t.created_by,
    at: String(t.created_at),
    via: t.created_via ?? null,
    via_label: t.created_via ? (VIA_LABEL[t.created_via] ?? t.created_via) : "智能体建",
    ack: t.self_made_ack_at ? { at: String(t.self_made_ack_at), by: t.self_made_ack_by ?? "" } : null,
  };
}
