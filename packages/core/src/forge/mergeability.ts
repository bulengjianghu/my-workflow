import type { MrMergeability } from "../ports/gitlab.ts";

/**
 * GitLab 合入请求详情里和「能不能干净合入」有关的字段（L-40）。
 * has_conflicts：GitLab 最近一次算出来有没有冲突；detailed_merge_status（15.6+）/ merge_status（老字段）：算到哪一步了。
 * 目标分支前进后 GitLab 把 merge_status 置回 unchecked / checking 重算，这时 has_conflicts 还是上一次的，不能当结论。
 */
export interface GlMergeFields {
  has_conflicts?: boolean | null;
  detailed_merge_status?: string | null;
  merge_status?: string | null;
  target_branch: string;
}

const CHECKING = new Set(["unchecked", "checking", "cannot_be_merged_recheck", "preparing", "approvals_syncing", "cannot_be_merged_rechecking"]);

/** 把 GitLab 的冲突状态字段换成 MrMergeability（真 HTTP 适配器与假 GitLab 共用，测试按字段核这一层） */
export function mergeabilityFromGitlab(f: GlMergeFields, o: { target_sha: string | null; files?: string[] }): MrMergeability {
  const detail = f.detailed_merge_status ?? f.merge_status ?? null;
  const base = { target_branch: f.target_branch, target_sha: o.target_sha, files: o.files ?? [], detail };
  const checking = (!!f.detailed_merge_status && CHECKING.has(f.detailed_merge_status)) || (!!f.merge_status && CHECKING.has(f.merge_status));
  if (checking) return { ...base, state: "checking", files: [] };
  if (f.has_conflicts === true || f.detailed_merge_status === "conflict" || f.merge_status === "cannot_be_merged") return { ...base, state: "conflict" };
  if (f.has_conflicts === false) return { ...base, state: "clean", files: [] };
  return { ...base, state: "unknown", files: [] };
}
