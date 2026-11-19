/**
 * 本机仓库接口（在途对账：做完未推送、可能过期；溯源时本机 blame 可替代 GitLab blame）。
 * 真实现（W3）：packages/server/src/adapters/git-local-cli.ts（git 子进程，带超时）。
 */
export interface LocalBranch {
  name: string;
  head: string;
  /** 上游分支（没推过为 null） */
  upstream: string | null;
  /** 相对上游领先的提交数（没上游时为相对默认分支） */
  ahead: number;
  lastCommitAt: string;
}

export interface LocalCommit {
  sha: string;
  title: string;
  authoredAt: string;
}

/** 带改动文件的提交（在途对账「可能过期」用） */
export interface LocalCommitFiles extends LocalCommit {
  files: string[];
}

/** 本地托管合入（LF-D4）的结果 */
export type LocalMergeResult =
  | {
      ok: true;
      /** 合入提交 */
      merge_sha: string;
      /** 合入前目标分支头 */
      target_before: string;
      /** worktree_ff = 目标分支检出在某个 worktree 里，在那里快进；ref_update = 没检出，按比较交换改分支指针 */
      mode: "worktree_ff" | "ref_update";
      /** mode = worktree_ff 时那个 worktree 的路径 */
      worktree: string | null;
      /** 源分支带进来的提交（新在前） */
      commits: string[];
    }
  | {
      ok: false;
      /** conflict = 有冲突；target_moved = 合入过程中目标分支被改了；target_dirty = 目标分支所在 worktree 有未提交改动；up_to_date = 已在目标分支里 */
      reason: "conflict" | "target_moved" | "target_dirty" | "up_to_date";
      message: string;
      files?: string[];
    };

/** 本地托管（LF-D4）额外要的本机仓库操作；只在 local 项目上用 */
export interface GitLocalForgePort {
  /** 某提交上某文件的内容；没有返回 null */
  fileAt(repoPath: string, ref: string, file: string): Promise<Uint8Array | null>;
  /** base...ref（合并基到 ref）的改动规模 */
  diffStat(repoPath: string, base: string, ref: string): Promise<{ files: number; lines: number }>;
  /**
   * L-40：把 source 合进 target 会不会冲突（`git merge-tree --write-tree`，不动任何工作目录和分支）。
   * clean = 能干净合入；否则 files = 冲突的文件（去重）
   */
  mergeTree(repoPath: string, target: string, source: string): Promise<{ clean: boolean; files: string[] }>;
  /** ancestor 是不是 ref 的祖先（含相等） */
  isAncestor(repoPath: string, ancestor: string, ref: string): Promise<boolean>;
  /**
   * 把 sourceSha 合进目标分支（--no-ff 合入提交）：在临时 worktree 里合，再更新目标分支；
   * 目标分支检出在别的 worktree 里时只在那里快进（那里必须干净），否则 update-ref 比较交换。调用方负责项目级加锁。
   */
  mergeInto(repoPath: string, o: { sourceSha: string; targetBranch: string; message: string }): Promise<LocalMergeResult>;
}

export interface GitLocalPort extends GitLocalForgePort {
  listBranches(repoPath: string): Promise<LocalBranch[]>;
  /** base..ref 之间的提交（新在前） */
  commitsBetween(repoPath: string, base: string, ref: string): Promise<LocalCommit[]>;
  /** base..ref 之间改过的文件 */
  changedFiles(repoPath: string, base: string, ref: string): Promise<string[]>;
  revParse(repoPath: string, ref: string): Promise<string | null>;
  blameLine(repoPath: string, file: string, line: number, ref?: string): Promise<LocalCommit | null>;
  /** ref 上 since（ISO）之后的提交及其改动文件（新在前）；W3 加，决策 W3-D5 */
  logSince(repoPath: string, ref: string, since: string): Promise<LocalCommitFiles[]>;
  /** ref 上某路径的树条目模式（100644 普通文件 / 100755 可执行 / 120000 符号链接 / 040000 目录 / 160000 子模块）；没有返回 null。代码片段用来拒符号链接 */
  entryMode(repoPath: string, ref: string, file: string): Promise<string | null>;
  /** ref 上全部文件的仓库内路径（git ls-tree -r）；代码片段把缩写路径（如 lead/index.ts）按后缀唯一匹配时用 */
  listFiles(repoPath: string, ref: string): Promise<string[]>;
}
