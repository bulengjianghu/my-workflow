import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOKEN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * K2 X6 端到端：Claude Code hook 脚本（deploy/hooks/gix3-trail.mjs）汇总假会话 jsonl → POST /api/trail；
 * GIX 不通写本地队列、下次补发；装机脚本把钩子写进 / 撤出 settings.json（只在临时 HOME 里跑）；gix3 capability 命令。
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url)); // gix3/
const HOOK = path.join(ROOT, "deploy/hooks/gix3-trail.mjs");
const TRANSCRIPT = fileURLToPath(new URL("./fixtures/k2/transcript.jsonl", import.meta.url));
const CAP_FIX = path.join(ROOT, "packages/core/test/k2/fixtures/capabilities");

interface HookMod {
  summarizeTranscript(text: string): {
    models: Record<string, { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number }>;
    started_at: string | null;
    ended_at: string | null;
    summary: string | null;
    messages: number;
    turns: number;
    tool_calls: number;
  };
  buildPayload(input: Record<string, unknown>, s: ReturnType<HookMod["summarizeTranscript"]>): Record<string, unknown>;
}

let t: W3App;
let hook: HookMod;
const GL = "web/h5player";
beforeAll(async () => {
  t = await startW3("k2_hook", { gitlabPath: GL });
  hook = (await import(HOOK)) as HookMod;
});
afterAll(async () => t.close());

/** 跑一次 hook 子进程（stdin 喂 hook JSON）；8 秒内必须退出、退出码 0 */
function runHook(env: Record<string, string>, input: Record<string, unknown>): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env.PATH ?? "", HOME: env.HOME ?? tmpdir(), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const kill = setTimeout(() => p.kill("SIGKILL"), 15000);
    p.on("close", (code) => {
      clearTimeout(kill);
      resolve({ code, stdout, stderr, ms: Date.now() - t0 });
    });
    p.stdin.end(JSON.stringify(input));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

const homeWithToken = () => {
  const home = mkdtempSync(path.join(tmpdir(), "gix3-hook-"));
  writeFileSync(path.join(home, "token"), `${TOKEN}\n`);
  return home;
};
const queueOf = (home: string) =>
  existsSync(path.join(home, "trail-queue.jsonl"))
    ? readFileSync(path.join(home, "trail-queue.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { session_id: string })
    : [];

describe("hook 汇总会话 jsonl", () => {
  it("按 message.id 去重、按模型分开、跳过坏行 / <synthetic> / 元消息；首末时间戳与两句摘要", () => {
    const s = hook.summarizeTranscript(readFileSync(TRANSCRIPT, "utf8"));
    expect(s.models).toEqual({
      "claude-opus-5-5": { input_tokens: 150, output_tokens: 4020, cache_read_tokens: 200000, cache_write_tokens: 6000 },
      "claude-haiku-5-5": { input_tokens: 2000, output_tokens: 300, cache_read_tokens: 0, cache_write_tokens: 0 },
    });
    expect(s).toMatchObject({ started_at: "2026-11-16T09:00:00.000Z", ended_at: "2026-11-16T10:40:00.000Z", messages: 3, turns: 1, tool_calls: 1 });
    expect(s.summary).toBe("首条指令：做 media-platform#104；末条回复：方案已上报，MR !307 已建，门变绿。");
    const body = hook.buildPayload({ session_id: "cc-hook-1", transcript_path: TRANSCRIPT, hook_event_name: "Stop" }, s);
    expect(body).toMatchObject({ session_id: "cc-hook-1", executor: "claude_code", source: "hook", transcript_path: TRANSCRIPT, detail: { hook_event: "Stop", turns: 1 } });
    expect(JSON.stringify(body)).not.toContain("先领取任务"); // 不传正文
  });
});

describe("P2 对话里等人：钩子采问答原话、人回答后自动记「已继续」", () => {
  it("Stop：chat_wait(waiting) 之后智能体问人的那段话 → 问题原话；UserPromptSubmit：人的回答 → 已继续 + 回答原话；不报执行记录、不 stdout", async () => {
    t.env.deps.ports.gitlab.seedIssue(GL, { iid: 520, title: "Safari 音量记忆" });
    await t.ok("task_claim", { task: "h5player#520", sessionId: "cc-520" }, "agent:cc-520");
    await t.ok("chat_wait", { session_id: "cc-520", state: "waiting", question: "问存储方式（转述）", where: { who: "dev-a 的 MacBook", session_name: "h5player#520 复现" } }, "agent:cc-520");
    const dir = mkdtempSync(path.join(tmpdir(), "gix3-p2-"));
    const tr = path.join(dir, "t.jsonl");
    const lines = [
      { type: "user", message: { content: "做 h5player#520" }, timestamp: "2026-11-19T10:00:00.000Z" },
      { type: "assistant", message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "tool_use", name: "mcp__gix3__chat_wait", input: { state: "waiting" } }], usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: "2026-11-19T10:01:00.000Z" },
      { type: "assistant", message: { id: "m2", model: "claude-opus-5-5", content: [{ type: "text", text: "Safari 17 下音量存 localStorage 还是 cookie？" }], usage: { input_tokens: 1, output_tokens: 1 } }, timestamp: "2026-11-19T10:01:10.000Z" },
    ];
    writeFileSync(tr, lines.map((x) => JSON.stringify(x)).join("\n"));
    const home = homeWithToken();
    let r = await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-520", transcript_path: tr, hook_event_name: "Stop" });
    expect(r).toMatchObject({ code: 0, stdout: "" });
    let v = (await t.ok("task_get", { task: "h5player#520", detail: "full" }, "human:qingkong")).data as { chat_wait: Record<string, any> };
    expect(v.chat_wait).toMatchObject({ waiting: true, question: { text: "Safari 17 下音量存 localStorage 还是 cookie？", quoted: true } });
    // 再触发一次 Stop 不重复记
    await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-520", transcript_path: tr, hook_event_name: "Stop" });
    expect((await t.env.db.query("select count(*)::int as n from chat_wait where session_id = 'cc-520' and kind = 'question' and quoted")).rows[0].n).toBe(1);
    r = await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-520", transcript_path: tr, hook_event_name: "UserPromptSubmit", prompt: "用 localStorage" });
    expect(r).toMatchObject({ code: 0, stdout: "" });
    v = (await t.ok("task_get", { task: "h5player#520", detail: "full" }, "human:qingkong")).data as { chat_wait: Record<string, any> };
    expect(v.chat_wait).toMatchObject({ waiting: false, state: "resumed" });
    expect(v.chat_wait.history[0]).toMatchObject({ answer: { text: "用 localStorage", quoted: true } });
    // 不在等人时人的消息不传
    await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-other-2", transcript_path: TRANSCRIPT, hook_event_name: "UserPromptSubmit", prompt: "随便说说" });
    expect((await t.env.db.query("select count(*)::int as n from chat_wait where text = '随便说说'")).rows[0].n).toBe(0);
  });
});

