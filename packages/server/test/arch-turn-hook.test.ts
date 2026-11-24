import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOKEN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * 融合 W3 T3.2 回合结束钩子（deploy/hooks/arch-turn.mjs）：
 * Stop → 问 GIX（/api/arch-turn）会话在做的任务、架构台项目 ID、约定草图 → 跑 `arch turn-check --project <id> [--sketch <文件>] --text`
 * → 存待回灌、给人一条 systemMessage；UserPromptSubmit → additionalContext 交给智能体（只交一次）。任何情况都不拦（不出 decision、退出码 0）。
 * 架构台用假的 npm 代替（记下参数、环境和草图内容），不依赖架构台真跑。
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const HOOK = path.join(ROOT, "deploy/hooks/arch-turn.mjs");
const GL = "web/h5player";
const SKETCH = "sketch:\n  id: task-h5player-71\n  mount: core\n";

let t: W3App;
let scratch: string;
let fakeBin: string;
let archDesk: string;
let repo: string;
const callsLog = () => path.join(scratch, "npm-calls.jsonl");
const calls = () => (existsSync(callsLog()) ? readFileSync(callsLog(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; root: string; sketch: string | null }) : []);

beforeAll(async () => {
  t = await startW3("arch_turn_hook", { gitlabPath: GL });
  t.env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
  scratch = mkdtempSync(path.join(tmpdir(), "gix3-arch-turn-"));
  // 假架构台：有 package.json 就算「装了」
  archDesk = path.join(scratch, "arch-desk");
  mkdirSync(archDesk);
  writeFileSync(path.join(archDesk, "package.json"), "{}");
  // 假 npm：记下参数、源码根、草图内容；FAKE_EXIT 控制退出码
  fakeBin = path.join(scratch, "bin");
  mkdirSync(fakeBin);
  const npm = path.join(fakeBin, "npm");
  writeFileSync(
    npm,
    `#!/usr/bin/env node
const fs = require("fs");
const a = process.argv.slice(2);
const k = a.indexOf("--sketch");
const sketch = k >= 0 ? fs.readFileSync(a[k + 1], "utf8") : null;
fs.appendFileSync(${JSON.stringify(path.join(scratch, "npm-calls.jsonl"))}, JSON.stringify({ args: a, root: process.env.ARCH_SOURCE_ROOT_H5P || null, sketch }) + "\\n");
const code = Number(process.env.FAKE_EXIT || 0);
if (code === 2) { process.stderr.write("arch: 不认识的子命令 turn-check\\n"); process.exit(2); }
process.stdout.write("新增了约定外的连线：门的判定 → 页面（只提示）\\n新增违规 0 处\\n");
process.exit(code);
`,
  );
  chmodSync(npm, 0o755);
  // 被描述项目的工作树
  repo = path.join(scratch, "repo");
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");

  t.env.deps.ports.gitlab.seedIssue(GL, { iid: 71, title: "门查缓存" });
  await t.ok("task_claim", { task: "h5player#71", sessionId: "cc-71" }, "agent:cc-71");
  await t.ok("plan_submit", {
    task: "h5player#71", sessionId: "cc-71", phase: "start",
    intent: { statements: [{ part: "goal", text: "门先查缓存", source: { kind: "issue", ref: "#71" } }], readiness: "ready", reason: "清楚", structure: { sketch: SKETCH } },
  }, "agent:cc-71");
  t.env.deps.ports.gitlab.seedIssue(GL, { iid: 72, title: "没草图的任务" });
  await t.ok("task_claim", { task: "h5player#72", sessionId: "cc-72" }, "agent:cc-72");
});
afterAll(async () => t.close());

const homeWithToken = () => {
  const home = mkdtempSync(path.join(scratch, "home-"));
  writeFileSync(path.join(home, "token"), `${TOKEN}\n`);
  return home;
};

function runHook(env: Record<string, string>, input: Record<string, unknown>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], { env: { PATH: `${fakeBin}:${process.env.PATH ?? ""}`, HOME: scratch, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const kill = setTimeout(() => p.kill("SIGKILL"), 20000);
    p.on("close", (code) => {
      clearTimeout(kill);
      resolve({ code, stdout, stderr });
    });
    p.stdin.end(JSON.stringify(input));
  });
}

