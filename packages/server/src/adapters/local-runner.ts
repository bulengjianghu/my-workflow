import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RunnerPort, RunnerRecord, RunnerRequest, RunnerStep } from "@gix3/core";
import { withRepoLock } from "./repo-lock.ts";

/**
 * 本机 runner 真实现（决策 R-D2 / R-D5 / R-D8）：
 * 1. 本机仓库没有 MR 头提交 → `git fetch origin <sha>`，不行再 fetch `refs/merge-requests/<iid>/head`；
 * 2. `git worktree add --detach <数据目录>/runner/<runId> <sha>`（不动开发者工作目录），记 HEAD 与 git status 是否干净；
 * 3. 按 spec 软链被 git 忽略的缓存目录（node_modules、构建产物等），记链接目标与修改时间；
 * 4. 探环境（shell_init、requires.bins、工具版本）→ setup → requires.files → commands，每步 bash -c、独立进程组、超时杀整组；
 * 5. 读 junit（展示用）、测试文件哈希（建好 worktree 立即算，= 该提交里的内容）、跑完后被改的已跟踪文件；
 * 6. 无论成败删 worktree（`git worktree remove --force`，失败再 rm + prune）。
 * 只记录，不判定；任何一步前提不满足写 env_error 并停下。
 */

const OUT_MAX = 32 * 1024 * 1024;
const JUNIT_MAX = 16 * 1024 * 1024;
const GIT_TIMEOUT = 60_000;
const FETCH_TIMEOUT = 300_000;
const WORKTREE_TIMEOUT = 300_000;
const PROBE_TIMEOUT = 120_000;
const KILL_GRACE = 5_000;

const sha256File = (p: string): string | null => {
  try {
    if (!statSync(p).isFile()) return null;
    return createHash("sha256").update(readFileSync(p)).digest("hex");
  } catch {
    return null;
  }
};

interface GitOut {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

function git(args: string[], timeout = GIT_TIMEOUT): Promise<GitOut> {
  return new Promise((resolve) => {
    execFile("git", args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : null) : 0;
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")), code });
    });
  });
}


/** 按 macOS 调度优先级归类（R-D10）：≤4 后台（darwin_bg，限 CPU、合并定时器）；<31 受限（launchd Standard 等）；≥31 正常（同终端） */
export function schedClass(pri: string | null | undefined): string | null {
  const n = Number(pri);
  if (!pri || !Number.isFinite(n)) return null;
  return n <= 4 ? "background" : n < 31 ? "throttled" : "normal";
}

export interface LocalRunnerOptions {
  /** 每条命令默认超时（秒） */
  defaultTimeoutSec?: number;
  defaultSetupTimeoutSec?: number;
  /** bash 路径（测试可改） */
  bash?: string;
  /**
   * 融合 W1 收尾 G-7：执行机环境（config.yaml 的 runner.env），给每次执行加的环境变量，如 ARCH_DESK=<架构台检出目录>。
   * 检查项的 run.env 不写死本机路径（契约 §0.3），由这里给；优先级低于检查项的 run.env。
   */
  env?: Record<string, string>;
}

export class LocalRunner implements RunnerPort {
  private readonly o: Required<LocalRunnerOptions>;
  constructor(o: LocalRunnerOptions = {}) {
    this.o = { defaultTimeoutSec: 600, defaultSetupTimeoutSec: 900, bash: "/bin/bash", env: {}, ...o };
  }

