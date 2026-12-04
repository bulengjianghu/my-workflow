import type { ServiceDeps } from "../../context.ts";
import type { Project } from "../../domain/entities.ts";
import type { GlCommitState } from "../../ports/gitlab.ts";
import { runWrite } from "../../write/run-write.ts";
import type { Queryable } from "../../db/pool.ts";
import { taskPageUrl } from "../task/create.ts";
import { forgeName, forgeOf } from "../../forge/index.ts";

/**
 * 合入门回写托管端（K3，X8 / 拍板 4：GIX 服务端暂不部署，CI runner 连不到 GIX）：
 * GIX 判完给合入请求头提交写 commit status `gix/gate`（success / failed，判定中 pending），并在合入请求上写 / 改同一条 GIX 备注；
 * CI 模板 deploy/ci/gix-gate.gitlab-ci.yml 的 job 读这个 status。写失败不影响判定，只记事件并在 task_get 里暴露。
 * GitLab、GitHub、本地托管三种都走这里（文件名、类型名、事件名、返回字段 `data.gitlab` 沿用旧名，是接口契约；GH-D5）；
 * 给人看的文案按托管端换（forgeName / mrRef）。本地托管的提交状态与备注存在本机库，页面在 /local/<项目>/…。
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

/** GitLab 提交状态 description 长度上限（字符）；GitHub 适配器另有自己的保守上限（见 adapters/github-http.ts） */
export const STATUS_DESCRIPTION_MAX = 255;

/**
 * 门判身份（Codex 审核 r5 J1）：`gix/gate` 挂在源头 SHA 上、按名字取，同一源头 SHA 上别的合并结果流水线 / 别的 MR 的判定会串过来。
 * GIX 在描述末尾写一段可机读标记 `[gix mr=<iid> pipeline=<所选流水线 id|-> tested=<受测 SHA 前 12 位|->]`，
 * deploy/ci/gix-gate.mjs 在合入请求流水线里只认 mr = CI_MERGE_REQUEST_IID、pipeline = CI_PIPELINE_ID、tested 是 CI_COMMIT_SHA 前缀的那条。
 * 格式改了要同步改 gix-gate.mjs 的 parseGateMarker。只有 GitLab 的 CI job 读它：GitHub 托管不带（没有读它的 job， GH-D5）。
 */
export interface GateStatusIdent {
  mrIid: number;
  /** 本次门判所选流水线 id；没选出流水线（本地托管 / 没有流水线 / 读不到）为 null */
  pipelineId: number | null;
  /** 所选流水线的受测 SHA（合并结果流水线 = 临时合并提交）；没选出为 null */
  testedSha: string | null;
}
export const gateStatusMarker = (i: GateStatusIdent): string =>
  `[gix mr=${i.mrIid} pipeline=${i.pipelineId ?? "-"} tested=${i.testedSha ? i.testedSha.toLowerCase().slice(0, 12) : "-"}]`;

/** where = 人在哪里合入（托管端名字）；只有 GitHub 和默认的 GitLab 不同 */
export function statusDescription(pass: boolean, missing: GateMissingLike[], version: string, ident?: GateStatusIdent, where: string = "GitLab"): string {
  const text = pass
    ? `GIX 门：通过（版本 ${version}），等人看审阅页后在 ${where} 合入`
    : `GIX 门：还不能合，缺 ${missing.length} 项：${missing.map((m) => `${KIND_TEXT[m.kind] ?? m.kind} ${m.ref}`).join("、")}`;
  if (!ident) return cut(text, STATUS_DESCRIPTION_MAX);
  // 标记放末尾、先给它留位：人可读的结果文字超长时截它，标记永远完整
  const mark = gateStatusMarker(ident);
  return `${cut(text, STATUS_DESCRIPTION_MAX - mark.length - 1)} ${mark}`;
}

/**
 * where = 人在哪里合入；gateReader = 谁读提交状态（GitLab 是 CI job gix-gate；GitHub 没有对应的 job，只说以提交状态为准）。不给按 GitLab。
 */
export function mrNoteBody(o: { pass: boolean; head: string; version: string; missing: GateMissingLike[]; url: string; at: string; where?: string; gateReader?: string | null }): string {
  const where = o.where ?? "GitLab";
  const reader = o.gateReader === undefined ? "（CI job gix-gate 读它）" : o.gateReader === null ? "" : `（${o.gateReader} 读它）`;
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
  lines.push(`合入审阅页：${o.url}`, "", `判定时间：${o.at}。这条备注由 GIX 自动更新；能不能合以提交状态 \`${GATE_STATUS_NAME}\` 为准${reader}，合入由人在 ${where} 点。`);
  return lines.join("\n");
}

