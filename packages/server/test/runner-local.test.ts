import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { entities } from "@gix3/core";
type RunSpec = entities.RunSpec;
import { LocalRunner, schedClass } from "../src/adapters/local-runner.ts";
import { HUMAN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * 本机 runner 真实现（决策 R-D2 / R-D5 / R-D8）：在临时 git 仓库上真跑 git worktree + bash（不连 GitLab，MR 用假 GitLab）。
 * 覆盖：通过 / 失败 / 超时 / 环境异常、干净 worktree 不动开发者工作目录、软链只许被忽略的路径、本机缺提交时从 origin 取、
 * 端到端 check_run（HTTP 智能体）与 gix3 run（人）。
 */

const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();

let root: string;
let origin: string;
let dev: string;
let head: string;
let behind: string;
const runner = new LocalRunner({ defaultTimeoutSec: 30 });

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "gix3-runner-"));
  origin = path.join(root, "origin.git");
  dev = path.join(root, "dev");
  const seed = path.join(root, "seed");
  g(root, "init", "-q", "--bare", "-b", "main", origin);
  g(root, "clone", "-q", origin, seed);
  for (const c of [["config", "user.email", "t@example.com"], ["config", "user.name", "t"]]) g(seed, ...c);
  writeFileSync(path.join(seed, ".gitignore"), "node_modules/\n.build/\nout/\n");
  mkdirSync(path.join(seed, "test"), { recursive: true });
  writeFileSync(path.join(seed, "test/a.test.mjs"), "console.log('ok')\n");
  writeFileSync(path.join(seed, "check.sh"), "#!/bin/bash\nset -e\nnode test/a.test.mjs\ntest -f node_modules/dep/index.js\nmkdir -p out && printf '<testsuites><testsuite name=\"s\"><testcase classname=\"test/a.test.mjs\" name=\"ok\"/></testsuite></testsuites>' > out/junit.xml\n");
  g(seed, "add", ".");
  g(seed, "commit", "-qm", "init");
  g(seed, "push", "-q", "origin", "main");
  g(root, "clone", "-q", origin, dev);
  head = g(dev, "rev-parse", "HEAD");
  // 开发者工作目录：有没提交的改动和被忽略的缓存
  writeFileSync(path.join(dev, "test/a.test.mjs"), "process.exit(9)\n");
  writeFileSync(path.join(dev, "scratch.txt"), "dev notes\n");
  mkdirSync(path.join(dev, "node_modules/dep"), { recursive: true });
  writeFileSync(path.join(dev, "node_modules/dep/index.js"), "module.exports = 1\n");
  // origin 上又有一个提交，dev 没 fetch
  writeFileSync(path.join(seed, "later.txt"), "later\n");
  g(seed, "add", ".");
  g(seed, "commit", "-qm", "later");
  g(seed, "push", "-q", "origin", "main");
  behind = g(seed, "rev-parse", "HEAD");
});

const req = (spec: RunSpec, o: { commit?: string; testFiles?: string[] } = {}) => ({
  runId: `r${Math.random().toString(16).slice(2, 10)}`,
  repoPath: dev,
  commit: o.commit ?? head,
  mrIid: null,
  spec,
  testFiles: o.testFiles ?? [],
  workRoot: path.join(root, "work"),
});

describe("调度等级（R-D10）", () => {
  it("PRI 归类：≤4 后台、<31 受限、≥31 正常", () => {
    expect([schedClass("4"), schedClass("20"), schedClass("31"), schedClass("46"), schedClass(null)]).toEqual(["background", "throttled", "normal", "normal", null]);
  });
  it("launchd 模板用 Interactive，不再是 Background", () => {
    const t = readFileSync(new URL("../../../deploy/launchd/com.iptco.gix3.server.plist.tmpl", import.meta.url), "utf8");
    expect(t).toMatch(/<key>ProcessType<\/key><string>Interactive<\/string>/);
    expect(t).not.toMatch(/<string>Background<\/string>/);
  });
});

