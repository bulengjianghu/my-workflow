import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REVIEW_EFFORTS, type ReviewerOptions, type ReviewerPort, type ReviewerRecord, type ReviewerRequest } from "@gix3/core";
import { ACTOR_HEADER } from "../auth.ts";
import { withRepoLock } from "./repo-lock.ts";

/**
 * 交叉审核拉起真实现（gix#10006 / L-25）：
 * 1. `git worktree add --detach <数据目录>/review/<runId> <提交>`：审核者只在这个临时副本里看代码，开发者的工作目录不动；
 * 2. 无界面拉起审核者，只读：
 *    - codex：`codex exec -s read-only --json -o <文件>`，用 `-c` 把 gix3 MCP 指到本服务（不读、不改 ~/.codex 里的 gix3 配置）；
 *    - claude / glm：`claude -p --strict-mcp-config --mcp-config <0600 临时文件>`，只放行只读工具与 task_get / review_finding_add / review_done；
 *    服务端另有统一的边界（core tools/invoke.ts → review/session.ts）：会话号属于某次 review_run 的调用方只能调只读工具与 REVIEW_WRITE_TOOLS，
 *    codex 的 `-s read-only` 管不到 MCP，靠的就是这一层；
 *      glm 改 ANTHROPIC_BASE_URL 指到智谱的 Anthropic 兼容地址，密钥从配置的密钥文件读；
 *    令牌用服务令牌（GIX3_TOKEN / MCP 配置里的 Bearer；精简改造 B2 起不再发审核专用令牌，意见按提示词里的审核会话号 sessionId 归到这次审核）；
 *    MCP 连接另带 `x-gix3-actor: agent:<审核会话号>`（codex 用 -c mcp_servers.gix3.http_headers，claude / glm 写进 mcp 配置的 headers），
 *    审核者漏传或乱传 sessionId 时服务端仍按审核身份限制（审核第 2 轮 F5）；环境带 NO_PROXY=127.0.0.1,localhost；独立进程组，超时先 TERM 再 KILL 整组；
 * 3. 读最后的完整回复（codex 的 -o 文件 / claude 输出里的 result）；
 * 4. 无论成败删临时副本和 MCP 配置文件。只记录，不判定。
 */

const OUT_MAX = 8 * 1024 * 1024;
const GIT_TIMEOUT = 60_000;
const KILL_GRACE = 5_000;

/** 审核者要写的 gix3 工具：记意见、交完成回执（gix#10009：漏了 review_done，审完交不了回执、不算审完）；与 core review/session.ts 的 REVIEWER_WRITE_TOOLS 同一份（测试校验） */
export const REVIEW_WRITE_TOOLS = ["review_finding_add", "review_done"] as const;

/** claude 审核者只放行的工具：读代码 + 只读 git + 记意见 / 交回执 / 看任务 */
export const CLAUDE_REVIEW_TOOLS = [
  "Read",
  "Grep",
  "Glob",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git show:*)",
  "Bash(git status:*)",
  ...REVIEW_WRITE_TOOLS.map((t) => `mcp__gix3__${t}`),
  "mcp__gix3__task_get",
];
/** 审核进程连 gix3 MCP 时带的身份头值（x-gix3-actor）：服务端据此认出审核者，不靠它自己记得带 sessionId */
export const reviewActor = (sessionId: string) => `agent:${sessionId}`;

export const CLAUDE_DENY_TOOLS = ["Edit", "Write", "NotebookEdit"];

export interface LocalReviewerOptions {
  /** 本服务的 MCP 地址，如 http://127.0.0.1:7331/mcp */
  mcpUrl: string;
  /** 连本服务 MCP 的令牌（服务令牌） */
  token: string;
  timeoutSec?: number;
  codexBin?: string;
  claudeBin?: string;
  codexModel?: string | null;
  /** Codex 执行→Opus 审 */
  claudeModel?: string;
  glm?: { baseUrl: string; apiKeyFile: string | null; model: string | null };
  /** gix#10016：开始门「怎么审」里各审核者可选的模型 */
  models?: { codex?: string[]; claude?: string[]; glm?: string[] };
}

function git(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) =>
    execFile("git", args, { timeout: GIT_TIMEOUT, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) }),
    ),
  );
}

const noProxy = (v: string | undefined) => ["127.0.0.1", "localhost", ...(v ? [v] : [])].join(",");

