import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { failReasonOf } from "@gix3/core";
import { LocalReviewer } from "../src/adapters/local-reviewer.ts";

/**
 * gix#10006 / L-25：交叉审核拉起的真实现。用假 codex / claude 可执行文件（记下收到的命令行、环境、所在目录），
 * 在临时 git 仓库上跑；不起真模型、不碰 ~/.codex。
 */

let dir: string;
let repo: string;
let commit: string;
const sh = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();

/** 假命令：把 argv / 关键环境 / 所在目录 / HEAD 写进 $FAKE_LOG，再按种类给出回复 */
function fakeBin(name: string, body: string): string {
  const p = path.join(dir, "bin", name);
  writeFileSync(
    p,
    `#!/bin/bash
node -e 'const fs=require("fs");fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({argv:process.argv.slice(1),cwd:process.cwd(),token:process.env.GIX3_TOKEN,no_proxy:process.env.NO_PROXY,base:process.env.ANTHROPIC_BASE_URL||null,auth:process.env.ANTHROPIC_AUTH_TOKEN||null,head:require("child_process").execSync("git rev-parse HEAD").toString().trim()}))' -- "$@"
${body}
`,
  );
  chmodSync(p, 0o755);
  return p;
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "gix3-reviewer-"));
  repo = path.join(dir, "repo");
  execFileSync("mkdir", ["-p", repo, path.join(dir, "bin"), path.join(dir, "work")]);
  sh(repo, "init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a.txt"), "1\n");
  sh(repo, "add", "a.txt");
  sh(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  commit = sh(repo, "rev-parse", "HEAD");
});

const req = (reviewer: "codex" | "claude" | "glm", runId: string) => ({ runId, reviewer, sessionId: `review-${runId}`, repoPath: repo, commit, prompt: "审核提示词", workRoot: path.join(dir, "work") });