  /** 跑一段 shell：独立进程组，超时先 TERM 再 KILL 整组 */
  private step(phase: RunnerStep["phase"], command: string, script: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<RunnerStep> {
    const t0 = Date.now();
    const started_at = new Date(t0).toISOString();
    return new Promise((resolve) => {
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outN = 0;
      let errN = 0;
      let outTrunc = false;
      let errTrunc = false;
      let timedOut = false;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let hard: NodeJS.Timeout | undefined;
      const finish = (exit: number | null, signal: string | null, spawnError: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(hard);
        const t1 = Date.now();
        resolve({
          phase,
          command,
          exit_code: exit,
          signal,
          timed_out: timedOut,
          spawn_error: spawnError,
          started_at,
          finished_at: new Date(t1).toISOString(),
          duration_ms: t1 - t0,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
          stdout_truncated: outTrunc,
          stderr_truncated: errTrunc,
        });
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(this.o.bash, ["-c", script], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        finish(null, null, (e as Error).message);
        return;
      }
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, sig);
        } catch {
          /* 已退出 */
        }
      };
      timer = setTimeout(() => {
        timedOut = true;
        killGroup("SIGTERM");
        hard = setTimeout(() => {
          killGroup("SIGKILL");
          // 子孙进程脱离进程组还占着管道时不无限等
          setTimeout(() => finish(null, "SIGKILL", null), KILL_GRACE);
        }, KILL_GRACE);
      }, timeoutMs);
      child.stdout!.on("data", (b: Buffer) => {
        if (outN >= OUT_MAX) return void (outTrunc = true);
        out.push(b.subarray(0, OUT_MAX - outN));
        outN += b.length;
        if (outN > OUT_MAX) outTrunc = true;
      });
      child.stderr!.on("data", (b: Buffer) => {
        if (errN >= OUT_MAX) return void (errTrunc = true);
        err.push(b.subarray(0, OUT_MAX - errN));
        errN += b.length;
        if (errN > OUT_MAX) errTrunc = true;
      });
      child.on("error", (e) => finish(null, null, e.message));
      child.on("close", (code, signal) => finish(code, signal, null));
    });
  }

  async run(req: RunnerRequest): Promise<RunnerRecord> {
    const spec = req.spec;
    const wt = path.join(req.workRoot, req.runId);
    const rec: RunnerRecord = {
      commit: req.commit,
      started_at: new Date().toISOString(),
      finished_at: "",
      fetch: { needed: false, ok: true, detail: null },
      worktree: { path: wt, created: false, head: null, clean_before: null, dirty_after: [], removed: false },
      linked: [],
      env: {},
      steps: [],
      test_files: [],
      junit: null,
      tap: null,
      sketch_check: null,
      target: null,
      env_refs: {},
      env_error: null,
    };
    // 融合 W2 G7：约定里的草图写成 worktree 外的临时文件（不弄脏被验提交），跑完删掉
    const sketchFile = req.sketch ? path.join(req.workRoot, `${req.runId}.sketch.yaml`) : null;
    const done = (envError?: string) => {
      if (envError && !rec.env_error) rec.env_error = envError;
      rec.finished_at = new Date().toISOString();
      return rec;
    };
    const repo = req.repoPath;
    if (!existsSync(path.join(repo, ".git"))) return done(`本机仓库不存在或不是 git 仓库：${repo}`);

    // 1. 提交
    const has = async () => (await git(["-C", repo, "cat-file", "-e", `${req.commit}^{commit}`])).ok;
    if (!(await has())) {
      rec.fetch.needed = true;
      const f1 = await git(["-C", repo, "fetch", "--no-tags", "origin", req.commit], FETCH_TIMEOUT);
      let detail = f1.ok ? "fetch origin <sha>" : `fetch origin <sha> 失败：${f1.stderr.trim().split("\n").pop()}`;
      if (!(await has()) && req.mrIid) {
        // GH-D6：兜底引用按托管端（GitHub 是 refs/pull/<n>/head）；不给沿用 GitLab 的写法
        const ref = req.mrHeadRef ?? `refs/merge-requests/${req.mrIid}/head`;
        const f2 = await git(["-C", repo, "fetch", "--no-tags", "origin", `+${ref}:refs/gix3-runner/mr-${req.mrIid}`], FETCH_TIMEOUT);
        detail += f2.ok ? `；fetch ${ref}` : `；fetch ${ref} 失败：${f2.stderr.trim().split("\n").pop()}`;
      }
      rec.fetch.ok = await has();
      rec.fetch.detail = detail;
      if (!rec.fetch.ok) return done(`本机仓库取不到提交 ${req.commit.slice(0, 8)}（${detail}）`);
    }

    // 2. worktree
    mkdirSync(req.workRoot, { recursive: true });
    if (existsSync(wt)) rmSync(wt, { recursive: true, force: true });
    const add = await withRepoLock(repo, () => git(["-C", repo, "worktree", "add", "--detach", wt, req.commit], WORKTREE_TIMEOUT));
    if (!add.ok) return done(`建临时 worktree 失败：${add.stderr.trim().split("\n").pop()}`);
    rec.worktree.created = true;
    try {
      const head = await git(["-C", wt, "rev-parse", "HEAD"]);
      rec.worktree.head = head.ok ? head.stdout.trim() : null;
      if (!rec.worktree.head || !rec.worktree.head.startsWith(req.commit) && !req.commit.startsWith(rec.worktree.head)) return done(`worktree 检出的提交 ${rec.worktree.head ?? "?"} 不是 ${req.commit}`);
      const st = await git(["-C", wt, "status", "--porcelain", "--untracked-files=all"]);
      rec.worktree.clean_before = st.ok ? st.stdout.trim() === "" : null;
      // 测试文件哈希：建好立即算（= 该提交里的内容，不受命令改动影响）
      const files = [...new Set([...(spec.test_files ?? []), ...req.testFiles])].sort();
      rec.test_files = files.map((f) => ({ path: f, sha256: sha256File(path.join(wt, f)) }));

      // 3. 软链：只许被 git 忽略的路径
      for (const p of spec.link ?? []) {
        const src = path.join(repo, p);
        if (!existsSync(src)) return done(`要软链的 ${p} 在本机仓库工作目录里不存在（${src}）：先在本机工作目录准备好，或改用 setup 现建`);
        // 「dir/」规则只匹配目录：worktree 里还没有这个路径，源是目录就按目录问
        const ign = await git(["-C", wt, "check-ignore", "-q", "--no-index", statSync(src).isDirectory() ? `${p.replace(/\/+$/, "")}/` : p]);
        if (!ign.ok) return done(`${p} 没被 git 忽略：只能软链缓存 / 构建产物这类被忽略的路径，受版本管理的文件必须来自被验的提交`);
        const dst = path.join(wt, p);
        if (existsSync(dst) || (() => { try { return lstatSync(dst).isSymbolicLink(); } catch { return false; } })()) return done(`${p} 在被验提交里已经存在，不能用软链覆盖`);
        mkdirSync(path.dirname(dst), { recursive: true });
        symlinkSync(src, dst);
        let mtime: string | null = null;
        try {
          mtime = statSync(src).mtime.toISOString();
        } catch {
          mtime = null;
        }
        rec.linked.push({ path: p, target: realpathSync(src), mtime });
      }

      // 4. 环境：服务进程环境 < 执行机环境（runner.env，G-7）< 检查项 run.env；GIX 注入的变量（目标分支、草图）最后写，不让检查项覆盖
      const gixEnv: Record<string, string> = {};
      if (req.targetRef) {
        gixEnv.GIX_TARGET_REF = req.targetRef;
        const ts = await git(["-C", repo, "rev-parse", "--verify", "--quiet", `${req.targetRef}^{commit}`]);
        const sha = ts.ok ? ts.stdout.trim() || null : null;
        rec.target = { ref: req.targetRef, sha };
        if (sha) gixEnv.GIX_TARGET_SHA = sha;
      }
      if (sketchFile) {
        writeFileSync(sketchFile, req.sketch!, "utf8");
        gixEnv.GIX_SKETCH = sketchFile;
      }
      const env: NodeJS.ProcessEnv = { ...process.env, ...this.o.env, ...(spec.env ?? {}), ...gixEnv, GIX3_RUNNER: "1", GIX3_RUN_ID: req.runId };
      delete env.GIX3_TOKEN;
      for (const k of spec.requires?.env ?? []) if (env[k] === undefined || (env[k] === "" && !(k in (spec.env ?? {})))) return done(`缺环境变量 ${k}（检查项 run.env、执行机环境 runner.env、服务进程环境里都没有）`);
      // G-6（契约 §0.1 P10）：requires.env 里指向 git 目录的变量记下检出的提交（如 $ARCH_DESK），只记不钉；setup 失败（环境异常）时也留着
      for (const k of spec.requires?.env ?? []) {
        const v = env[k];
        if (!v || !path.isAbsolute(v) || !existsSync(v)) continue;
        const h = await git(["-C", v, "rev-parse", "HEAD"]);
        if (h.ok && /^[0-9a-f]{40}$/.test(h.stdout.trim())) rec.env_refs![k] = h.stdout.trim();
      }
      const init = spec.shell_init?.trim() ? `${spec.shell_init.trim()}\n` : "";
      const bins = (spec.requires?.bins ?? []).map((b) => `command -v ${b} >/dev/null 2>&1 || { echo "缺命令：${b}" >&2; exit 127; }`).join("\n");
      const probeScript =
        `${init ? `{\n${init}} || { echo "shell_init 失败" >&2; exit 125; }\n` : ""}${bins}\n` +
        ["node --version", "npm --version", "pnpm --version", "git --version", "uname -sr"].map((c) => `printf '%s=%s\\n' '${c.split(" ")[0]}' "$(${c} 2>/dev/null | head -1)"`).join("\n") +
        // R-D10：命令实际拿到的调度等级（macOS PRI：4 = 后台 darwin_bg，31 = 终端 / 前台）
        `\nprintf 'sched_pri=%s\\n' "$(ps -o pri= -p $$ 2>/dev/null | tr -d ' ')"\nprintf 'sched_nice=%s\\n' "$(ps -o nice= -p $$ 2>/dev/null | tr -d ' ')"`;
      const probe = await this.step("probe", "（环境探测）", probeScript, wt, env, PROBE_TIMEOUT);
      rec.steps.push(probe);
      for (const line of probe.stdout.split("\n")) {
        const m = /^(node|npm|pnpm|git|uname|sched_pri|sched_nice)=(.*)$/.exec(line.trim());
        if (m) rec.env[m[1] === "uname" ? "os" : m[1]!] = m[2]!.trim() || null;
      }
      rec.env.platform = `${process.platform}-${process.arch}`;
      rec.env.sched_class = schedClass(rec.env.sched_pri);
      if (probe.spawn_error) return done(`bash 起不来：${probe.spawn_error}`);
      if (probe.timed_out) return done("环境探测超时（shell_init 卡住？）");
      if (probe.exit_code !== 0) return done(`环境不满足：${probe.stderr.trim().split("\n").slice(-3).join("；") || `探测退出码 ${probe.exit_code}`}`);

      // 5. setup → 前提文件 → commands
      const wrap = (cmd: string) => `${init}${cmd}`;
      for (const c of spec.setup ?? []) {
        const s = await this.step("setup", c, wrap(c), wt, env, (spec.setup_timeout_sec ?? this.o.defaultSetupTimeoutSec) * 1000);
        rec.steps.push(s);
        if (s.spawn_error || s.timed_out || s.exit_code !== 0) return done();
      }
      for (const f of spec.requires?.files ?? []) if (!existsSync(path.join(wt, f))) return done(`缺前提文件：${f}（setup 之后仍不存在）`);
      for (const c of spec.commands) {
        const s = await this.step("run", c, wrap(c), wt, env, (spec.timeout_sec ?? this.o.defaultTimeoutSec) * 1000);
        rec.steps.push(s);
        if (s.spawn_error || s.timed_out || s.exit_code !== 0) break;
      }

      // 6. junit / TAP（逐用例展示与情形对应，gix#10002）与跑完后的改动
      if (spec.junit) {
        const jp = path.join(wt, spec.junit);
        try {
          const st2 = statSync(jp);
          const buf = readFileSync(jp);
          rec.junit = { path: spec.junit, xml: buf.subarray(0, JUNIT_MAX).toString("utf8"), truncated: st2.size > JUNIT_MAX };
        } catch {
          rec.junit = { path: spec.junit, xml: null, truncated: false };
        }
      }
      if (spec.tap) {
        const tp = path.join(wt, spec.tap);
        try {
          const st4 = statSync(tp);
          const buf = readFileSync(tp);
          rec.tap = { path: spec.tap, content: buf.subarray(0, JUNIT_MAX).toString("utf8"), truncated: st4.size > JUNIT_MAX };
        } catch {
          rec.tap = { path: spec.tap, content: null, truncated: false };
        }
      }
      if (spec.sketch_check) {
        const sp = path.join(wt, spec.sketch_check);
        try {
          const st5 = statSync(sp);
          const buf = readFileSync(sp);
          rec.sketch_check = { path: spec.sketch_check, content: buf.subarray(0, JUNIT_MAX).toString("utf8"), truncated: st5.size > JUNIT_MAX };
        } catch {
          rec.sketch_check = { path: spec.sketch_check, content: null, truncated: false };
        }
      }
      const st3 = await git(["-C", wt, "status", "--porcelain", "--untracked-files=no"]);
      rec.worktree.dirty_after = st3.ok ? st3.stdout.split("\n").map((l) => l.slice(3).trim()).filter(Boolean) : [];
      return done();
    } finally {
      if (sketchFile)
        try {
          rmSync(sketchFile, { force: true });
        } catch {
          /* 临时文件，删不掉不要紧 */
        }
      const rm = await withRepoLock(repo, () => git(["-C", repo, "worktree", "remove", "--force", wt], WORKTREE_TIMEOUT));
      if (!rm.ok) {
        try {
          rmSync(wt, { recursive: true, force: true });
        } catch {
          /* 留给下次 prune */
        }
        await withRepoLock(repo, () => git(["-C", repo, "worktree", "prune"]));
      }
      rec.worktree.removed = !existsSync(wt);
      rec.finished_at = new Date().toISOString();
    }
  }
}
