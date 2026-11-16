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

export interface GitLocalPort {
  listBranches(repoPath: string): Promise<LocalBranch[]>;
  /** base..ref 之间的提交（新在前） */
  commitsBetween(repoPath: string, base: string, ref: string): Promise<LocalCommit[]>;
  /** base..ref 之间改过的文件 */
  changedFiles(repoPath: string, base: string, ref: string): Promise<string[]>;
  revParse(repoPath: string, ref: string): Promise<string | null>;
  blameLine(repoPath: string, file: string, line: number, ref?: string): Promise<LocalCommit | null>;
  /** ref 上 since（ISO）之后的提交及其改动文件（新在前）；W3 加，决策 W3-D5 */
  logSince(repoPath: string, ref: string, since: string): Promise<LocalCommitFiles[]>;
}