describe("hook 上报与本地队列", () => {
  it("子进程跑 hook：GIX 通 → 记到领取时登记的任务；不 stdout、退出码 0", async () => {
    t.env.deps.ports.gitlab.seedIssue(GL, { iid: 104, title: "时移事件对外通知" });
    await t.ok("task_claim", { task: "h5player#104", sessionId: "agent-104", session_id: "cc-hook-1" }, "agent:agent-104");
    const home = homeWithToken();
    const r = await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-hook-1", transcript_path: TRANSCRIPT, hook_event_name: "SessionEnd", cwd: "/repo" });
    expect(r).toMatchObject({ code: 0, stdout: "" });
    const v = await t.ok("task_get", { task: "h5player#104" }, "human:qingkong");
    expect(v.data.process.summary.cost).toMatchObject({ sessions: 1, partial: false, models: ["claude-opus-5-5"], tokens: { output: 4320, cache_read: 200000 } });
    expect(v.data.process.sessions[0]).toMatchObject({ session_id: "cc-hook-1", transcript_path: TRANSCRIPT, source: "hook", duration_ms: 100 * 60000 });
    expect(queueOf(home)).toEqual([]);
    expect(readFileSync(path.join(home, "logs/trail-hook.log"), "utf8")).toContain("delivered=true");
  });

  it("GIX 不通 → 静默入队（同一会话只留最新）；恢复后下一次触发先补发；无关会话送达后丢弃不存", async () => {
    const home = homeWithToken();
    const down = `http://127.0.0.1:${await freePort()}`;
    const ev = { transcript_path: TRANSCRIPT, hook_event_name: "Stop" };
    // 先领 #105，会话 cc-hook-2 映射到它
    t.env.deps.ports.gitlab.seedIssue(GL, { iid: 105, title: "倍速" });
    await t.ok("task_claim", { task: "h5player#105", sessionId: "cc-hook-2" }, "agent:cc-hook-2");

    let r = await runHook({ GIX3_HOME: home, GIX3_URL: down }, { session_id: "cc-hook-2", ...ev });
    expect(r).toMatchObject({ code: 0, stdout: "" });
    expect(r.ms).toBeLessThan(8000);
    r = await runHook({ GIX3_HOME: home, GIX3_URL: down }, { session_id: "cc-other", ...ev });
    r = await runHook({ GIX3_HOME: home, GIX3_URL: down }, { session_id: "cc-hook-2", ...ev, hook_event_name: "SessionEnd" });
    expect(r.code).toBe(0);
    expect(queueOf(home).map((x) => x.session_id).sort()).toEqual(["cc-hook-2", "cc-other"]);

    const before = (await t.env.db.query("select count(*)::int as n from exec_trail")).rows[0].n;
    // 恢复：另一个会话触发 hook（没有会话记录文件）→ 先补发队列
    r = await runHook({ GIX3_HOME: home, GIX3_URL: t.base }, { session_id: "cc-third", hook_event_name: "Stop" });
    expect(r.code).toBe(0);
    expect(queueOf(home)).toEqual([]);
    const rows = await t.env.db.query("select session_id, reports, detail->>'hook_event' as ev from exec_trail order by session_id");
    expect(rows.rows.length).toBe(before + 1);
    expect(rows.rows.find((x) => x.session_id === "cc-hook-2")).toMatchObject({ reports: 1, ev: "SessionEnd" });
    expect(rows.rows.find((x) => x.session_id === "cc-other")).toBeUndefined();
  });

  it("没有令牌 / 输入坏掉 / 会话记录不存在：都不报错、退出码 0", async () => {
    const empty = mkdtempSync(path.join(tmpdir(), "gix3-hook-empty-"));
    expect((await runHook({ GIX3_HOME: empty, GIX3_URL: t.base }, { session_id: "cc-x", transcript_path: TRANSCRIPT })).code).toBe(0);
    expect(queueOf(empty).map((x) => x.session_id)).toEqual(["cc-x"]); // 没令牌：排队等装好
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env.PATH ?? "", GIX3_HOME: empty } });
    const code = await new Promise((r) => {
      p.on("close", r);
      p.stdin.end("not json");
    });
    expect(code).toBe(0);
    expect((await runHook({ GIX3_HOME: empty, GIX3_URL: t.base }, { session_id: "cc-y", transcript_path: "/nope.jsonl" })).code).toBe(0);
  });
});