export class LocalReviewer implements ReviewerPort {
  private readonly o: Required<Omit<LocalReviewerOptions, "glm" | "codexModel" | "models">> & Pick<LocalReviewerOptions, "glm" | "codexModel" | "models">;
  constructor(o: LocalReviewerOptions) {
    this.o = { timeoutSec: 1200, codexBin: "codex", claudeBin: "claude", claudeModel: "opus", ...o };
  }

  /**
   * gix#10016：本机可选的审核者、模型、推理强度。codex（-c model_reasoning_effort）和 claude（--effort）都认 low / medium / high / xhigh / max
   * （11-20 按本机 codex 0.169、claude 2.1.316 核实）；glm 走 Claude Code 改地址，智谱后端认不认 --effort 没核实，不给设强度；没配密钥文件就不列 glm。
   */
  options(): ReviewerOptions {
    const m = this.o.models ?? {};
    const uniq = (xs: Array<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))];
    const out: ReviewerOptions = {
      codex: { models: uniq([this.o.codexModel, ...(m.codex ?? [])]), efforts: [...REVIEW_EFFORTS], default_model: this.o.codexModel ?? null },
      claude: { models: uniq([this.o.claudeModel, ...(m.claude ?? ["opus", "sonnet"])]), efforts: [...REVIEW_EFFORTS], default_model: this.o.claudeModel },
    };
    if (this.o.glm?.apiKeyFile) out.glm = { models: uniq([this.o.glm.model, ...(m.glm ?? [])]), efforts: [], default_model: this.o.glm.model ?? null };
    return out;
  }

  async review(req: ReviewerRequest): Promise<ReviewerRecord> {
    const wt = path.join(req.workRoot, req.runId);
    const outFile = `${wt}.out.md`;
    const mcpFile = `${wt}.mcp.json`;
    const rec: ReviewerRecord = {
      started_at: new Date().toISOString(),
      finished_at: "",
      command: [],
      exit_code: null,
      timed_out: false,
      output: "",
      stdout: "",
      stderr: "",
      worktree: { path: wt, created: false, removed: false },
      env_error: null,
    };
    const done = (envError?: string) => {
      if (envError && !rec.env_error) rec.env_error = envError;
      rec.finished_at = new Date().toISOString();
      return rec;
    };
    const repo = req.repoPath;
    if (!existsSync(path.join(repo, ".git"))) return done(`本机仓库不存在或不是 git 仓库：${repo}`);
    if (!(await git(["-C", repo, "cat-file", "-e", `${req.commit}^{commit}`])).ok) return done(`本机仓库没有提交 ${req.commit.slice(0, 8)}`);

    mkdirSync(req.workRoot, { recursive: true });
    if (existsSync(wt)) rmSync(wt, { recursive: true, force: true });
    const add = await withRepoLock(repo, () => git(["-C", repo, "worktree", "add", "--detach", wt, req.commit]));
    if (!add.ok) return done(`建临时副本失败：${add.stderr.trim().split("\n").pop()}`);
    rec.worktree.created = true;
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, GIX3_TOKEN: this.o.token, NO_PROXY: noProxy(process.env.NO_PROXY), no_proxy: noProxy(process.env.no_proxy) };
      let bin: string;
      let args: string[];
      if (req.reviewer === "codex") {
        bin = this.o.codexBin;
        args = [
          "exec", "-s", "read-only", "--json", "--skip-git-repo-check", "-C", wt, "-o", outFile,
          "-c", `mcp_servers.gix3.url=${JSON.stringify(this.o.mcpUrl)}`,
          "-c", `mcp_servers.gix3.bearer_token_env_var="GIX3_TOKEN"`,
          // 审核第 2 轮 F5：连接上绑定审核身份，漏传 / 乱传 sessionId 也按审核者判（codex 0.169 的 RawMcpServerConfig.http_headers）
          "-c", `mcp_servers.gix3.http_headers={${JSON.stringify(ACTOR_HEADER)}=${JSON.stringify(reviewActor(req.sessionId))}}`,
          ...REVIEW_WRITE_TOOLS.flatMap((t) => ["-c", `mcp_servers.gix3.tools.${t}.approval_mode="approve"`]),
          // gix#10016：开工约定里这一轮配的模型 / 推理强度（没配用服务配置的默认、命令行自己的默认强度）
          ...((req.model ?? this.o.codexModel) ? ["-m", (req.model ?? this.o.codexModel)!] : []),
          ...(req.effort ? ["-c", `model_reasoning_effort=${JSON.stringify(req.effort)}`] : []),
          req.prompt,
        ];
      } else {
        bin = this.o.claudeBin;
        writeFileSync(mcpFile, JSON.stringify({ mcpServers: { gix3: { type: "http", url: this.o.mcpUrl, headers: { Authorization: `Bearer ${this.o.token}`, [ACTOR_HEADER]: reviewActor(req.sessionId) } } } }), { mode: 0o600 });
        let model = req.model ?? this.o.claudeModel;
        // 服务环境里的 ANTHROPIC_BASE_URL 若指向智谱，「claude」审核者实际会是 GLM：去掉，免得审核者和执行者其实同一种
        if (req.reviewer === "claude" && /bigmodel|zhipu/i.test(env.ANTHROPIC_BASE_URL ?? "")) {
          delete env.ANTHROPIC_BASE_URL;
          delete env.ANTHROPIC_AUTH_TOKEN;
        }
        if (req.reviewer === "glm") {
          const g = this.o.glm;
          const key = g?.apiKeyFile && existsSync(g.apiKeyFile) ? readFileSync(g.apiKeyFile, "utf8").trim() : "";
          if (!g || !key) return done(`GLM 审核要配密钥文件（config.yaml review.glm.apiKeyFile），现在${g?.apiKeyFile ? `读不到 ${g.apiKeyFile}` : "没配"}`);
          env.ANTHROPIC_BASE_URL = g.baseUrl;
          env.ANTHROPIC_AUTH_TOKEN = key;
          delete env.ANTHROPIC_API_KEY;
          model = req.model ?? g.model ?? model;
        }
        args = [
          "-p", req.prompt, "--output-format", "json", "--strict-mcp-config", "--mcp-config", mcpFile,
          "--allowedTools", CLAUDE_REVIEW_TOOLS.join(","), "--disallowedTools", CLAUDE_DENY_TOOLS.join(","),
          ...(model ? ["--model", model] : []),
          // glm 不给设强度（开始门上就不让配）；claude 按这一轮配的
          ...(req.effort && req.reviewer === "claude" ? ["--effort", req.effort] : []),
        ];
      }
      // 记下的命令不含提示词全文（单独存）和令牌
      rec.command = [bin, ...args.map((a) => (a === req.prompt ? "<提示词>" : a))];
      const r = await this.spawn(bin, args, wt, env, this.o.timeoutSec * 1000);
      Object.assign(rec, r);
      if (r.spawn_error) return done(/ENOENT/.test(r.spawn_error) ? `找不到命令 ${bin}（服务的 PATH 里没有）` : `拉起 ${bin} 失败：${r.spawn_error}`);
      if (req.reviewer === "codex") rec.output = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
      else {
        try {
          const j = JSON.parse(rec.stdout) as { result?: unknown; is_error?: boolean };
          rec.output = typeof j.result === "string" ? j.result : rec.stdout;
          if (j.is_error && rec.exit_code === 0) rec.exit_code = 1;
        } catch {
          rec.output = rec.stdout;
        }
      }
      return done();
    } finally {
      rmSync(mcpFile, { force: true });
      rmSync(outFile, { force: true });
      const rm = await withRepoLock(repo, () => git(["-C", repo, "worktree", "remove", "--force", wt]));
      if (!rm.ok) {
        rmSync(wt, { recursive: true, force: true });
        await withRepoLock(repo, () => git(["-C", repo, "worktree", "prune"]));
      }
      rec.worktree.removed = !existsSync(wt);
    }
  }

  private spawn(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) {
    return new Promise<{ exit_code: number | null; timed_out: boolean; stdout: string; stderr: string; spawn_error: string | null }>((resolve) => {
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let n = 0;
      let timedOut = false;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (code: number | null, spawnError: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exit_code: code, timed_out: timedOut, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), spawn_error: spawnError });
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(bin, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        return finish(null, (e as Error).message);
      }
      const kill = (sig: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, sig);
        } catch {
          /* 已退出 */
        }
      };
      timer = setTimeout(() => {
        timedOut = true;
        kill("SIGTERM");
        setTimeout(() => {
          kill("SIGKILL");
          setTimeout(() => finish(null, null), KILL_GRACE);
        }, KILL_GRACE);
      }, timeoutMs);
      const cap = (arr: Buffer[]) => (b: Buffer) => {
        if (n < OUT_MAX) arr.push(b.subarray(0, OUT_MAX - n));
        n += b.length;
      };
      child.stdout!.on("data", cap(out));
      child.stderr!.on("data", cap(err));
      child.on("error", (e) => finish(null, e.message));
      child.on("close", (code) => finish(code, null));
    });
  }
}
