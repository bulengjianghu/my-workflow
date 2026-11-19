import { createHash } from "node:crypto";
import type { GitLocalPort, LocalBranch, LocalCommit, LocalCommitFiles, LocalMergeResult } from "../git-local.ts";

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
  /** `${ref}:${file}` → 内容 */
  files: Map<string, string>;
  /** `${ref}:${file}` → 树条目模式（没灌时：files 里有就是 100644） */
  modes: Map<string, string>;
  /** `${ancestor}..${ref}` 是祖先 */
  ancestors: Set<string>;
  /** 下一次 mergeInto 的结果（不给 = 成功：合入提交 = 源 sha 的哈希，目标分支 refs 改指它） */
  nextMerge: LocalMergeResult | null;
  /** L-40：`${target}..${source}` → 冲突文件（没灌 = 能干净合入） */
  conflicts: Map<string, string[]>;
  merges: Array<{ sourceSha: string; targetBranch: string; message: string }>;
}

/** 内存假本机仓库：按 repoPath 分别灌状态。 */
export class FakeGitLocal implements GitLocalPort {
  private readonly repos = new Map<string, RepoState>();

  repo(path: string): RepoState {
    let r = this.repos.get(path);
    if (!r) this.repos.set(path, (r = { branches: [], refs: new Map(), between: new Map(), changed: new Map(), blame: new Map(), log: new Map(), files: new Map(), modes: new Map(), ancestors: new Set(), nextMerge: null, merges: [], conflicts: new Map() }));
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
  async fileAt(repoPath: string, ref: string, file: string) {
    const t = this.repo(repoPath).files.get(`${ref}:${file}`);
    return t === undefined ? null : new TextEncoder().encode(t);
  }
  async entryMode(repoPath: string, ref: string, file: string) {
    const r = this.repo(repoPath);
    return r.modes.get(`${ref}:${file}`) ?? (r.files.has(`${ref}:${file}`) ? "100644" : null);
  }
  async listFiles(repoPath: string, ref: string) {
    const pre = `${ref}:`;
    return [...this.repo(repoPath).files.keys()].filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length));
  }
  async diffStat(repoPath: string, base: string, ref: string) {
    const f = this.repo(repoPath).changed.get(`${base}..${ref}`) ?? [];
    return { files: f.length, lines: f.length * 10 };
  }
  async mergeTree(repoPath: string, target: string, source: string) {
    const f = this.repo(repoPath).conflicts.get(`${target}..${source}`);
    return f && f.length ? { clean: false, files: [...f] } : { clean: true, files: [] };
  }
  async isAncestor(repoPath: string, ancestor: string, ref: string) {
    return ancestor === ref || this.repo(repoPath).ancestors.has(`${ancestor}..${ref}`);
  }
  async mergeInto(repoPath: string, o: { sourceSha: string; targetBranch: string; message: string }): Promise<LocalMergeResult> {
    const r = this.repo(repoPath);
    r.merges.push(o);
    if (r.nextMerge) {
      const x = r.nextMerge;
      r.nextMerge = null;
      return x;
    }
    const before = r.refs.get(`refs/heads/${o.targetBranch}`) ?? r.refs.get(o.targetBranch) ?? "0".repeat(40);
    const merge = createHash("sha1").update(`${before}+${o.sourceSha}`).digest("hex");
    r.refs.set(`refs/heads/${o.targetBranch}`, merge);
    r.refs.set(o.targetBranch, merge);
    r.ancestors.add(`${o.sourceSha}..${merge}`);
    return { ok: true, merge_sha: merge, target_before: before, mode: "ref_update", worktree: null, commits: [o.sourceSha] };
  }
}
