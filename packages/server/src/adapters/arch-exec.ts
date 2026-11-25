import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterArgs, ARCH_CLI, hasTaskTrailer, isRunnerCommit, taskTrailer, type ArchApplyRecord, type ArchApplyRequest, type ArchArchiveRequest, type ArchDiffRecord, type ArchDiffRequest, type ArchPort, type ArchStaleRecord, type ArchStaleRequest, type ArchStep, type ArchTaskCommit, type ArchTaskCommitsRecord, type ArchTaskCommitsRequest, type ArchSummaryRecord, type ArchSummaryRequest, parseArchSummary } from "@gix3/core";

/**
 * 执行机调架构台（融合 W4；core/ports/arch.ts）：
 * - apply（G10，契约 X6 §6.5，P4 = A）：在 $ARCH_DESK 所在仓库、当前检出的分支（描述分支）上
 *   ① 确认卡上的改动在工作区里（已在 = 照用；不在但 diff 能干净打上 = 打上；都不行 = 不执行）；
 *   ② 卡外的描述文件（model/<项目>/ 下）有未提交改动 = 不执行（P8：own 加 --files 前的兜底）；
 *   ③ 按序跑 `npm --prefix "$ARCH_DESK" run -s arch -- own|baseline|review …`（参数见 core 的 desk-contract.ts：own 带 --files 只登记卡上的文件，review 带 --modules）；
 *   ④ 卡上的文件 + 命令改到的文件一起提交，提交人「GIX 执行机」，提交说明由 core 给（带 GIX-Card: K-n）。
 *   同一时间只做一件（进程内排队），git 与命令都带超时。命令失败不提交、不回滚工作区（留给人看）。
 * - diff（57 号 C-2）：卡上没附 diff 的文件在描述仓库里算 `git diff`（未跟踪的新文件对 /dev/null 算），路径相对描述目录；apply 前再算一次核对。
 * - archive（C-8，X10「合入后尝试归档」）：描述目录干净时跑 `arch sketch archive <设计>`，命令改到的文件提交；三关不过（非 0）不提交。
 * - taskCommits（65 号 C-1）：在描述分支（HEAD）上找 / 核对提交说明里有 `GIX-Task: <任务号>` 一行的提交；只读，不排队。
 * - stale（G11，55 号 X10）：`arch stale --project --base --head --schema 1 --json`，ARCH_SOURCE_ROOT_<项目> 指被描述项目的本机仓库；只读。
 * ARCH_DESK 沿用执行机环境（config.yaml 的 runner.env），没有就退到服务进程环境。
 */

export interface ArchExecOptions {
  /** 执行机环境（runner.env，已展开 ~） */
  env?: Record<string, string>;
  /** bash 路径（测试可改） */
  bash?: string;
  ownTimeoutSec?: number;
  baselineTimeoutSec?: number;
  reviewTimeoutSec?: number;
  archiveTimeoutSec?: number;
  staleTimeoutSec?: number;
  /** 第三轮 S2：arch summary（出卡时同步调，要短） */
  summaryTimeoutSec?: number;
  /** 提交人（缺省「GIX 执行机」） */
  committer?: { name: string; email: string };
}

const GIT_TIMEOUT = 60_000;
const OUT_MAX = 4 * 1024 * 1024;

interface Out {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: string | null;
  ms: number;
}

function run(file: string, args: string[], o: { cwd: string; env?: NodeJS.ProcessEnv; timeout: number }): Promise<Out> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    execFile(file, args, { cwd: o.cwd, env: o.env ?? process.env, timeout: o.timeout, maxBuffer: OUT_MAX, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean; signal?: string }) | null;
      const code = !e ? 0 : typeof e.code === "number" ? e.code : null;
      const spawnError = e && typeof e.code === "string" && e.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? e.message : null;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), timedOut: !!e?.killed && code === null, spawnError, ms: Date.now() - t0 });
    });
  });
}