describe("LocalRunner", () => {
  it("通过：在被验提交的干净 worktree 里跑（不受开发者未提交改动影响），软链被忽略的缓存，记版本 / 哈希 / junit，跑完删 worktree", async () => {
    const before = g(dev, "status", "--porcelain");
    const r = await runner.run(req({ commands: ["bash check.sh"], link: ["node_modules"], junit: "out/junit.xml", requires: { bins: ["node"] } }, { testFiles: ["test/a.test.mjs"] }));
    expect(r.env_error).toBeNull();
    expect(r.worktree).toMatchObject({ created: true, head, clean_before: true, removed: true, dirty_after: [] });
    expect(r.steps.filter((s) => s.phase === "run").map((s) => s.exit_code)).toEqual([0]);
    expect(r.steps.find((s) => s.phase === "run")!.stdout).toBe("ok\n");
    expect(r.env.node).toMatch(/^v\d+/);
    expect(r.env.git).toMatch(/git version/);
    // R-D10：记下命令实际拿到的调度等级（测试进程本身是终端等级）
    expect(r.env.sched_pri).toMatch(/^\d+$/);
    expect(r.env.sched_class).toBe(schedClass(r.env.sched_pri));
    expect(r.test_files[0]).toMatchObject({ path: "test/a.test.mjs", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(r.linked).toEqual([{ path: "node_modules", target: expect.stringContaining("node_modules"), mtime: expect.any(String) }]);
    expect(r.junit?.xml).toContain("testcase");
    // 开发者工作目录原样，worktree 已清掉
    expect(g(dev, "status", "--porcelain")).toBe(before);
    expect(readFileSync(path.join(dev, "test/a.test.mjs"), "utf8")).toBe("process.exit(9)\n");
    expect(existsSync(r.worktree.path)).toBe(false);
    expect(g(dev, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("失败：退出码非 0 停在那一条；完整 stderr 留着", async () => {
    const r = await runner.run(req({ commands: ["echo boom >&2; exit 3", "echo never"] }));
    const runs = r.steps.filter((s) => s.phase === "run");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ exit_code: 3, stderr: "boom\n", timed_out: false });
  });

  it("超时：杀掉整个进程组，记 timed_out", async () => {
    const t0 = Date.now();
    const r = await runner.run(req({ commands: ["sleep 30 & sleep 30; wait"], timeout_sec: 1 }));
    const s = r.steps.find((x) => x.phase === "run")!;
    expect(s.timed_out).toBe(true);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it("环境异常：缺命令 / 缺环境变量 / shell_init 失败 / 软链没被忽略的路径 / setup 失败 → 不跑 commands", async () => {
    const a = await runner.run(req({ commands: ["true"], requires: { bins: ["gix3-no-such-bin"] } }));
    expect(a.env_error).toMatch(/缺命令：gix3-no-such-bin/);
    expect(a.steps.some((s) => s.phase === "run")).toBe(false);
    expect(a.worktree.removed).toBe(true);
    const b = await runner.run(req({ commands: ["true"], requires: { env: ["GIX3_NO_SUCH_ENV"] } }));
    expect(b.env_error).toMatch(/GIX3_NO_SUCH_ENV/);
    const c = await runner.run(req({ commands: ["true"], shell_init: "false" }));
    expect(c.env_error).toMatch(/环境不满足/);
    const d = await runner.run(req({ commands: ["true"], link: ["test"] }));
    expect(d.env_error).toMatch(/没被 git 忽略/);
    const e = await runner.run(req({ commands: ["true"], setup: ["exit 4"] }));
    expect(e.env_error).toBeNull();
    expect(e.steps.map((s) => [s.phase, s.exit_code])).toEqual([["probe", 0], ["setup", 4]]);
    const f = await runner.run(req({ commands: ["gix3-no-such-cmd"] }));
    expect(f.steps.find((s) => s.phase === "run")!.exit_code).toBe(127);
    const h = await runner.run(req({ commands: ["true"], requires: { files: [".build/player.wasm"] } }));
    expect(h.env_error).toMatch(/缺前提文件/);
  });

  it("本机没有被验提交 → 从 origin 取；取不到 → 环境异常", async () => {
    expect(() => g(dev, "cat-file", "-e", `${behind}^{commit}`)).toThrow();
    const r = await runner.run(req({ commands: ["test -f later.txt"] }, { commit: behind }));
    expect(r.fetch).toMatchObject({ needed: true, ok: true });
    expect(r.worktree.head).toBe(behind);
    expect(r.steps.find((s) => s.phase === "run")!.exit_code).toBe(0);
    const x = await runner.run(req({ commands: ["true"] }, { commit: "0123456789abcdef0123456789abcdef01234567" }));
    expect(x.env_error).toMatch(/取不到提交/);
  });
});

describe("端到端：check_run（智能体）与 gix3 run（人）", () => {
  let t: W3App;
  let checkId: string;
  beforeAll(async () => {
    t = await startW3("runner_e2e", { gitlabPath: "g/h5player", localRepoPath: dev });
    (t.env.deps.ports as unknown as { runner: LocalRunner }).runner = runner;
    const p = await t.env.db.query(`select id from project where key = 'h5player'`);
    const task = await t.env.db.query(`insert into task(project_id, no, code, kind, title, status, created_by) values ($1, 601, 'B-601', 'defect', 'runner e2e', 'open', 'human:qingkong') returning id`, [p.rows[0].id]);
    const c = await t.env.db.query(
      `insert into "check"(task_id, code, name, category, criteria, required_level, run_when) values ($1, 'C1', '单测', 'unit', $2, 'independent', 'pre_merge') returning id`,
      [task.rows[0].id, JSON.stringify({ text: "单测通过", run: { commands: ["bash check.sh"], link: ["node_modules"], junit: "out/junit.xml" } })],
    );
    checkId = c.rows[0].id;
    await t.env.db.query(`insert into task_mr(project_id, mr_iid, task_id) values ($1, 61, $2)`, [p.rows[0].id, task.rows[0].id]);
    t.env.deps.ports.gitlab.seedMr("g/h5player", { iid: 61, sha: head, source_branch: "fix/601" });
  });
  afterAll(async () => t.close());

  it("智能体经 HTTP 调 check_run：带命令 → bad_input；正常调用真跑，证据绑头提交、级别 runner", async () => {
    const bad = await t.api("check_run", { project: "h5player", task: "B-601", check: "C1", commands: ["echo pwned"] });
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
    const r = await t.ok("check_run", { project: "h5player", task: "B-601", check: "C1", wait_seconds: 60 });
    expect(r.data).toMatchObject({ status: "done", outcome: "pass", commit: head });
    expect(r.data.verdict).toMatchObject({ state: "pass", subject_ref: head });
    const ev = (await t.env.db.query(`select * from evidence where id = $1`, [r.data.evidence_id])).rows[0];
    expect(ev).toMatchObject({ source: "runner", level: "runner", commit_sha: head, check_id: checkId });
    expect(ev.facts.cases).toEqual([{ name: "ok", status: "passed", file: "test/a.test.mjs" }]);
    expect(ev.facts.linked[0].path).toBe("node_modules");
  });

  it("人用 gix3 run 跑、gix3 run status 看", async () => {
    const r = await t.gix3("run", "h5player", "B-601", "C1");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/done：pass/);
    const s = await t.gix3("run", "h5player", "B-601", "status", "C1");
    expect(s.out.split("\n").length).toBeGreaterThanOrEqual(2);
    const rows = (await t.env.db.query(`select requested_by, status, outcome from runner_run where check_id = $1`, [checkId])).rows;
    expect(rows.filter((x) => x.requested_by === HUMAN)).toEqual([{ requested_by: HUMAN, status: "done", outcome: "pass" }]);
  });
});
