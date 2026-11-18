import type { GitLabPort, GlPipeline } from "../ports/gitlab.ts";

/**
 * MR 流水线解析（Codex 审核 r3 G2 / H2）：合入门判整条流水线与 CI 自动取证共用，保证两边认的是同一条、且它确实对应门绑定的源头提交。
 * - MR 详情实时返回的 sha（mrSha）与门绑定的头提交（head）一致、head_pipeline 不是 external 时才考虑 head_pipeline：
 *   - head_pipeline.sha = 绑定头提交 → 普通 MR 流水线，用它；
 *   - sha 不等 → 可能是合并结果流水线（临时合并提交）：取该提交的父提交（GET repository/commits/:sha 的 parent_ids），
 *     父提交里有绑定头提交才用它（受测 SHA = 临时合并提交）；
 *   - 都不满足（旧头的流水线、和源头无关的提交、取不到提交详情）→ 不用 head_pipeline；
 * - 不用 head_pipeline 时退回按绑定头提交 sha 列流水线，取最新一条非 external 的。
 * 列流水线 / 读提交出 PortError 照抛（调用方按环境异常处理）。
 */

export interface MrPipelinePick {
  /** 选中的流水线；头提交上确实没有流水线时为 null */
  pipeline: GlPipeline | null;
  /** head_pipeline = MR 详情里的（含合并结果）；sha = 按头提交 sha 列出来的 */
  via: "head_pipeline" | "sha";
  /** 源头 SHA：门绑定的 MR 头提交（证据按它落账、门按它匹配） */
  source_sha: string;
  /** 实际受测 SHA：普通流水线 = 源头；合并结果流水线 = 临时合并提交 */
  tested_sha: string | null;
  /** 合并结果流水线 */
  merged_result: boolean;
  /** MR 详情里有 head_pipeline 却没用它的原因（给人看 / 记录） */
  head_pipeline_skipped: string | null;
}

const lc = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** 合并结果提交是否由源头提交合出来：该提交的父提交里有源头提交 */
export async function isMergeResultOf(gl: GitLabPort, path: string, mergeSha: string, sourceSha: string): Promise<boolean> {
  const c = await gl.getCommit(path, mergeSha);
  return !!c && c.parent_ids.some((p) => lc(p) === lc(sourceSha));
}

export async function resolveMrPipeline(gl: GitLabPort, path: string, o: { head: string; mrSha: string | null; headPipeline: GlPipeline | null | undefined }): Promise<MrPipelinePick> {
  const head = lc(o.head);
  const hp = o.headPipeline ?? null;
  let skipped: string | null = null;
  if (hp && hp.source !== "external") {
    if (lc(o.mrSha) !== head) skipped = `MR 详情的头提交 ${lc(o.mrSha).slice(0, 8) || "（缺）"} 不是门绑定的 ${head.slice(0, 8)}`;
    else if (lc(hp.sha) === head) return { pipeline: hp, via: "head_pipeline", source_sha: head, tested_sha: head, merged_result: false, head_pipeline_skipped: null };
    else if (hp.sha && (await isMergeResultOf(gl, path, hp.sha, head)))
      return { pipeline: hp, via: "head_pipeline", source_sha: head, tested_sha: lc(hp.sha), merged_result: true, head_pipeline_skipped: null };
    else skipped = `MR 详情的 head_pipeline #${hp.id}（@${lc(hp.sha).slice(0, 8)}）既不在头提交 ${head.slice(0, 8)} 上，也不是由它合出来的合并结果`;
  }
  const pls = (await gl.listPipelines(path, { sha: head })).filter((p) => p.source !== "external");
  const pl = pls.sort((a, b) => b.id - a.id)[0] ?? null;
  return { pipeline: pl, via: "sha", source_sha: head, tested_sha: pl ? head : null, merged_result: false, head_pipeline_skipped: skipped };
}