const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => run("git", args, { cwd, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, timeout: GIT_TIMEOUT });

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** ARCH_SOURCE_ROOT_<项目>：项目 ID 转大写、非字母数字换 _（契约 §0.3） */
export const sourceRootVar = (project: string) => `ARCH_SOURCE_ROOT_${project.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

const stepOf = (command: string, o: Out): ArchStep => ({
  command,
  exit_code: o.code,
  timed_out: o.timedOut,
  spawn_error: o.spawnError,
  duration_ms: o.ms,
  stdout: o.stdout.slice(-64_000),
  stderr: o.stderr.slice(-64_000),
});

/** 给只有 @@ 块的 diff 补上文件头（路径相对描述目录） */
export function patchOf(f: { path: string; change: string; diff?: string }): string {
  const d = f.diff ?? "";
  const body = d.endsWith("\n") ? d : `${d}\n`;
  if (/^(diff --git |--- )/m.test(d) && /^\+\+\+ /m.test(d)) return body;
  const a = f.change === "added" ? "/dev/null" : `a/${f.path}`;
  const b = f.change === "removed" ? "/dev/null" : `b/${f.path}`;
  return `--- ${a}\n+++ ${b}\n${body}`;
}

/** git status --porcelain -z → 路径集合（重命名两边都算） */
function porcelainPaths(z: string): string[] {
  const out: string[] = [];
  const parts = z.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    out.push(e.slice(3));
    if (xy[0] === "R" || xy[0] === "C") out.push(parts[++i]!);
  }
  return out;
}

const hashFile = (p: string): string => {
  try {
    return createHash("sha256").update(readFileSync(p)).digest("hex");
  } catch {
    return "(没有)";
  }
};

export class ArchExec implements ArchPort {
  private readonly o: Required<Omit<ArchExecOptions, "committer">> & { committer: { name: string; email: string } };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(o: ArchExecOptions = {}) {
    this.o = { env: {}, bash: "/bin/bash", ownTimeoutSec: 300, baselineTimeoutSec: 1800, reviewTimeoutSec: 300, archiveTimeoutSec: 600, staleTimeoutSec: 300, summaryTimeoutSec: 20, committer: { name: "GIX 执行机", email: "gix-runner@localhost" }, ...o };
  }

  private archDesk(): string | null {
    const v = this.o.env.ARCH_DESK ?? process.env.ARCH_DESK;
    return v && v.trim() ? v.trim() : null;
  }

  private env(extra: Record<string, string>): NodeJS.ProcessEnv {
    const e: NodeJS.ProcessEnv = { ...process.env, ...this.o.env, ...extra };
    delete e.GIX3_TOKEN;
    return e;
  }

  /** npm --prefix "$ARCH_DESK" run -s arch -- <args>（经 bash，PATH 同执行机） */
  private arch(args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeoutSec: number }): Promise<Out> {
    const script = `npm --prefix "$ARCH_DESK" run -s arch -- ${args.map(sq).join(" ")}`;
    return run(this.o.bash, ["-c", script], { cwd: o.cwd, env: o.env, timeout: o.timeoutSec * 1000 });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  apply(req: ArchApplyRequest): Promise<ArchApplyRecord> {
    return this.serial(() => this.apply0(req));
  }

  /** 架构台仓库：$ARCH_DESK 的 git 顶层、当前分支（描述分支）、描述目录（相对仓库根） */
  private async repo(archProject: string): Promise<{ desk: string; root: string; branch: string; modelRel: string } | { code: "env"; message: string; repo?: string }> {
    const desk0 = this.archDesk();
    if (!desk0) return { code: "env", message: "执行机环境没有 ARCH_DESK（config.yaml 的 runner.env 里配架构台检出目录）" };
    if (!existsSync(path.join(desk0, "package.json"))) return { code: "env", message: `ARCH_DESK=${desk0} 下没有 package.json，不是架构台包目录` };
    // git 顶层给的是真实路径（macOS /var → /private/var）：两边都按真实路径算相对位置
    const desk = realpathSync(desk0);
    const top = await git(desk, ["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) return { code: "env", message: `ARCH_DESK=${desk} 不在 git 仓库里：${top.stderr.trim()}` };
    const root = realpathSync(top.stdout.trim());
    const br = await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
    if (br.code !== 0 || !br.stdout.trim()) return { code: "env", message: "架构台仓库当前不在分支上（游离 HEAD），不知道描述分支是哪个", repo: path.basename(root) };
    const mr0 = path.resolve(desk, this.o.env.ARCH_MODEL_ROOT ?? process.env.ARCH_MODEL_ROOT ?? "model");
    const modelRoot = existsSync(mr0) ? realpathSync(mr0) : mr0;
    const modelRel = path.relative(root, path.join(modelRoot, archProject)).split(path.sep).join("/");
    if (modelRel.startsWith("..")) return { code: "env", message: `描述目录 ${modelRoot} 不在架构台仓库里`, repo: path.basename(root) };
    return { desk, root, branch: br.stdout.trim(), modelRel };
  }

  /** 一个描述文件相对描述分支 HEAD 的 diff（路径相对描述目录）；没有改动为 ""；算不出抛错 */
  private async fileDiff(root: string, modelRel: string, rel: string): Promise<string> {
    const full = `${modelRel}/${rel}`;
    const tracked = await git(root, ["ls-files", "--error-unmatch", "--", full]);
    if (tracked.code === 0) {
      const d = await git(root, ["diff", "--no-color", "--no-ext-diff", `--relative=${modelRel}`, "HEAD", "--", full]);
      if (d.code !== 0) throw new Error(d.stderr.trim().slice(0, 300) || `git diff 退出码 ${d.code}`);
      return d.stdout;
    }
    if (!existsSync(path.join(root, full))) return "";
    // 未跟踪的新文件：对 /dev/null 算（退出码 1 = 有差异）
    const d = await git(path.join(root, modelRel), ["diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", rel]);
    if (d.code !== 0 && d.code !== 1) throw new Error(d.stderr.trim().slice(0, 300) || `git diff 退出码 ${d.code}`);
    return d.stdout;
  }

  async diff(req: ArchDiffRequest): Promise<ArchDiffRecord> {
    const r = await this.repo(req.archProject);
    if ("code" in r) return { files: req.files.map((f) => ({ path: f.path, diff: null, error: r.message })), error: r.message };
    const files: ArchDiffRecord["files"] = [];
    for (const f of req.files) {
      try {
        const d = await this.fileDiff(r.root, r.modelRel, f.path);
        files.push(d.trim() ? { path: f.path, diff: d.slice(0, 400_000), error: null } : { path: f.path, diff: null, error: "描述分支的工作区里这个文件没有改动" });
      } catch (e) {
        files.push({ path: f.path, diff: null, error: `git diff 没算成：${(e as Error).message}` });
      }
    }
    return { files, error: null };
  }

  private async apply0(req: ArchApplyRequest): Promise<ArchApplyRecord> {
    const rec: ArchApplyRecord = { commands: [], steps: [], repo: null, branch: null, commit: null, exit: null, files: [], error: null };
    const fail = (code: NonNullable<ArchApplyRecord["error"]>["code"], message: string) => ({ ...rec, error: { code, message } });
    const r = await this.repo(req.archProject);
    if ("code" in r) {
      rec.repo = r.repo ?? null;
      return fail("env", r.message);
    }
    const { desk, root, modelRel } = r;
    rec.repo = path.basename(root);
    rec.branch = r.branch;
    const cardPaths = req.files.map((f) => `${modelRel}/${f.path}`);

    // ① 卡上的改动在不在工作区
    const tmp = mkdtempSync(path.join(tmpdir(), "gix3-arch-apply-"));
    try {
      for (const f of req.files) {
        const abs = path.join(root, modelRel, f.path);
        if (!f.diff?.trim()) {
          const has = existsSync(abs);
          if ((f.change === "removed") === has) return fail("diff", `卡上说 ${f.path} ${f.change === "removed" ? "删掉了" : "改了"}，描述分支的工作区里对不上`);
          // 57 号 C-2：卡上那份是执行机出卡时算给人看的，落盘前再算一次，不一样就不落盘（人看到的不是要提交的）
          if (f.shown_diff !== undefined) {
            let now: string;
            try {
              now = (await this.fileDiff(root, modelRel, f.path)).slice(0, 400_000);
            } catch (e) {
              return fail("diff", `落盘前重算 ${f.path} 的 diff 没算成：${(e as Error).message}`);
            }
            if (now !== f.shown_diff) return fail("diff", `${f.path} 在出卡之后又改过，和卡上给人看的 diff 不一样了；请架构台重发请求`);
          }
          continue;
        }
        const pf = path.join(tmp, "p.diff");
        writeFileSync(pf, patchOf(f));
        const rev = await git(root, ["apply", "--check", "-R", `--directory=${modelRel}`, pf]);
        if (rev.code === 0) continue;
        const fwd = await git(root, ["apply", "--check", `--directory=${modelRel}`, pf]);
        if (fwd.code !== 0) return fail("diff", `卡上 ${f.path} 的改动对不上描述分支现在的文件：${(fwd.stderr || rev.stderr).trim().slice(0, 500)}`);
        const ap = await git(root, ["apply", `--directory=${modelRel}`, pf]);
        if (ap.code !== 0) return fail("diff", `打不上卡上 ${f.path} 的改动：${ap.stderr.trim().slice(0, 500)}`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // ② 卡外的描述文件有没有未提交的改动
    const snap = async () => {
      const st = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
      const m = new Map<string, string>();
      for (const p of porcelainPaths(st.stdout)) m.set(p, hashFile(path.join(root, p)));
      return m;
    };
    const before = await snap();
    const card = new Set(cardPaths);
    const outside = [...before.keys()].filter((p) => p.startsWith(`${modelRel}/`) && !card.has(p));
    if (outside.length)
      return fail("outside", `卡外还有未确认的改动：${outside.slice(0, 10).map((p) => p.slice(modelRel.length + 1)).join("、")}${outside.length > 10 ? ` 等 ${outside.length} 个` : ""}`);

    // ③ 按序执行
    const env = this.env({ ARCH_DESK: desk, ...(req.sourceRoot ? { [sourceRootVar(req.archProject)]: req.sourceRoot } : {}) });
    for (const a of req.after) {
      const args = afterArgs(a, req);
      const shown = `npm run arch -- ${args.join(" ")}`;
      rec.commands.push(shown);
      const o = await this.arch(args, { cwd: desk, env, timeoutSec: a === "own" ? this.o.ownTimeoutSec : a === "review" ? this.o.reviewTimeoutSec : this.o.baselineTimeoutSec });
      rec.steps.push(stepOf(shown, o));
      rec.exit = o.code;
      if (o.code !== 0) return fail(o.spawnError || o.code === 126 || o.code === 127 ? "env" : "command", `${shown} ${o.timedOut ? "超时" : `退出码 ${o.code ?? "无"}`}：${(o.stderr || o.stdout).trim().slice(-500)}`);
    }

    // ④ 卡上的文件 + 命令改到的文件一起提交
    const after = await snap();
    const changed = [...after.keys()].filter((p) => before.get(p) !== after.get(p));
    // 只收真有改动的：卡上的文件（工作区里改着的）+ 命令改到的 + 命令改回干净的
    const dirty = new Set([...before.keys(), ...after.keys()]);
    const paths = [...new Set([...cardPaths.filter((p) => dirty.has(p)), ...changed, ...[...before.keys()].filter((p) => !after.has(p))])].sort();
    if (!paths.length) return rec;
    const add = await git(root, ["add", "-A", "--", ...paths]);
    if (add.code !== 0) return fail("commit", `git add 失败：${add.stderr.trim().slice(0, 500)}`);
    const staged = await git(root, ["diff", "--cached", "--name-only", "--", ...paths]);
    rec.files = staged.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
    if (!rec.files.length) return rec;
    const mf = path.join(mkdtempSync(path.join(tmpdir(), "gix3-arch-msg-")), "msg");
    writeFileSync(mf, req.message.endsWith("\n") ? req.message : `${req.message}\n`);
    try {
      const c = await git(root, ["-c", `user.name=${this.o.committer.name}`, "-c", `user.email=${this.o.committer.email}`, "commit", "--no-verify", "-q", "-F", mf, "--only", "--", ...rec.files]);
      if (c.code !== 0) return fail("commit", `提交失败：${(c.stderr || c.stdout).trim().slice(0, 500)}`);
    } finally {
      rmSync(path.dirname(mf), { recursive: true, force: true });
    }
    const h = await git(root, ["rev-parse", "HEAD"]);
    rec.commit = h.stdout.trim() || null;
    return rec;
  }

  archive(req: ArchArchiveRequest): Promise<ArchApplyRecord> {
    return this.serial(() => this.archive0(req));
  }

  /** C-8：描述目录干净才跑（不把别人没提交的描述改动混进来）；命令改到的文件提交到描述分支 */
  private async archive0(req: ArchArchiveRequest): Promise<ArchApplyRecord> {
    const rec: ArchApplyRecord = { commands: [], steps: [], repo: null, branch: null, commit: null, exit: null, files: [], error: null };
    const fail = (code: NonNullable<ArchApplyRecord["error"]>["code"], message: string) => ({ ...rec, error: { code, message } });
    const r = await this.repo(req.archProject);
    if ("code" in r) {
      rec.repo = r.repo ?? null;
      return fail("env", r.message);
    }
    const { desk, root, modelRel } = r;
    rec.repo = path.basename(root);
    rec.branch = r.branch;
    const st0 = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const dirty0 = porcelainPaths(st0.stdout).filter((p) => p.startsWith(`${modelRel}/`));
    if (dirty0.length) return fail("outside", `描述目录有未提交的改动，先不归档：${dirty0.slice(0, 10).map((p) => p.slice(modelRel.length + 1)).join("、")}`);
    const args = ARCH_CLI.sketchArchive(req.archProject, req.design);
    const shown = `npm run arch -- ${args.join(" ")}`;
    rec.commands.push(shown);
    const env = this.env({ ARCH_DESK: desk, ...(req.sourceRoot ? { [sourceRootVar(req.archProject)]: req.sourceRoot } : {}) });
    const o = await this.arch(args, { cwd: desk, env, timeoutSec: this.o.archiveTimeoutSec });
    rec.steps.push(stepOf(shown, o));
    rec.exit = o.code;
    if (o.code !== 0) return fail(o.spawnError || o.code === 126 || o.code === 127 ? "env" : "command", `${shown} ${o.timedOut ? "超时" : `退出码 ${o.code ?? "无"}`}：${(o.stderr || o.stdout).trim().slice(-500)}`);
    const st1 = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const paths = porcelainPaths(st1.stdout).filter((p) => p.startsWith(`${modelRel}/`)).sort();
    if (!paths.length) return rec;
    const add = await git(root, ["add", "-A", "--", ...paths]);
    if (add.code !== 0) return fail("commit", `git add 失败：${add.stderr.trim().slice(0, 500)}`);
    const staged = await git(root, ["diff", "--cached", "--name-only", "--", ...paths]);
    rec.files = staged.stdout.split("\n").map((x) => x.trim()).filter(Boolean);
    if (!rec.files.length) return rec;
    const mf = path.join(mkdtempSync(path.join(tmpdir(), "gix3-arch-msg-")), "msg");
    writeFileSync(mf, req.message.endsWith("\n") ? req.message : `${req.message}\n`);
    try {
      const c = await git(root, ["-c", `user.name=${this.o.committer.name}`, "-c", `user.email=${this.o.committer.email}`, "commit", "--no-verify", "-q", "-F", mf, "--only", "--", ...rec.files]);
      if (c.code !== 0) return fail("commit", `提交失败：${(c.stderr || c.stdout).trim().slice(0, 500)}`);
    } finally {
      rmSync(path.dirname(mf), { recursive: true, force: true });
    }
    const h = await git(root, ["rev-parse", "HEAD"]);
    rec.commit = h.stdout.trim() || null;
    return rec;
  }

  /** 65 号 C-1：汇报的提交号逐个核（在仓库里、在描述分支上、有 GIX-Task 这一行）；没给就在描述分支上找最近 20 个 */
  async taskCommits(req: ArchTaskCommitsRequest): Promise<ArchTaskCommitsRecord> {
    const r = await this.repo(req.archProject);
    if ("code" in r) return { repo: r.repo ?? null, branch: null, commits: [], rejected: [], error: r.message };
    const out: ArchTaskCommitsRecord = { repo: path.basename(r.root), branch: r.branch, commits: [], rejected: [], error: null };
    const FMT = "--format=%H%x1f%cI%x1f%B%x1e";
    const parse = (raw: string): Array<ArchTaskCommit & { body: string }> =>
      raw
        .split("\x1e")
        .map((x) => x.replace(/^\n+/, ""))
        .filter((x) => x.includes("\x1f"))
        .map((x) => {
          const [sha, at, body] = x.split("\x1f") as [string, string, string];
          return { sha: sha.trim(), at: at.trim() || null, subject: body.split("\n")[0]!.trim(), runner: isRunnerCommit(body), body };
        });
    const strip = ({ body: _b, ...c }: ArchTaskCommit & { body: string }): ArchTaskCommit => c;
    if (!req.commits?.length) {
      const l = await git(r.root, ["log", "HEAD", "--max-count=20", "--fixed-strings", `--grep=${taskTrailer(req.task)}`, FMT]);
      if (l.code !== 0) return { ...out, error: `git log 没查成：${l.stderr.trim().slice(0, 300)}` };
      out.commits = parse(l.stdout).filter((c) => hasTaskTrailer(c.body, req.task)).map(strip);
      return out;
    }
    for (const c of [...new Set(req.commits.map((x) => x.trim()))].slice(0, 20)) {
      if (!/^[0-9a-fA-F]{4,64}$/.test(c)) {
        out.rejected.push({ commit: c, why: "不是提交号" });
        continue;
      }
      const v = await git(r.root, ["rev-parse", "--verify", "-q", `${c}^{commit}`]);
      if (v.code !== 0) {
        out.rejected.push({ commit: c, why: "描述仓库里没有这个提交" });
        continue;
      }
      const sha = v.stdout.trim();
      const anc = await git(r.root, ["merge-base", "--is-ancestor", sha, "HEAD"]);
      if (anc.code !== 0) {
        out.rejected.push({ commit: c, why: `不在描述分支 ${r.branch} 上` });
        continue;
      }
      const l = await git(r.root, ["log", "-1", FMT, sha]);
      const got = parse(l.stdout)[0];
      if (!got) {
        out.rejected.push({ commit: c, why: "读不到提交说明" });
        continue;
      }
      if (!hasTaskTrailer(got.body, req.task)) {
        out.rejected.push({ commit: c, why: `提交说明里没有「${taskTrailer(req.task)}」这一行` });
        continue;
      }
      out.commits.push(strip(got));
    }
    return out;
  }

  /** 第三轮 S2：`arch summary`（20 号「第三轮补充」S2.1，只读，在 $ARCH_DESK 里跑；短超时，查不到不挡出卡）。带草图时写进临时文件传 --sketch */
  async summary(req: ArchSummaryRequest): Promise<ArchSummaryRecord> {
    const desk = this.archDesk();
    if (!desk) return { modules: [], error: "执行机环境没有 ARCH_DESK" };
    if (!existsSync(path.join(desk, "package.json"))) return { modules: [], error: `ARCH_DESK=${desk} 下没有 package.json` };
    if (!req.ids.length) return { modules: [], error: null };
    const tmp = req.sketch ? mkdtempSync(path.join(tmpdir(), "gix3-summary-")) : null;
    try {
      const file = tmp ? path.join(tmp, "sketch.yaml") : null;
      if (file) writeFileSync(file, req.sketch!);
      const args = ARCH_CLI.summary(req.archProject, req.ids, file);
      const o = await this.arch(args, { cwd: desk, env: this.env({ ARCH_DESK: desk }), timeoutSec: this.o.summaryTimeoutSec });
      if (o.spawnError) return { modules: [], error: `命令没起来：${o.spawnError}` };
      let json: unknown = null;
      try {
        json = JSON.parse(o.stdout.trim());
      } catch {
        json = null;
      }
      const err = json && typeof json === "object" ? (json as { error?: { message?: string } }).error : null;
      if (o.code !== 0) return { modules: [], error: `arch summary 退出码 ${o.code}：${err?.message ?? o.stderr.trim().slice(-300)}` };
      if (json === null) return { modules: [], error: "arch summary 的输出不是 JSON" };
      const r = parseArchSummary(json);
      return r ? { modules: r.modules, home: r.home, error: null } : { modules: [], error: "arch summary 的输出认不出（要 { modules } 或数组）" };
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true });
    }
  }

  async stale(req: ArchStaleRequest): Promise<ArchStaleRecord> {
    const desk = this.archDesk();
    const base: ArchStaleRecord = { step: null, json: null, arch_desk_commit: null, env_error: null };
    if (!desk) return { ...base, env_error: "执行机环境没有 ARCH_DESK（config.yaml 的 runner.env 里配架构台检出目录）" };
    if (!existsSync(path.join(desk, "package.json"))) return { ...base, env_error: `ARCH_DESK=${desk} 下没有 package.json` };
    const h = await git(desk, ["rev-parse", "HEAD"]);
    const commit = h.code === 0 && /^[0-9a-f]{40}$/.test(h.stdout.trim()) ? h.stdout.trim() : null;
    const args = ARCH_CLI.stale(req.archProject, req.base, req.head);
    const env = this.env({ ARCH_DESK: desk, [sourceRootVar(req.archProject)]: req.repoPath });
    const o = await this.arch(args, { cwd: req.repoPath, env, timeoutSec: this.o.staleTimeoutSec });
    const step = stepOf(`npm run arch -- ${args.join(" ")}`, o);
    let json: unknown = null;
    try {
      json = JSON.parse(o.stdout.trim());
    } catch {
      json = null;
    }
    const envError = o.spawnError ? `命令没起来：${o.spawnError}` : o.code === 126 || o.code === 127 ? `命令不在（退出码 ${o.code}）：${o.stderr.trim().slice(-300)}` : null;
    return { step, json, arch_desk_commit: commit, env_error: envError };
  }
}
