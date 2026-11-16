import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PortError, type GitLocalPort, type LocalBranch, type LocalCommit, type LocalCommitFiles } from "@gix3/core";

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
    const out = await this.git(repoPath, ["diff", "--name-only", `${base}...${ref}`]);
    return out.split("\n").map((s) => s.trim()).filter(Boolean);
  }

  async logSince(repoPath: string, ref: string, since: string): Promise<LocalCommitFiles[]> {
    const out = await this.git(repoPath, ["log", `--since=${since}`, "--name-only", "--format=%x1e%H%x1f%aI%x1f%s", ref]);
    return this.parseLog(out);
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