describe("交叉审核拉起（本机真实现）", () => {
  it("codex：在提交的临时副本里只读拉起，MCP 指到本服务、带令牌与 NO_PROXY，读 -o 文件；跑完删副本", async () => {
    const log = path.join(dir, "codex.json");
    process.env.FAKE_LOG = log;
    const bin = fakeBin("codex", `out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done; printf '两条阻塞问题' > "$out"`);
    const r = await new LocalReviewer({ mcpUrl: "http://127.0.0.1:7399/mcp", token: "gix3_service-token", codexBin: bin }).review(req("codex", "aaaa1111"));
    expect(r).toMatchObject({ env_error: null, exit_code: 0, timed_out: false, output: "两条阻塞问题", worktree: { created: true, removed: true } });
    const got = JSON.parse(readFileSync(log, "utf8"));
    expect(got.argv.slice(0, 4)).toEqual(["exec", "-s", "read-only", "--json"]);
    expect(got.argv).toContain('mcp_servers.gix3.url="http://127.0.0.1:7399/mcp"');
    expect(got.argv).toContain('mcp_servers.gix3.bearer_token_env_var="GIX3_TOKEN"');
    // 审核第 2 轮 F5：MCP 连接上绑定审核身份
    expect(got.argv).toContain('mcp_servers.gix3.http_headers={"x-gix3-actor"="agent:review-aaaa1111"}');
    // gix#10009：记意见和交完成回执都要预先放行，否则审完交不了回执
    expect(got.argv).toContain('mcp_servers.gix3.tools.review_finding_add.approval_mode="approve"');
    expect(got.argv).toContain('mcp_servers.gix3.tools.review_done.approval_mode="approve"');
    expect(got.argv.at(-1)).toBe("审核提示词");
    expect(got).toMatchObject({ token: "gix3_service-token", head: commit }); // 服务令牌（精简改造 B2 起不再发审核专用令牌）
    expect(got.no_proxy.split(",").slice(0, 2)).toEqual(["127.0.0.1", "localhost"]);
    expect(path.basename(got.cwd)).toBe("aaaa1111");
    expect(r.command.join(" ")).not.toContain("gix3_service-token");
    expect(r.command).toContain("<提示词>");
    expect(existsSync(path.join(dir, "work", "aaaa1111"))).toBe(false);
    expect(sh(repo, "worktree", "list")).not.toContain("aaaa1111");
  });

  it("claude：只放行只读工具与记意见，MCP 配置文件跑完即删；glm 改地址和密钥；没配密钥 → 环境异常", async () => {
    const log = path.join(dir, "claude.json");
    process.env.FAKE_LOG = log;
    const bin = fakeBin("claude", `cfg=""; while [ $# -gt 0 ]; do [ "$1" = "--mcp-config" ] && cfg="$2"; shift; done; cp "$cfg" "$FAKE_LOG.mcp"; echo '{"type":"result","result":"没有阻塞问题","is_error":false}'`);
    const inherited = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = "https://open.bigmodel.cn/api/anthropic"; // 服务环境里留着智谱地址
    const rv = new LocalReviewer({ mcpUrl: "http://127.0.0.1:7399/mcp", token: "gix3_service-token", claudeBin: bin, glm: { baseUrl: "https://glm.example/api/anthropic", apiKeyFile: null, model: "glm-x" } });
    const r = await rv.review(req("claude", "bbbb2222"));
    if (inherited === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = inherited;
    expect(r).toMatchObject({ env_error: null, exit_code: 0, output: "没有阻塞问题", worktree: { removed: true } });
    const got = JSON.parse(readFileSync(log, "utf8"));
    const at = (k: string) => got.argv[got.argv.indexOf(k) + 1];
    expect(at("--allowedTools").split(",")).toEqual(expect.arrayContaining(["Read", "mcp__gix3__review_finding_add", "mcp__gix3__review_done", "mcp__gix3__task_get"]));
    expect(at("--allowedTools")).not.toMatch(/Edit|Write/);
    expect(at("--disallowedTools")).toBe("Edit,Write,NotebookEdit");
    expect(at("--model")).toBe("opus");
    expect(got.argv).toContain("--strict-mcp-config");
    expect(JSON.parse(readFileSync(`${log}.mcp`, "utf8"))).toEqual({ mcpServers: { gix3: { type: "http", url: "http://127.0.0.1:7399/mcp", headers: { Authorization: "Bearer gix3_service-token", "x-gix3-actor": "agent:review-bbbb2222" } } } });
    expect(readdirSync(path.join(dir, "work")).filter((f) => f.startsWith("bbbb2222"))).toEqual([]);
    expect(got.base).toBe(null); // claude 审核者不会被带去智谱

    const noKey = await rv.review(req("glm", "cccc3333"));
    expect(noKey.env_error).toContain("密钥");
    expect(noKey.worktree.removed).toBe(true);

    const keyFile = path.join(dir, "glm.key");
    writeFileSync(keyFile, "glm-secret\n");
    const g = await new LocalReviewer({ mcpUrl: "http://127.0.0.1:7399/mcp", token: "gix3_service-token", claudeBin: bin, glm: { baseUrl: "https://glm.example/api/anthropic", apiKeyFile: keyFile, model: "glm-x" } }).review(req("glm", "dddd4444"));
    expect(g.env_error).toBe(null);
    const gg = JSON.parse(readFileSync(log, "utf8"));
    expect(gg).toMatchObject({ base: "https://glm.example/api/anthropic", auth: "glm-secret" });
    expect(gg.argv[gg.argv.indexOf("--model") + 1]).toBe("glm-x");
    expect(JSON.parse(readFileSync(`${log}.mcp`, "utf8")).mcpServers.gix3.headers["x-gix3-actor"]).toBe("agent:review-dddd4444");
  });

  it("gix#10016：开工约定里这一轮配的模型和推理强度带进命令行（codex -m / -c model_reasoning_effort，claude --model / --effort）；没配不带强度；可选项按配置列", async () => {
    const log = path.join(dir, "effort.json");
    process.env.FAKE_LOG = log;
    const cx = fakeBin("codex", `out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done; printf '没有阻塞问题' > "$out"`);
    const rv = new LocalReviewer({ mcpUrl: "http://127.0.0.1:7399/mcp", token: "t", codexBin: cx, models: { codex: ["gpt-6.2-sol"] } });
    await rv.review({ ...req("codex", "eeee0001"), model: "gpt-6.2-sol", effort: "max" });
    let got = JSON.parse(readFileSync(log, "utf8"));
    expect(got.argv[got.argv.indexOf("-m") + 1]).toBe("gpt-6.2-sol");
    expect(got.argv).toContain('model_reasoning_effort="max"');
    await rv.review(req("codex", "eeee0002"));
    got = JSON.parse(readFileSync(log, "utf8"));
    expect(got.argv.some((a: string) => a.startsWith("model_reasoning_effort"))).toBe(false);
    expect(got.argv).not.toContain("-m");
    const cl = fakeBin("claude", `echo '{"type":"result","result":"没有阻塞问题","is_error":false}'`);
    await new LocalReviewer({ mcpUrl: "http://127.0.0.1:7399/mcp", token: "t", claudeBin: cl }).review({ ...req("claude", "eeee0003"), model: "sonnet", effort: "medium" });
    got = JSON.parse(readFileSync(log, "utf8"));
    expect(got.argv[got.argv.indexOf("--model") + 1]).toBe("sonnet");
    expect(got.argv[got.argv.indexOf("--effort") + 1]).toBe("medium");
    expect(rv.options()).toEqual({
      codex: { models: ["gpt-6.2-sol"], efforts: ["low", "medium", "high", "xhigh", "max"], default_model: null },
      claude: { models: ["opus", "sonnet"], efforts: ["low", "medium", "high", "xhigh", "max"], default_model: "opus" },
    });
    expect(new LocalReviewer({ mcpUrl: "x", token: "t", glm: { baseUrl: "https://g", apiKeyFile: "/k", model: "glm-5.3" } }).options().glm).toEqual({ models: ["glm-5.3"], efforts: [], default_model: "glm-5.3" });
  });

  it("超时杀整组、记 timed_out；命令不存在 → 环境异常；提交不在本机 → 环境异常", async () => {
    process.env.FAKE_LOG = path.join(dir, "slow.json");
    const slow = fakeBin("slow", "sleep 30");
    const t0 = Date.now();
    const r = await new LocalReviewer({ mcpUrl: "x", token: "t", codexBin: slow, timeoutSec: 1 }).review(req("codex", "eeee5555"));
    expect(r.timed_out).toBe(true);
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(r.worktree.removed).toBe(true);

    const missing = await new LocalReviewer({ mcpUrl: "x", token: "t", codexBin: path.join(dir, "bin", "nope") }).review(req("codex", "ffff6666"));
    expect(missing.env_error).toContain("找不到命令");
    const noCommit = await new LocalReviewer({ mcpUrl: "x", token: "t" }).review({ ...req("codex", "gggg7777"), commit: "0".repeat(40) });
    expect(noCommit.env_error).toContain("没有提交");
  }, 30000);

  it("gix#10023 C6：codex 额度用完——失败事件在 --json 的标准输出里，原样交回；GIX 从中取出真实原因（不是错误输出的最后几行）", async () => {
    process.env.FAKE_LOG = path.join(dir, "credits.json");
    const ev = JSON.stringify({ type: "turn.failed", error: { message: "Your workspace is out of credits" } });
    const bin = fakeBin("codex-credits", `echo '{"type":"thread.started","thread_id":"t1"}'; echo '${ev}'; echo "Reading prompt from stdin..." >&2; exit 1`);
    const r = await new LocalReviewer({ mcpUrl: "x", token: "t", codexBin: bin }).review(req("codex", "hhhh8888"));
    expect(r).toMatchObject({ exit_code: 1, env_error: null, timed_out: false });
    expect(r.stdout).toContain("turn.failed");
    expect(failReasonOf(r.stdout, r.stderr)).toEqual({ text: "Your workspace is out of credits", env: true });
  }, 30000);
});
