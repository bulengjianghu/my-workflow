import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PortError, type GitLocalPort, type LocalBranch, type LocalCommit, type LocalCommitFiles, type LocalMergeResult } from "@gix3/core";
import { withRepoLock } from "./repo-lock.ts";

const run = promisify(execFile);

/**
 * 本机仓库（W3）：git 子进程，带超时（默认 15 秒），只读命令。
 * 用于在途对账（做完未推送、可能过期）与溯源时本机 blame。
 */
export class GitLocalCli implements GitLocalPort {
  private readonly opts: { timeoutMs?: number; git?: string };
  constructor(opts: { timeoutMs?: number; git?: string } = {}) {
    this.opts = opts;
  }

  private async git(repoPath: string, args: string[]): Promise<string> {
    try {
      const r = await run(this.opts.git ?? "git", ["-C", repoPath, ...args], { timeout: this.opts.timeoutMs ?? 15000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } });
      return r.stdout;
    } catch (e) {
      throw new PortError("gitLocal", `git ${args[0]} 失败（${repoPath}）：${(e as Error).message.split("\n")[0]}`, { cause: e });
    }
  }

  private async tryGit(repoPath: string, args: string[]): Promise<string | null> {
    try {
      return await this.git(repoPath, args);
    } catch {
      return null;
    }
  }

  async revParse(repoPath: string, ref: string): Promise<string | null> {
    const out = await this.tryGit(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return out?.trim() || null;
  }

  async listBranches(repoPath: string): Promise<LocalBranch[]> {
    const out = await this.git(repoPath, ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(upstream:short)%09%(committerdate:iso-strict)", "refs/heads"]);
    const rows = out.split("\n").filter(Boolean).map((l) => l.split("\t"));
    const def = (await this.revParse(repoPath, "origin/HEAD")) ? "origin/HEAD" : (await this.revParse(repoPath, "main")) ? "main" : "master";
    const out2: LocalBranch[] = [];
    for (const [name, head, upstream, at] of rows) {
      const base = upstream || def;
      const n = await this.tryGit(repoPath, ["rev-list", "--count", `${base}..${name}`]);
      out2.push({ name: name!, head: head!, upstream: upstream || null, ahead: Number(n?.trim() ?? 0) || 0, lastCommitAt: at! });
    }
    return out2;
  }

  private parseLog(out: string): LocalCommitFiles[] {
    const commits: LocalCommitFiles[] = [];
    for (const block of out.split("\x1e").map((b) => b.trim()).filter(Boolean)) {
      const [head, ...files] = block.split("\n");
      const [sha, authoredAt, title] = head!.split("\x1f");
      commits.push({ sha: sha!, authoredAt: authoredAt!, title: title ?? "", files: files.map((f) => f.trim()).filter(Boolean) });
    }
    return commits;
  }

  async commitsBetween(repoPath: string, base: string, ref: string): Promise<LocalCommit[]> {
    const out = await this.git(repoPath, ["log", "--format=%x1e%H%x1f%aI%x1f%s", `${base}..${ref}`]);
    return this.parseLog(out).map(({ files: _f, ...c }) => c);
  }

  async changedFiles(repoPath: string, base: string, ref: string): Promise<string[]> {
    // -z：名字用 NUL 分隔、永不加引号，中文等非 ASCII 路径不受 core.quotepath 影响（L-24）；-c 是兜底
    const out = await this.git(repoPath, ["-c", "core.quotepath=off", "diff", "--name-only", "-z", `${base}...${ref}`]);
    return out.split("\0").filter(Boolean);
  }

  async logSince(repoPath: string, ref: string, since: string): Promise<LocalCommitFiles[]> {
    const out = await this.git(repoPath, ["log", `--since=${since}`, "--name-only", "--format=%x1e%H%x1f%aI%x1f%s", ref]);
    return this.parseLog(out);
  }

  /** 不抛：返回退出码、stdout、stderr（合入要看冲突） */
  private raw(cwd: string, args: string[], timeoutMs?: number): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(
        this.opts.git ?? "git",
        ["-C", cwd, ...args],
        { timeout: timeoutMs ?? this.opts.timeoutMs ?? 15000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null) : 0;
          resolve({ ok: !err, code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) });
        },
      );
    });
  }

  async entryMode(repoPath: string, ref: string, file: string): Promise<string | null> {
    const out = await this.tryGit(repoPath, ["ls-tree", "-z", ref, "--", file]);
    const m = out ? /^(\d{6}) /.exec(out) : null;
    return m ? m[1]! : null;
  }

  async listFiles(repoPath: string, ref: string): Promise<string[]> {
    const out = await this.git(repoPath, ["ls-tree", "-r", "-z", "--name-only", ref]);
    return out.split("\0").filter(Boolean);
  }

  async fileAt(repoPath: string, ref: string, file: string): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      execFile(
        this.opts.git ?? "git",
        ["-C", repoPath, "show", `${ref}:${file}`],
        { timeout: this.opts.timeoutMs ?? 15000, maxBuffer: 64 * 1024 * 1024, encoding: "buffer", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } },
        (err, stdout) => resolve(err ? null : new Uint8Array(stdout as Buffer)),
      );
    });
  }

  async diffStat(repoPath: string, base: string, ref: string): Promise<{ files: number; lines: number }> {
    const out = await this.git(repoPath, ["diff", "--numstat", `${base}...${ref}`]);
    let files = 0;
    let lines = 0;
    for (const l of out.split("\n").filter(Boolean)) {
      const [a, d] = l.split("\t");
      files++;
      lines += (Number(a) || 0) + (Number(d) || 0);
    }
    return { files, lines };
  }

  /**
   * L-40：`git merge-tree --write-tree --name-only --no-messages target source`（git ≥ 2.38）：只在对象库里算合并结果，不动工作目录和分支。
   * 退出码 0 = 能干净合入；1 = 有冲突，第一行是树对象，之后每行一个冲突文件；其他 = 出错（PortError）。
   */
  async mergeTree(repoPath: string, target: string, source: string): Promise<{ clean: boolean; files: string[] }> {
    const r = await this.raw(repoPath, ["-c", "core.quotepath=off", "merge-tree", "--write-tree", "--name-only", "--no-messages", target, source], 60000);
    if (r.code === 0) return { clean: true, files: [] };
    if (r.code === 1) return { clean: false, files: [...new Set(r.stdout.split("\n").slice(1).map((x) => x.trim()).filter(Boolean))] };
    throw new PortError("gitLocal", `git merge-tree 失败（${repoPath}）：${(r.stderr || r.stdout).trim().split("\n")[0]}`);
  }

  async isAncestor(repoPath: string, ancestor: string, ref: string): Promise<boolean> {
    const r = await this.raw(repoPath, ["merge-base", "--is-ancestor", ancestor, ref]);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    throw new PortError("gitLocal", `git merge-base 失败（${repoPath}）：${r.stderr.trim().split("\n")[0]}`);
  }

  /** 目标分支检出在哪个 worktree（没检出返回 null） */
  private async worktreeOf(repoPath: string, branch: string): Promise<string | null> {
    const out = await this.git(repoPath, ["worktree", "list", "--porcelain"]);
    let cur: string | null = null;
    for (const l of out.split("\n")) {
      if (l.startsWith("worktree ")) cur = l.slice(9);
      else if (l === `branch refs/heads/${branch}` && cur) return cur;
    }
    return null;
  }

  async mergeInto(repoPath: string, o: { sourceSha: string; targetBranch: string; message: string }): Promise<LocalMergeResult> {
    return withRepoLock(repoPath, async () => {
      const ref = `refs/heads/${o.targetBranch}`;
      const before = await this.revParse(repoPath, ref);
      if (!before) throw new PortError("gitLocal", `本机仓库 ${repoPath} 没有目标分支 ${o.targetBranch}`);
      if (await this.isAncestor(repoPath, o.sourceSha, before))
        return { ok: false, reason: "up_to_date", message: `${o.sourceSha.slice(0, 8)} 已经在 ${o.targetBranch} 里` };
      const commits = (await this.commitsBetween(repoPath, before, o.sourceSha)).map((c) => c.sha);
      const wtTarget = await this.worktreeOf(repoPath, o.targetBranch);
      if (wtTarget) {
        const st = await this.raw(wtTarget, ["status", "--porcelain", "--untracked-files=no"]);
        if (!st.ok || st.stdout.trim())
          return { ok: false, reason: "target_dirty", message: `${o.targetBranch} 检出在 ${wtTarget}，那里有未提交的改动，不能合入`, files: st.stdout.split("\n").map((x) => x.slice(3).trim()).filter(Boolean) };
      }
      // 临时 worktree 里做合入提交（不动任何人的工作目录）
      const tmp = await mkdtemp(path.join(os.tmpdir(), "gix3-merge-"));
      const add = await this.raw(repoPath, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", tmp, before], 60000);
      if (!add.ok) {
        await rm(tmp, { recursive: true, force: true });
        throw new PortError("gitLocal", `建临时 worktree 失败：${add.stderr.trim().split("\n").pop()}`);
      }
      try {
        const m = await this.raw(tmp, ["-c", "core.hooksPath=/dev/null", "merge", "--no-ff", "--no-verify", "-m", o.message, o.sourceSha], 120000);
        if (!m.ok) {
          const conf = await this.raw(tmp, ["diff", "--name-only", "--diff-filter=U"]);
          await this.raw(tmp, ["merge", "--abort"]);
          const files = conf.stdout.split("\n").map((x) => x.trim()).filter(Boolean);
          if (files.length) return { ok: false, reason: "conflict", message: `合进 ${o.targetBranch} 有冲突：${files.join("、")}`, files };
          throw new PortError("gitLocal", `git merge 失败：${(m.stderr || m.stdout).trim().split("\n").slice(-2).join(" ")}`);
        }
        const mergeSha = (await this.git(tmp, ["rev-parse", "HEAD"])).trim();
        if (wtTarget) {
          // 目标分支检出着：只在那里快进（它干净，且仍指向 before）
          const nowHead = await this.revParse(repoPath, ref);
          if (nowHead !== before) return { ok: false, reason: "target_moved", message: `合入过程中 ${o.targetBranch} 从 ${before.slice(0, 8)} 变成了 ${nowHead?.slice(0, 8)}` };
          const ff = await this.raw(wtTarget, ["-c", "core.hooksPath=/dev/null", "merge", "--ff-only", mergeSha], 120000);
          if (!ff.ok) throw new PortError("gitLocal", `在 ${wtTarget} 快进到合入提交失败：${ff.stderr.trim().split("\n").pop()}`);
          return { ok: true, merge_sha: mergeSha, target_before: before, mode: "worktree_ff", worktree: wtTarget, commits };
        }
        const upd = await this.raw(repoPath, ["update-ref", "-m", `gix3: ${o.message}`, ref, mergeSha, before]);
        if (!upd.ok) return { ok: false, reason: "target_moved", message: `${o.targetBranch} 在合入过程中被改了：${upd.stderr.trim().split("\n").pop()}` };
        return { ok: true, merge_sha: mergeSha, target_before: before, mode: "ref_update", worktree: null, commits };
      } finally {
        const r = await this.raw(repoPath, ["worktree", "remove", "--force", tmp], 60000);
        if (!r.ok) {
          await rm(tmp, { recursive: true, force: true });
          await this.raw(repoPath, ["worktree", "prune"]);
        }
      }
    });
  }

  async blameLine(repoPath: string, file: string, line: number, ref?: string): Promise<LocalCommit | null> {
    const out = await this.tryGit(repoPath, ["blame", "--porcelain", "-L", `${line},${line}`, ref ?? "HEAD", "--", file]);
    if (!out) return null;
    const sha = out.split(" ")[0]!;
    const title = /^summary (.*)$/m.exec(out)?.[1] ?? "";
    const t = /^author-time (\d+)$/m.exec(out)?.[1];
    return { sha, title, authoredAt: t ? new Date(Number(t) * 1000).toISOString() : "" };
  }
}
