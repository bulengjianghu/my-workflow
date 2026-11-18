import type { ServiceDeps } from "../../context.ts";
import type { Project } from "../../domain/entities.ts";
import type { GlCommitState } from "../../ports/gitlab.ts";
import { runWrite } from "../../write/run-write.ts";
import { taskPageUrl } from "../task/create.ts";
import { forgeOf } from "../../forge/index.ts";

/**
 * 合入门回写 GitLab（K3，X8 / 拍板 4：GIX 服务端暂不部署，CI runner 连不到 GIX）：
 * GIX 判完给 MR 头提交写 commit status `gix/gate`（success / failed，判定中 pending），并在 MR 上写 / 改同一条 GIX 备注；
 * CI 模板 deploy/ci/gix-gate.gitlab-ci.yml 的 job 读这个 status。写失败不影响判定，只记事件并在 task_get 里暴露。
 */

export const GATE_STATUS_NAME = "gix/gate";
export const MR_NOTE_HEAD = "**GIX 合入门**";

export interface GateMissingLike {
  kind: string;
  ref: string;
  state?: string;
  reason: string;
}

const KIND_TEXT: Record<string, string> = { check: "检查项", rule: "规则要求", review_finding: "审核意见", review_run: "交叉审核", dependency: "依赖", env: "环境", pipeline: "流水线" };

/** 审阅页地址：config.reviewBaseUrl（可配）优先，否则服务地址 */
export const reviewPageUrl = (deps: ServiceDeps, projectKey: string, t: { code: string; issue_iid: number | null }): string =>
  taskPageUrl({ publicUrl: deps.config.reviewBaseUrl ?? deps.config.publicUrl }, projectKey, t);

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function statusDescription(pass: boolean, missing: GateMissingLike[], version: string): string {
  if (pass) return `GIX 门：通过（版本 ${version}），等人看审阅页后在 GitLab 合入`;
  const items = missing.map((m) => `${KIND_TEXT[m.kind] ?? m.kind} ${m.ref}`).join("、");
  return cut(`GIX 门：还不能合，缺 ${missing.length} 项：${items}`, 255);
}

export function mrNoteBody(o: { pass: boolean; head: string; version: string; missing: GateMissingLike[]; url: string; at: string }): string {
  const lines = [
    o.pass
      ? `${MR_NOTE_HEAD}：通过 · GIX 通过 · 版本 ${o.version}（头提交 ${o.head.slice(0, 8)}）`
      : `${MR_NOTE_HEAD}：还不能合（头提交 ${o.head.slice(0, 8)}），缺 ${o.missing.length} 项`,
    "",
  ];
  if (!o.pass) {
    for (const m of o.missing.slice(0, 20)) lines.push(`- [${KIND_TEXT[m.kind] ?? m.kind}] ${m.ref}${m.state ? `（${m.state}）` : ""}：${cut(m.reason.replace(/\n/g, " "), 160)}`);
    if (o.missing.length > 20) lines.push(`- 还有 ${o.missing.length - 20} 项，见审阅页`);
    lines.push("");
  }
  lines.push(`合入审阅页：${o.url}`, "", `判定时间：${o.at}。这条备注由 GIX 自动更新；能不能合以提交状态 \`${GATE_STATUS_NAME}\` 为准（CI job gix-gate 读它），合入由人在 GitLab 点。`);
  return lines.join("\n");
}

export interface GitlabSync {
  at: string;
  /** ok = 提交状态确实写上了（适配层对 404 / 非 2xx 抛错；Codex 审核 r3 H6）；没写上时 hint 给重试办法 */
  status: { ok: boolean; state: GlCommitState; sha: string; error?: string; hint?: string };
  note: { ok: boolean; id: string | null; action?: "created" | "updated"; error?: string; hint?: string };
  /** 判定开始时写的 pending */
  pending?: { ok: boolean; error?: string };
}