export interface GitlabSync {
  at: string;
  /** ok = 提交状态确实写上了（适配层对 404 / 非 2xx 抛错；Codex 审核 r3 H6）；没写上时 hint 给重试办法 */
  status: { ok: boolean; state: GlCommitState; sha: string; error?: string; hint?: string; skipped?: boolean };
  /** skipped = 被更新的门判取代、没发（见 superseded） */
  note: { ok: boolean; id: string | null; action?: "created" | "updated"; error?: string; hint?: string; skipped?: boolean };
  /** 判定开始时写的 pending */
  pending?: { ok: boolean; error?: string };
  /**
   * Codex 审核 r4 I2：发布时这条门判已不是该 MR + 头提交上最新的一条 → 跳过没发的部分（状态 / 备注），以更新的门判为准。
   * at = 在哪一步发现被取代（before_status = 什么都没发；before_note = 状态已写、备注没写——更新的门判随后会按序覆盖状态）
   */
  superseded?: { by: string; at: "before_status" | "before_note" };
}

/** 提交状态没写上时的重试提示（门判本身已落库，不受影响） */
export const STATUS_RETRY_HINT = `提交状态 ${GATE_STATUS_NAME} 没写上：GitLab 上还是旧状态，CI job gix-gate 读不到这次结果；GitLab 可达 / 令牌有写权限后重跑 gate_check 重写`;
export const NOTE_RETRY_HINT = "MR 备注没写上：GitLab 可达 / 令牌有权限后重跑 gate_check 重写；判定以审阅页为准";
/** 按托管端的重试提示：GitHub 没有 gix-gate job，也不走内网；GitLab / 本地托管沿用上面两条 */
export const statusRetryHintOf = (p: Pick<Project, "forge">): string =>
  p.forge === "github" ? `提交状态 ${GATE_STATUS_NAME} 没写上：GitHub 上还是旧状态；GitHub 可达 / 令牌有写权限（config.yaml 的 github.token 或 tokenFile）后重跑 gate_check 重写` : STATUS_RETRY_HINT;
export const noteRetryHintOf = (p: Pick<Project, "forge">): string =>
  p.forge === "github" ? "PR 备注没写上：GitHub 可达 / 令牌有权限后重跑 gate_check 重写；判定以审阅页为准" : NOTE_RETRY_HINT;