describe("回合结束钩子：架构台 turn-check 的结论回灌给智能体，不拦", () => {
  it("/api/arch-turn：按会话给任务、架构台项目 ID、约定草图；没领任务的会话 mapped=false", async () => {
    const r = await t.ok("arch_turn_context", { session_id: "cc-71" }, "agent:cc-71");
    expect(r.data).toMatchObject({ mapped: true, task: "h5player#71", arch_project: "h5p", sketch: SKETCH });
    expect((await t.ok("arch_turn_context", { session_id: "cc-72" }, "agent:cc-72")).data).toMatchObject({ mapped: true, arch_project: "h5p", sketch: null });
    expect((await t.ok("arch_turn_context", { session_id: "nobody" }, "agent:nobody")).data).toMatchObject({ mapped: false });
  });

  it("Stop：带草图跑 turn-check（--project 用架构台项目 ID、源码根 = cwd、草图写临时文件后删掉）→ systemMessage；UserPromptSubmit 交一次 additionalContext", async () => {
    const home = homeWithToken();
    const env = { GIX3_HOME: home, GIX3_URL: t.base, ARCH_DESK: archDesk };
    const r = await runHook(env, { session_id: "cc-71", cwd: repo, hook_event_name: "Stop" });
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out).toEqual({ systemMessage: expect.stringContaining("新增了约定外的连线") });
    expect(out.decision).toBeUndefined();
    const c = calls().at(-1)!;
    expect(c.args.slice(0, 7)).toEqual(["--prefix", archDesk, "run", "-s", "arch", "--", "turn-check"]);
    expect(c.args).toEqual(expect.arrayContaining(["--project", "h5p", "--text"]));
    expect(c.args[c.args.indexOf("--sketch") + 1]).toMatch(/gix3-arch-turn/);
    expect(existsSync(c.args[c.args.indexOf("--sketch") + 1]!)).toBe(false);
    expect(c.root).toBe(repo);
    expect(c.sketch).toBe(SKETCH);

    // 工作树没变：不再跑
    const n = calls().length;
    expect((await runHook(env, { session_id: "cc-71", cwd: repo, hook_event_name: "Stop" })).stdout).toBe("");
    expect(calls().length).toBe(n);

    const p1 = await runHook(env, { session_id: "cc-71", cwd: repo, hook_event_name: "UserPromptSubmit", prompt: "继续" });
    const ctx = JSON.parse(p1.stdout).hookSpecificOutput;
    expect(ctx).toMatchObject({ hookEventName: "UserPromptSubmit" });
    expect(ctx.additionalContext).toMatch(/^【架构台 · 上一回合结束时的结构判定】h5player#71（架构台项目 h5p），只读、只提示，不拦/);
    expect(ctx.additionalContext).toContain("新增了约定外的连线：门的判定 → 页面");
    expect((await runHook(env, { session_id: "cc-71", cwd: repo, hook_event_name: "UserPromptSubmit", prompt: "再继续" })).stdout).toBe("");

    // 工作树变了：再判一次；退出码 1 也只是回灌
    writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
    const r2 = await runHook({ ...env, FAKE_EXIT: "1" }, { session_id: "cc-71", cwd: repo, hook_event_name: "Stop" });
    expect(r2.code).toBe(0);
    expect(JSON.parse(r2.stdout).systemMessage).toBeTruthy();
  });

  it("约定里没有草图：不传 --sketch", async () => {
    const home = homeWithToken();
    await runHook({ GIX3_HOME: home, GIX3_URL: t.base, ARCH_DESK: archDesk }, { session_id: "cc-72", cwd: repo, hook_event_name: "Stop" });
    const c = calls().at(-1)!;
    expect(c.args).not.toContain("--sketch");
    expect(c.sketch).toBeNull();
  });

  it("一律静默跳过：ARCH_DESK 没设、$ARCH_DESK 下没有架构台、退出码 2、会话没领任务、项目没对应、cwd 不是 git 工作树、GIX 不通", async () => {
    const base = { GIX3_HOME: homeWithToken(), GIX3_URL: t.base };
    const quiet = async (env: Record<string, string>, input: Record<string, unknown>) => {
      const n = calls().length;
      const r = await runHook({ ...base, ...env }, { hook_event_name: "Stop", cwd: repo, ...input });
      expect(r).toMatchObject({ code: 0, stdout: "" });
      return calls().length - n;
    };
    writeFileSync(path.join(repo, "b.ts"), "x\n"); // 工作树变了，免得被「和上次一样」挡掉
    expect(await quiet({}, { session_id: "cc-71" })).toBe(0);
    expect(await quiet({ ARCH_DESK: path.join(scratch, "nope") }, { session_id: "cc-71" })).toBe(0);
    expect(await quiet({ ARCH_DESK: archDesk, FAKE_EXIT: "2" }, { session_id: "cc-71" })).toBe(1);
    expect(existsSync(path.join(base.GIX3_HOME, "arch-turn", "cc-71.txt"))).toBe(false);
    expect(await quiet({ ARCH_DESK: archDesk }, { session_id: "nobody" })).toBe(0);
    expect(await quiet({ ARCH_DESK: archDesk }, { session_id: "cc-71", cwd: scratch })).toBe(0);
    expect(await quiet({ ARCH_DESK: archDesk, GIX3_URL: "http://127.0.0.1:9" }, { session_id: "cc-72" })).toBe(0);
    t.env.deps.config.archDesk = { url: "http://localhost:5720", projects: {} };
    try {
      writeFileSync(path.join(repo, "c.ts"), "y\n");
      expect(await quiet({ ARCH_DESK: archDesk, GIX3_HOME: homeWithToken() }, { session_id: "cc-71" })).toBe(0);
    } finally {
      t.env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
    }
    // 坏输入也不挡
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env.PATH ?? "" } });
    p.stdin.end("not json");
    expect(await new Promise((r) => p.on("close", r))).toBe(0);
  });
});