/** 提交状态没写上时的重试提示（门判本身已落库，不受影响） */
export const STATUS_RETRY_HINT = `提交状态 ${GATE_STATUS_NAME} 没写上：GitLab 上还是旧状态，CI job gix-gate 读不到这次结果；GitLab 可达 / 令牌有写权限后重跑 gate_check 重写`;
export const NOTE_RETRY_HINT = "MR 备注没写上：GitLab 可达 / 令牌有权限后重跑 gate_check 重写；判定以审阅页为准";

/** 写 pending（判定中）；不抛 */
export async function writePending(deps: ServiceDeps, project: Project, head: string, url: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await forgeOf(deps, project).setCommitStatus(project.gitlab_path, head, { name: GATE_STATUS_NAME, state: "pending", description: "GIX 正在判定合入门", target_url: url });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** 判完：写 status + 写 / 改 MR 上那条备注，再把结果记到 gate_decision.gitlab_sync（不抛） */
export async function publishGate(
  deps: ServiceDeps,
  project: Project,
  o: { taskId: string; decisionId: string; mrIid: number; head: string; pass: boolean; version: string; missing: GateMissingLike[]; url: string; pending?: { ok: boolean; error?: string } },
): Promise<GitlabSync> {
  const gl = forgeOf(deps, project);
  const at = deps.now().toISOString();
  const state: GlCommitState = o.pass ? "success" : "failed";
  const sync: GitlabSync = { at, status: { ok: true, state, sha: o.head }, note: { ok: true, id: null }, ...(o.pending ? { pending: o.pending } : {}) };
  try {
    await gl.setCommitStatus(project.gitlab_path, o.head, { name: GATE_STATUS_NAME, state, description: statusDescription(o.pass, o.missing, o.version), target_url: o.url });
  } catch (e) {
    sync.status = { ok: false, state, sha: o.head, error: (e as Error).message, hint: STATUS_RETRY_HINT };
  }
  const body = mrNoteBody({ pass: o.pass, head: o.head, version: o.version, missing: o.missing, url: o.url, at });
  const cur = (await deps.db.query<{ gix_note_id: string | null }>("select gix_note_id from task_mr where project_id = $1 and mr_iid = $2", [project.id, o.mrIid])).rows[0]?.gix_note_id ?? null;
  try {
    const upd = cur ? await gl.updateMrNote(project.gitlab_path, o.mrIid, Number(cur), body) : null;
    if (upd) sync.note = { ok: true, id: String(upd.id), action: "updated" };
    else sync.note = { ok: true, id: String((await gl.addMrNote(project.gitlab_path, o.mrIid, body)).id), action: "created" };
  } catch (e) {
    sync.note = { ok: false, id: cur, error: (e as Error).message, hint: NOTE_RETRY_HINT };
  }
  const failed = !sync.status.ok || !sync.note.ok || (sync.pending ? !sync.pending.ok : false);
  await runWrite(deps.db, { kind: "system", id: "gate" }, { action: failed ? "gate.gitlab_failed" : "gate.gitlab_sync", projectId: project.id }, async (w) => {
    await w.tx.query("update gate_decision set gitlab_sync = $2, mr_note_id = coalesce($3, mr_note_id) where id = $1", [o.decisionId, JSON.stringify(sync), sync.note.id]);
    if (sync.note.ok && sync.note.id) await w.tx.query("update task_mr set gix_note_id = $3, updated_at = now() where project_id = $1 and mr_iid = $2", [project.id, o.mrIid, sync.note.id]);
    w.emit({
      action: failed ? "gate.gitlab_failed" : "gate.gitlab_sync",
      projectId: project.id,
      subjectType: "gate_decision",
      subjectId: o.decisionId,
      payload: { task_id: o.taskId, mr_iid: o.mrIid, head_sha: o.head, state, status_error: sync.status.error ?? null, note_error: sync.note.error ?? null, pending_error: sync.pending?.error ?? null, note_action: sync.note.action ?? null },
    });
  });
  return sync;
}
