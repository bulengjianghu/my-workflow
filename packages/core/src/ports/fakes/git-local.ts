import type { GitLocalPort, LocalBranch, LocalCommit, LocalCommitFiles } from "../git-local.ts";

interface RepoState {
  branches: LocalBranch[];
  refs: Map<string, string>;
  /** `${base}..${ref}` → 提交 */
  between: Map<string, LocalCommit[]>;
  changed: Map<string, string[]>;
  /** `${ref ?? "HEAD"}:${file}:${line}` → 提交 */
  blame: Map<string, LocalCommit>;
  /** ref → 提交（带改动文件） */
  log: Map<string, LocalCommitFiles[]>;
}

/** 内存假本机仓库：按 repoPath 分别灌状态。 */
export class FakeGitLocal implements GitLocalPort {
  private readonly repos = new Map<string, RepoState>();

  repo(path: string): RepoState {
    let r = this.repos.get(path);
    if (!r) this.repos.set(path, (r = { branches: [], refs: new Map(), between: new Map(), changed: new Map(), blame: new Map(), log: new Map() }));
    return r;
  }

  async listBranches(repoPath: string) {
    return this.repo(repoPath).branches;
  }
  async commitsBetween(repoPath: string, base: string, ref: string) {
    return this.repo(repoPath).between.get(`${base}..${ref}`) ?? [];
  }
  async changedFiles(repoPath: string, base: string, ref: string) {
    return this.repo(repoPath).changed.get(`${base}..${ref}`) ?? [];
  }
  async revParse(repoPath: string, ref: string) {
    return this.repo(repoPath).refs.get(ref) ?? null;
  }
  async logSince(repoPath: string, ref: string, since: string) {
    return (this.repo(repoPath).log.get(ref) ?? []).filter((c) => c.authoredAt > since).sort((a, b) => (a.authoredAt < b.authoredAt ? 1 : -1));
  }
  async blameLine(repoPath: string, file: string, line: number, ref?: string) {
    return this.repo(repoPath).blame.get(`${ref ?? "HEAD"}:${file}:${line}`) ?? null;
  }
}
