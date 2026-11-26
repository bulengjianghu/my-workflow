import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { GitLocalCli } from "../src/adapters/git-local-cli.ts";
import { startReconcileJob } from "../src/jobs/reconcile.ts";
import { HUMAN, startW3, TOKEN, type W3App } from "./w3-helpers.ts";

/** W3 运维面：在途对账定时任务、HTTP 手动触发、gix3 project 命令、本机仓库适配器（真 git）。 */

describe("在途对账定时任务", () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv("w3_job");
    await env.db.query("insert into project(key, name, gitlab_path) values ('h5player','h5player','web/h5player')");
  });
  afterAll(() => env.cleanup());

  it("按间隔跑 reconcileAll；空跑不记 reconcile.run 事件（gix#10028）；stop 后不再跑", async () => {
    // 空跑不再留事件，用 deps.now() 的调用次数当「跑过」的信号（每次对账都会取当前时间）
    let ticks = 0;
    const deps = { ...env.deps, now: () => (ticks++, env.deps.now()) };
    const job = startReconcileJob(deps, { intervalMinutes: 30, intervalMs: 40 });
    const until = Date.now() + 3000;
    let runs = 0;
    while (Date.now() < until) {
      runs = ticks;
      if (runs >= 2) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    job.stop();
    expect(runs).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 120));
    const after = ticks;
    await new Promise((r) => setTimeout(r, 120));
    expect(ticks).toBe(after);
    expect((await env.db.query("select count(*)::int as n from event where action = 'reconcile.run'")).rows[0].n).toBe(0);
  });
});

describe("HTTP 手动触发与 gix3 project", () => {
  let t: W3App;
  beforeAll(async () => {
    t = await startW3("w3_ops", { gitlabPath: "web/h5player" });
  });
  afterAll(async () => t.close());

  it("POST /api/reconcile/run（人）；智能体不行", async () => {
    const r = await fetch(`${t.base}/api/reconcile/run`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": HUMAN }, body: "{}" }).then((x) => x.json());
    expect(r).toMatchObject({ ok: true, data: { projects: [expect.objectContaining({ project: "h5player", kinds: ["stuck", "unpushed", "maybe_stale", "gate_bypass"] })] } });
    expect(await t.api("reconcile_run", {})).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("gix3 project add / list", async () => {
    const a = await t.gix3("project", "add", "demo", "web/demo", "--repo", "/repo/demo", "--branch", "master");
    expect(a).toEqual({ code: 0, out: "已登记 demo → web/demo（默认分支 master，本机仓库 /repo/demo）" });
    const l = await t.gix3("project", "list");
    expect(l.out.split("\n")).toEqual(["h5player\tweb/h5player\tmain\t-", "demo\tweb/demo\tmaster\t/repo/demo"]);
    expect((await t.gix3("project", "add", "x")).code).toBe(1);
  });
});

describe("本机仓库适配器（真 git，带超时）", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gix3-git-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { timeout: 10000, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim();
  beforeAll(() => {
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(path.join(dir, "src/a.ts"), "line1\nline2\nline3\n");
    git("add", ".");
    git("commit", "-q", "-m", "初始");
    git("checkout", "-q", "-b", "feat/R-7-x");
    writeFileSync(path.join(dir, "src/b.ts"), "b\n");
    git("add", ".");
    git("commit", "-q", "-m", "加 b");
    git("checkout", "-q", "main");
  });

  it("分支、领先数、提交列表、改动文件、blame、logSince", async () => {
    const g = new GitLocalCli({ timeoutMs: 10000 });
    const br = await g.listBranches(dir);
    expect(br.find((b) => b.name === "feat/R-7-x")).toMatchObject({ upstream: null, ahead: 1 });
    expect(await g.revParse(dir, "main")).toMatch(/^[0-9a-f]{40}$/);
    expect(await g.revParse(dir, "origin/main")).toBeNull();
    expect((await g.commitsBetween(dir, "main", "feat/R-7-x")).map((c) => c.title)).toEqual(["加 b"]);
    expect(await g.changedFiles(dir, "main", "feat/R-7-x")).toEqual(["src/b.ts"]);
    expect(await g.blameLine(dir, "src/a.ts", 2, "main")).toMatchObject({ title: "初始", sha: expect.stringMatching(/^[0-9a-f]{40}$/) });
    const log = await g.logSince(dir, "feat/R-7-x", "2000-01-01T00:00:00Z");
    expect(log.map((c) => [c.title, c.files])).toEqual([["加 b", ["src/b.ts"]], ["初始", ["src/a.ts"]]]);
    await expect(g.listBranches(path.join(dir, "nope"))).rejects.toThrow(/gitLocal|git/);
  });

  it("改动文件里的中文路径原样返回（L-24）", async () => {
    git("checkout", "-q", "feat/R-7-x");
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    writeFileSync(path.join(dir, "docs/决策.md"), "决策\n");
    git("add", ".");
    git("commit", "-q", "-m", "加 docs/决策.md");
    git("checkout", "-q", "main");
    const g = new GitLocalCli({ timeoutMs: 10000 });
    const files = await g.changedFiles(dir, "main", "feat/R-7-x");
    expect(files).toContain("docs/决策.md");
    // 没有八进制转义（core.quotepath 的 "docs/\345\206\263\347\255\226.md" 形态）
    expect(files.some((f) => /\\[0-7]{3}/.test(f))).toBe(false);
  });
});