describe("装机：把钩子写进 / 撤出 ~/.claude/settings.json（临时 HOME）", () => {
  const sh = (home: string, ...args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        "bash",
        [path.join(ROOT, "deploy/gix3.sh"), ...args],
        { timeout: 30000, env: { PATH: process.env.PATH ?? "", HOME: home, GIX3_HOME: path.join(home, ".gix3"), GIX3_NODE: process.execPath } },
        (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
      );
    });

  it("先备份、幂等、保留别的钩子与设置；uninstall 只撤自己的", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "gix3-home-"));
    const file = path.join(home, ".claude/settings.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const orig = { permissions: { allow: ["Bash(ls:*)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "afplay done.aiff" }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard.sh" }] }] } };
    writeFileSync(file, JSON.stringify(orig, null, 2));

    let r = await sh(home, "hooks", "install");
    expect(r.code).toBe(0);
    let s = JSON.parse(readFileSync(file, "utf8"));
    const cmd = `"${process.execPath}" "${path.join(home, ".gix3/app/deploy/hooks/gix3-trail.mjs")}"`;
    expect(s.permissions).toEqual(orig.permissions);
    expect(s.hooks.PreToolUse).toEqual(orig.hooks.PreToolUse);
    expect(s.hooks.Stop).toEqual([...orig.hooks.Stop, { hooks: [{ type: "command", command: cmd, timeout: 10 }] }]);
    expect(s.hooks.SessionEnd).toEqual([{ hooks: [{ type: "command", command: cmd, timeout: 10 }] }]);
    expect(s.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: "command", command: cmd, timeout: 10 }] }]);
    const backups = readdirSync(path.join(home, ".gix3/backup")).filter((f) => f.startsWith("claude-settings-"));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(home, ".gix3/backup", backups[0]!), "utf8"))).toEqual(orig);

    r = await sh(home, "hooks", "install"); // 再装一次：不重复
    expect(r.out).toContain("钩子已在");
    s = JSON.parse(readFileSync(file, "utf8"));
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.SessionEnd).toHaveLength(1);

    r = await sh(home, "hooks", "uninstall");
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(orig);
  });

  it("settings.json 不存在时新建；坏 JSON 不改、不中断", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "gix3-home-"));
    expect((await sh(home, "hooks", "install")).code).toBe(0);
    const file = path.join(home, ".claude/settings.json");
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).hooks)).toEqual(["Stop", "SessionEnd", "UserPromptSubmit"]);
    writeFileSync(file, "{ broken");
    const r = await sh(home, "hooks", "install");
    expect(r.code).toBe(0);
    expect(r.out).toContain("不是合法 JSON");
    expect(readFileSync(file, "utf8")).toBe("{ broken");
  });
});

describe("gix3 capability 命令", () => {
  it("add / list / refresh / remove", async () => {
    let r = await t.gix3("capability", "add", "h5player", "remote", "remote", "--summary", "检查项写明真机时用", "--guide", path.join(CAP_FIX, "remote.md"));
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain("已登记 h5player 能力 remote（Remote 真机）");
    r = await t.gix3("capability", "add", "h5player", "ci", "ci", "--summary", "流水线单测", "--guide", "/nope/ci.md");
    expect(r.out).toContain("指南没读到");
    r = await t.gix3("capability", "list", "h5player");
    expect(r.out.split("\n")).toEqual([expect.stringMatching(/^ci\tCI 自动测试\t流水线单测\t\/nope\/ci.md\t读取失败/), expect.stringMatching(/^remote\tRemote 真机\t检查项写明真机时用\t.*remote\.md\t[0-9a-f]{8} @ /)]);
    r = await t.gix3("capability", "list", "h5player", "--full");
    expect(r.out).toContain("能力：Remote 真机");
    expect((await t.gix3("capability", "refresh", "h5player", "remote")).code).toBe(0);
    expect((await t.gix3("capability", "remove", "h5player", "ci")).out).toContain("已删除");
    expect((await t.gix3("capability", "add", "h5player")).code).toBe(1);
  });
});
