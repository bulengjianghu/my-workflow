import type { GitLabPort, GlPipeline } from "../ports/gitlab.ts";

/**
 * MR 流水线解析（Codex 审核 r3 G2 / H2、r4 G2）：合入门判整条流水线与 CI 自动取证共用，保证两边认的是同一条、且它确实对应门绑定的源头提交。
 * - MR 详情实时返回的 sha（mrSha）与门绑定的头提交（head）一致、head_pipeline 不是 external 时才考虑 head_pipeline：
 *   - head_pipeline.sha = 绑定头提交 → 普通 MR 流水线，用它；
 *   - sha 不等 → 只有确认它是「这个 MR 的合并结果流水线」才用（受测 SHA = 临时合并提交），两条都要满足：
 *     1. 属于这个 MR：流水线 ref 是该 MR 的合并引用 `refs/merge-requests/<iid>/merge` 或 `/train`；
 *        流水线对象没带 ref 时，调 MR 流水线列表找这条流水线，列表项的 ref 必须是合并引用（列表项也没 ref = 没有归属证明，不认；r5 G2）；
 *     2. 由头提交合出来：该提交的父提交里有绑定头提交（GET repository/commits/:sha 的 parent_ids）。
 *     只看父提交不够：旧 push 流水线（ref 是分支名）所在提交的父提交恰好是当前头时也会满足（r4 G2）。
 *   - 都不满足（旧头的流水线、和该 MR 无关的流水线、取不到提交详情）→ 不用 head_pipeline；
 * - 不用 head_pipeline 时退回按绑定头提交 sha 列流水线，取最新一条非 external 的。
 * 列流水线 / 读提交 / 读 MR 流水线列表出 PortError 照抛（调用方按环境异常处理）。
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

/** 该 MR 的合并引用（合并结果流水线 / 合并队列流水线跑在它上面） */
export const isMrMergeRef = (ref: string | null | undefined, mrIid: number): boolean => ref === `refs/merge-requests/${mrIid}/merge` || ref === `refs/merge-requests/${mrIid}/train`;

/** 合并结果提交是否由源头提交合出来：该提交的父提交里有源头提交（只是必要条件，单独不足以认定是该 MR 的合并结果） */
export async function isMergeResultOf(gl: GitLabPort, path: string, mergeSha: string, sourceSha: string): Promise<boolean> {
  const c = await gl.getCommit(path, mergeSha);
  return !!c && c.parent_ids.some((p) => lc(p) === lc(sourceSha));
}

/**
 * 这条流水线是不是该 MR 在源头提交上的合并结果流水线（r4 G2）：ref 是该 MR 的合并引用（没 ref 时查 MR 流水线列表确认归属），且父提交含源头提交。
 * 返回 null = 是；否则返回不是的原因。
 */
export async function mergeResultMismatch(gl: GitLabPort, path: string, pl: Pick<GlPipeline, "id" | "sha" | "ref">, mrIid: number | null | undefined, sourceSha: string): Promise<string | null> {
  if (!pl.sha) return "流水线没有 sha";
  if (mrIid === null || mrIid === undefined) return "不知道是哪个 MR，确认不了流水线归属";
  const ref = pl.ref || null;
  if (!ref) {
    const listed = (await gl.listMrPipelines(path, mrIid)).find((p) => p.id === pl.id);
    if (!listed) return `流水线没带 ref，也不在 MR !${mrIid} 的流水线列表里`;
    // r5 G2：列表项也要带 ref 且是该 MR 的合并引用——MR 流水线列表里也有该 MR 的普通分支流水线（push / detached），
    // 只凭「在列表里 + 父提交含头提交」证明不了它是合并结果（旧普通流水线的提交恰好以当前头为父时也满足），两边都没 ref = 没有归属证明，不认
    if (!listed.ref) return `流水线没带 ref，MR !${mrIid} 流水线列表里的这一项也没带 ref，证明不了是该 MR 的合并结果流水线`;
    if (!isMrMergeRef(listed.ref, mrIid)) return `流水线的 ref 是 ${listed.ref}，不是 MR !${mrIid} 的合并引用`;
  } else if (!isMrMergeRef(ref, mrIid)) return `流水线的 ref 是 ${ref}，不是 MR !${mrIid} 的合并引用（refs/merge-requests/${mrIid}/merge 或 /train）`;
  if (!(await isMergeResultOf(gl, path, pl.sha, sourceSha))) return `流水线提交 ${lc(pl.sha).slice(0, 8)} 的父提交里没有头提交 ${lc(sourceSha).slice(0, 8)}`;
  return null;
}

export async function resolveMrPipeline(
  gl: GitLabPort,
  path: string,
  o: { head: string; mrSha: string | null; headPipeline: GlPipeline | null | undefined; mrIid?: number | null },
): Promise<MrPipelinePick> {
  const head = lc(o.head);
  const hp = o.headPipeline ?? null;
  let skipped: string | null = null;
  if (hp && hp.source !== "external") {
    if (lc(o.mrSha) !== head) skipped = `MR 详情的头提交 ${lc(o.mrSha).slice(0, 8) || "（缺）"} 不是门绑定的 ${head.slice(0, 8)}`;
    else if (lc(hp.sha) === head) return { pipeline: hp, via: "head_pipeline", source_sha: head, tested_sha: head, merged_result: false, head_pipeline_skipped: null };
    else {
      const why = await mergeResultMismatch(gl, path, hp, o.mrIid, head);
      if (!why) return { pipeline: hp, via: "head_pipeline", source_sha: head, tested_sha: lc(hp.sha), merged_result: true, head_pipeline_skipped: null };
      skipped = `MR 详情的 head_pipeline #${hp.id}（@${lc(hp.sha).slice(0, 8)}）不在头提交 ${head.slice(0, 8)} 上，也确认不了是该 MR 的合并结果：${why}`;
    }
  }
  const pls = (await gl.listPipelines(path, { sha: head })).filter((p) => p.source !== "external");
  const pl = pls.sort((a, b) => b.id - a.id)[0] ?? null;
  return { pipeline: pl, via: "sha", source_sha: head, tested_sha: pl ? head : null, merged_result: false, head_pipeline_skipped: skipped };
}