/** 写 pending（判定中）；不抛 */
export async function writePending(deps: ServiceDeps, project: Project, head: string, url: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await forgeOf(deps, project).setCommitStatus(project.gitlab_path, head, { name: GATE_STATUS_NAME, state: "pending", description: "GIX 正在判定合入门", target_url: url });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** 发布用的 advisory 锁键：同一项目 + MR + 头提交的门判发布串行（Codex 审核 r4 I2） */
export const publishLockKey = (projectId: string, mrIid: number, head: string) => `gix3:gate_publish:${projectId}:${mrIid}:${head}`;

/** 该 MR + 头提交上比这条门判更新的一条（没有返回 null） */
async function newerDecision(q: Queryable, decisionId: string, projectId: string, mrIid: number, head: string): Promise<string | null> {
  const r = await q.query<{ id: string }>(
    `select g.id from gate_decision g, gate_decision me
      where me.id = $1 and g.project_id = $2 and g.mr_iid = $3 and g.head_sha = $4 and g.id <> me.id and g.created_at > me.created_at
      order by g.created_at desc limit 1`,
    [decisionId, projectId, mrIid, head],
  );
  return r.rows[0]?.id ?? null;
}

/**
 * 判完：写 status + 写 / 改 MR 上那条备注，再把结果记到 gate_decision.gitlab_sync（不抛）。
 * Codex 审核 r4 I2：同一项目 + MR + 头提交的发布串行——单独拿一条连接持会话级 advisory 锁（不开事务，网络调用期间不占事务连接），
 * 锁内写状态前、写备注前各查一次「这条门判是否仍是该 MR + 头提交最新的一条」，不是就跳过没发的部分、回执标 superseded；
 * 于是较早的绿判要么在较新的红判之前发完（随后被红判按序覆盖），要么被跳过，不会在红判之后写回 GitLab。
 * 备注号（task_mr.gix_note_id）也在锁内落，免得并发各建一条备注。
 */
export async function publishGate(
  deps: ServiceDeps,
  project: Project,
  o: {
    taskId: string;
    decisionId: string;
    mrIid: number;
    head: string;
    pass: boolean;
    version: string;
    missing: GateMissingLike[];
    url: string;
    pending?: { ok: boolean; error?: string };
    /** r5 J1：本次门判所选流水线（写进状态描述的身份标记；不给 = 没选出流水线） */
    pipelineId?: number | null;
    testedSha?: string | null;
  },
): Promise<GitlabSync> {
  const gl = forgeOf(deps, project);
  const at = deps.now().toISOString();
  const state: GlCommitState = o.pass ? "success" : "failed";
  const github = project.forge === "github";
  // 门判身份标记只有 GitLab 的 CI job（gix-gate.mjs）读；GitHub 没有，描述里不占位（GH-D5）
  const ident: GateStatusIdent | undefined = github ? undefined : { mrIid: o.mrIid, pipelineId: o.pipelineId ?? null, testedSha: o.testedSha ?? null };
  const sync: GitlabSync = { at, status: { ok: true, state, sha: o.head }, note: { ok: true, id: null }, ...(o.pending ? { pending: o.pending } : {}) };
  const key = publishLockKey(project.id, o.mrIid, o.head);
  const client = await deps.db.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext($1))", [key]);
    const newer0 = await newerDecision(client, o.decisionId, project.id, o.mrIid, o.head);
    if (newer0) {
      sync.superseded = { by: newer0, at: "before_status" };
      sync.status = { ok: false, state, sha: o.head, skipped: true };
      sync.note = { ok: false, id: null, skipped: true };
    } else {
      try {
        await gl.setCommitStatus(project.gitlab_path, o.head, { name: GATE_STATUS_NAME, state, description: statusDescription(o.pass, o.missing, o.version, ident, forgeName(project)), target_url: o.url });
      } catch (e) {
        sync.status = { ok: false, state, sha: o.head, error: (e as Error).message, hint: statusRetryHintOf(project) };
      }
      const newer1 = await newerDecision(client, o.decisionId, project.id, o.mrIid, o.head);
      if (newer1) {
        sync.superseded = { by: newer1, at: "before_note" };
        sync.note = { ok: false, id: null, skipped: true };
      } else {
        const body = mrNoteBody({ pass: o.pass, head: o.head, version: o.version, missing: o.missing, url: o.url, at, ...(github ? { where: forgeName(project), gateReader: null } : {}) });
        const cur = (await client.query<{ gix_note_id: string | null }>("select gix_note_id from task_mr where project_id = $1 and mr_iid = $2", [project.id, o.mrIid])).rows[0]?.gix_note_id ?? null;
        try {
          const upd = cur ? await gl.updateMrNote(project.gitlab_path, o.mrIid, Number(cur), body) : null;
          if (upd) sync.note = { ok: true, id: String(upd.id), action: "updated" };
          else sync.note = { ok: true, id: String((await gl.addMrNote(project.gitlab_path, o.mrIid, body)).id), action: "created" };
        } catch (e) {
          sync.note = { ok: false, id: cur, error: (e as Error).message, hint: noteRetryHintOf(project) };
        }
        if (sync.note.ok && sync.note.id) await client.query("update task_mr set gix_note_id = $3, updated_at = now() where project_id = $1 and mr_iid = $2", [project.id, o.mrIid, sync.note.id]);
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext($1))", [key]).catch(() => {});
    client.release();
  }
  const failed = (!sync.status.ok && !sync.status.skipped) || (!sync.note.ok && !sync.note.skipped) || (sync.pending ? !sync.pending.ok : false);
  const action = failed ? "gate.gitlab_failed" : sync.superseded ? "gate.gitlab_superseded" : "gate.gitlab_sync";
  await runWrite(deps.db, { kind: "system", id: "gate" }, { action, projectId: project.id }, async (w) => {
    await w.tx.query("update gate_decision set gitlab_sync = $2, mr_note_id = coalesce($3, mr_note_id) where id = $1", [o.decisionId, JSON.stringify(sync), sync.note.id]);
    w.emit({
      action,
      projectId: project.id,
      subjectType: "gate_decision",
      subjectId: o.decisionId,
      payload: { task_id: o.taskId, mr_iid: o.mrIid, head_sha: o.head, state, status_error: sync.status.error ?? null, note_error: sync.note.error ?? null, pending_error: sync.pending?.error ?? null, note_action: sync.note.action ?? null, superseded: sync.superseded ?? null },
    });
  });
  return sync;
}
