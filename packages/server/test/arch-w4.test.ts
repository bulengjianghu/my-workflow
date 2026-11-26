import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { awaitArchExec, awaitPostMerge, runWrite, upsertProject, type Ports } from "@gix3/core";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { ArchExec, patchOf, sourceRootVar } from "../src/adapters/arch-exec.ts";
import { offlineFlow, startOffline, type OfflineApp } from "./local-forge-flow.ts";
import { postMergeCheck } from "../../core/src/modules/arch/post-merge.ts";

/**
 * 融合 W4（55 号）服务端：
 * - 执行机落盘（ArchExec.apply）：临时 git 仓库当架构台仓库、假 `arch` 命令（npm script），确认改动在工作区 / 打 diff、
 *   卡外有改动不执行、命令失败不提交，成功时提交到描述分支、提交说明带 GIX-Card；
 * - /api/arch/* HTTP 端点：本机免令牌、外机 403、跨站 Origin 403、版本不支持 400、去重、回执格式；
 * - 端到端：架构台发决定请求 → 「等你」说明书组 → 人决定 → 执行机在架构台仓库提交（带卡号）；
 *   本地托管合入 → 执行机跑 arch stale → 自建任务（created_via = post_merge），同一合入只建一次。
 */

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, LC_ALL: "C" } }).trim();
const TOKEN = "gix3_test_token";

/** 假架构台：仓库根 / packages/h5p-arch-desk（ARCH_DESK）/ model/<项目>/…；arch 命令按参数写指纹 / 基线、输出 stale JSON，调用记到 FAKE_ARCH_LOG */
const FAKE_ARCH = `
import fs from "node:fs";
import path from "node:path";
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf("--" + k); return i >= 0 ? rest[i + 1] : undefined; };
const project = opt("project");
if (process.env.FAKE_ARCH_LOG) fs.appendFileSync(process.env.FAKE_ARCH_LOG, JSON.stringify({ cmd, rest, cwd: process.cwd(), init: process.env.INIT_CWD, src: process.env["ARCH_SOURCE_ROOT_" + String(project).toUpperCase().replace(/[^A-Z0-9]/g, "_")] ?? null }) + "\\n");
if (process.env.FAKE_ARCH_FAIL === cmd) { console.error(cmd + " 失败了"); process.exit(1); }
const dir = path.join(process.cwd(), "model", String(project));
if (cmd === "own") { fs.writeFileSync(path.join(dir, "owned.json"), JSON.stringify({ files: (opt("files") ?? "").split(",") }) + "\\n"); console.log("已写入 owned.json"); }
else if (cmd === "review") { fs.writeFileSync(path.join(dir, "reviewed.yaml"), "modules: [" + (opt("modules") ?? "") + "]\\n"); console.log("已写入 reviewed.yaml"); }
else if (cmd === "sketch" && rest[0] === "archive") {
  if (process.env.FAKE_ARCHIVE_FAIL) { console.error("三关没过：还有任务没合入"); process.exit(1); }
  fs.mkdirSync(path.join(dir, "designs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "designs", rest[1] + ".yaml"), "status: implemented\\n"); console.log("已归档");
}
else if (cmd === "baseline") { fs.writeFileSync(path.join(dir, "baseline.json"), JSON.stringify({ violations: 0 }) + "\\n"); console.log("已写入 baseline.json"); }
else if (cmd === "stale") {
  const n = Number(process.env.FAKE_STALE_COUNT ?? "0");
  const modules = n ? [{ id: "core.gate", name: "门的判定", reasons: ["explainer"], explainers: ["model/" + project + "/explainers/gate.html"], paths: ["docs/offline.md"] }] : [];
  console.log(JSON.stringify({ schemaVersion: 1, kind: "arch.stale", project, base: opt("base"), head: opt("head"), count: n, modules }));
} else { console.error("用法"); process.exit(2); }
`;

interface Desk {
  root: string;
  desk: string;
  log: string;
  calls(): Array<{ cmd: string; rest: string[]; cwd: string; src: string | null }>;
}

function makeDesk(project = "gix3"): Desk {
  const root = mkdtempSync(path.join(tmpdir(), "gix3-fake-desk-"));
  const desk = path.join(root, "packages", "h5p-arch-desk");
  mkdirSync(path.join(desk, "model", project, "intent"), { recursive: true });
  writeFileSync(path.join(desk, "package.json"), JSON.stringify({ name: "fake-arch-desk", private: true, scripts: { arch: "node fake-arch.mjs" } }));
  writeFileSync(path.join(desk, "fake-arch.mjs"), FAKE_ARCH);
  writeFileSync(path.join(desk, "model", project, "intent", "strata.yaml"), "core:\n  mayDependOn: [ domain, ports ]\n");
  writeFileSync(path.join(desk, "model", project, "rules.yaml"), "rules: []\n");
  git(root, "init", "-q", "-b", "fusion/main");
  git(root, "config", "user.email", "desk@example.com");
  git(root, "config", "user.name", "desk");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const log = path.join(root, "..", `${path.basename(root)}.log`);
  return {
    root, desk, log,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

const STRATA_DIFF = "@@ -1,2 +1,2 @@\n core:\n-  mayDependOn: [ domain, ports ]\n+  mayDependOn: [ domain, ports, evidence ]\n";
const MSG = "说明书：确认归属 · 测试\n\n正文\n\nGIX-Card: K-7\nGIX-Task: gix3#10031\n";

describe("执行机落盘 ArchExec.apply（假 arch + 临时 git 仓库）", () => {
  let d: Desk;
  let ex: ArchExec;
  beforeAll(() => {
    d = makeDesk();
    ex = new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_LOG: d.log } });
  });
  afterAll(() => rmSync(d.root, { recursive: true, force: true }));

  it("补文件头：只有 @@ 块的 diff 加上 a/ b/ 头；新建 / 删除用 /dev/null；自带头的原样", () => {
    expect(patchOf({ path: "intent/strata.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+b" })).toBe("--- a/intent/strata.yaml\n+++ b/intent/strata.yaml\n@@ -1 +1 @@\n-a\n+b\n");
    expect(patchOf({ path: "x.yaml", change: "added", diff: "@@ -0,0 +1 @@\n+a\n" }).split("\n").slice(0, 2)).toEqual(["--- /dev/null", "+++ b/x.yaml"]);
    expect(patchOf({ path: "x.yaml", change: "removed", diff: "@@ -1 +0,0 @@\n-a\n" }).split("\n").slice(0, 2)).toEqual(["--- a/x.yaml", "+++ /dev/null"]);
    const own = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
    expect(patchOf({ path: "x", change: "modified", diff: own })).toBe(own);
    expect(sourceRootVar("h5p-arch.desk")).toBe("ARCH_SOURCE_ROOT_H5P_ARCH_DESK");
  });

  it("卡上的改动不在工作区 → 打上 diff；跑 own（带 --files）、baseline → 卡上的文件和命令写的文件一起提交到描述分支，提交说明原样", async () => {
    const before = git(d.root, "rev-parse", "HEAD");
    const r = await ex.apply({ archProject: "gix3", after: ["own", "baseline"], files: [{ path: "intent/strata.yaml", change: "modified", diff: STRATA_DIFF }], message: MSG, sourceRoot: "/src/gix3" });
    expect(r.error).toBeNull();
    expect(r).toMatchObject({ repo: path.basename(d.root), branch: "fusion/main", exit: 0, commands: ["npm run arch -- own --project gix3 --files intent/strata.yaml", "npm run arch -- baseline --project gix3"] });
    expect(r.files).toEqual(["packages/h5p-arch-desk/model/gix3/baseline.json", "packages/h5p-arch-desk/model/gix3/intent/strata.yaml", "packages/h5p-arch-desk/model/gix3/owned.json"]);
    expect(r.commit).toBe(git(d.root, "rev-parse", "HEAD"));
    expect(git(d.root, "rev-parse", "HEAD~1")).toBe(before);
    expect(git(d.root, "log", "-1", "--format=%B")).toBe(MSG.trim());
    expect(git(d.root, "log", "-1", "--format=%an")).toBe("GIX 执行机");
    expect(git(d.root, "status", "--porcelain")).toBe("");
    expect(readFileSync(path.join(d.desk, "model/gix3/intent/strata.yaml"), "utf8")).toContain("evidence");
    const calls = d.calls();
    expect(calls.map((c) => c.cmd)).toEqual(["own", "baseline"]);
    expect(calls[0]!.rest).toEqual(["--project", "gix3", "--files", "intent/strata.yaml"]);
    expect(calls[1]!.src).toBe("/src/gix3");
    expect(calls[0]!.cwd).toBe(realpathSync(d.desk));
  }, 60_000);

  it("人已经在工作区里改好（diff 反向能打上）→ 照用不重复打；没有要提交的改动 → commit 为 null", async () => {
    writeFileSync(path.join(d.desk, "model/gix3/rules.yaml"), "rules: [a]\n");
    const r = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "rules.yaml", change: "modified", diff: "@@ -1 +1 @@\n-rules: []\n+rules: [a]\n" }], message: MSG, sourceRoot: null });
    expect(r.error).toBeNull();
    expect(r.files).toEqual(["packages/h5p-arch-desk/model/gix3/owned.json", "packages/h5p-arch-desk/model/gix3/rules.yaml"]);
    expect(git(d.root, "show", "--stat", "--format=", "HEAD")).toContain("rules.yaml");
    // 再来一次同样的：工作区干净、own 写出同样的内容 → 没有改动，不提交
    const head = git(d.root, "rev-parse", "HEAD");
    const again = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "rules.yaml", change: "modified", diff: "@@ -1 +1 @@\n-rules: []\n+rules: [a]\n" }], message: MSG, sourceRoot: null });
    expect(again).toMatchObject({ error: null, commit: null, files: [] });
    expect(git(d.root, "rev-parse", "HEAD")).toBe(head);
  }, 60_000);

  it("卡外的描述文件有未提交的改动 → 不执行（P8）；diff 对不上 → 不执行；命令失败 → 不提交", async () => {
    const head = git(d.root, "rev-parse", "HEAD");
    writeFileSync(path.join(d.desk, "model/gix3/other.yaml"), "x: 1\n");
    const n0 = d.calls().length;
    const out = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "rules.yaml", change: "modified" }], message: MSG, sourceRoot: null });
    expect(out.error).toMatchObject({ code: "outside" });
    expect(out.error!.message).toContain("other.yaml");
    expect(d.calls().length).toBe(n0);
    rmSync(path.join(d.desk, "model/gix3/other.yaml"));

    const bad = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "intent/strata.yaml", change: "modified", diff: "@@ -1 +1 @@\n-nothing like this\n+x\n" }], message: MSG, sourceRoot: null });
    expect(bad.error).toMatchObject({ code: "diff" });
    // 卡上说改了但工作区没改、也没给 diff
    const nodiff = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "nope.yaml", change: "modified" }], message: MSG, sourceRoot: null });
    expect(nodiff.error).toMatchObject({ code: "diff" });

    const failing = new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_FAIL: "baseline" } });
    writeFileSync(path.join(d.desk, "model/gix3/rules.yaml"), "rules: [b]\n");
    const f = await failing.apply({ archProject: "gix3", after: ["own", "baseline"], files: [{ path: "rules.yaml", change: "modified" }], message: MSG, sourceRoot: null });
    expect(f.error).toMatchObject({ code: "command" });
    expect(f.error!.message).toContain("baseline 失败了");
    expect(f).toMatchObject({ exit: 1, commit: null });
    expect(git(d.root, "rev-parse", "HEAD")).toBe(head);
    git(d.root, "checkout", "--", ".");
    rmSync(path.join(d.desk, "model/gix3/owned.json"), { force: true });
    git(d.root, "checkout", "--", ".");
  }, 60_000);

  it("没有 ARCH_DESK / 不是架构台目录 / 游离 HEAD → 环境错误", async () => {
    const saved = process.env.ARCH_DESK;
    delete process.env.ARCH_DESK;
    try {
      expect((await new ArchExec({ env: {} }).apply({ archProject: "gix3", after: ["own"], files: [], message: MSG, sourceRoot: null })).error).toMatchObject({ code: "env" });
      expect((await new ArchExec({ env: {} }).stale({ archProject: "gix3", repoPath: d.root, base: "a", head: "b" })).env_error).toContain("ARCH_DESK");
    } finally {
      if (saved !== undefined) process.env.ARCH_DESK = saved;
    }
    expect((await new ArchExec({ env: { ARCH_DESK: d.root } }).apply({ archProject: "gix3", after: ["own"], files: [], message: MSG, sourceRoot: null })).error).toMatchObject({ code: "env" });
    const head = git(d.root, "rev-parse", "HEAD");
    git(d.root, "checkout", "-q", "--detach", head);
    try {
      expect((await ex.apply({ archProject: "gix3", after: ["own"], files: [], message: MSG, sourceRoot: null })).error).toMatchObject({ code: "env", message: expect.stringContaining("游离") });
    } finally {
      git(d.root, "checkout", "-q", "fusion/main");
    }
  }, 60_000);

  it("57 号 C-1：after 含 review → 跑 review --project --modules（逗号分隔），只复核不带文件也行，写出的 reviewed.yaml 提交", async () => {
    const r = await ex.apply({ archProject: "gix3", after: ["review"], modules: ["core.gate", "core.cache"], files: [], message: MSG, sourceRoot: null });
    expect(r.error).toBeNull();
    expect(r.commands).toEqual(["npm run arch -- review --project gix3 --modules core.gate,core.cache"]);
    expect(readFileSync(path.join(d.desk, "model", "gix3", "reviewed.yaml"), "utf8")).toBe("modules: [core.gate,core.cache]\n");
    expect(git(d.root, "log", "-1", "--format=%B")).toContain("GIX-Card: K-7");
    expect(git(d.root, "status", "--porcelain")).toBe("");
  }, 60_000);

  it("57 号 C-2：卡上没附 diff → diff() 在描述仓库里算（改过的 / 新建的 / 没改的）；落盘前重算，和给人看的不一样就不落盘", async () => {
    const strata = path.join(d.desk, "model", "gix3", "intent", "strata.yaml");
    writeFileSync(strata, "core:\n  mayDependOn: [ domain, ports, cache ]\n");
    writeFileSync(path.join(d.desk, "model", "gix3", "intent", "new.yaml"), "a: 1\n");
    const dd = await ex.diff({ archProject: "gix3", files: [{ path: "intent/strata.yaml", change: "modified" }, { path: "intent/new.yaml", change: "added" }, { path: "rules.yaml", change: "modified" }] });
    expect(dd.error).toBeNull();
    expect(dd.files.map((x) => x.error)).toEqual([null, null, "描述分支的工作区里这个文件没有改动"]);
    expect(dd.files[0]!.diff).toContain("+++ b/intent/strata.yaml");
    expect(dd.files[0]!.diff).toContain("+  mayDependOn: [ domain, ports, cache ]");
    expect(dd.files[1]!.diff).toContain("+a: 1");
    expect(dd.files[1]!.diff).toContain("intent/new.yaml");
    expect(dd.files[2]).toEqual({ path: "rules.yaml", diff: null, error: "描述分支的工作区里这个文件没有改动" });
    // 出卡后又改了 → 不落盘
    const head = git(d.root, "rev-parse", "HEAD");
    writeFileSync(strata, "core:\n  mayDependOn: [ domain, x ]\n");
    const bad = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "intent/strata.yaml", change: "modified", shown_diff: dd.files[0]!.diff! }, { path: "intent/new.yaml", change: "added", shown_diff: dd.files[1]!.diff! }], message: MSG, sourceRoot: null });
    expect(bad.error).toMatchObject({ code: "diff", message: expect.stringContaining("出卡之后又改过") });
    expect(git(d.root, "rev-parse", "HEAD")).toBe(head);
    // 和给人看的一样 → 落盘
    writeFileSync(strata, "core:\n  mayDependOn: [ domain, ports, cache ]\n");
    const ok = await ex.apply({ archProject: "gix3", after: ["own"], files: [{ path: "intent/strata.yaml", change: "modified", shown_diff: dd.files[0]!.diff! }, { path: "intent/new.yaml", change: "added", shown_diff: dd.files[1]!.diff! }], message: MSG, sourceRoot: null });
    expect(ok.error).toBeNull();
    expect(ok.files).toEqual(expect.arrayContaining(["packages/h5p-arch-desk/model/gix3/intent/strata.yaml", "packages/h5p-arch-desk/model/gix3/intent/new.yaml"]));
    expect(git(d.root, "status", "--porcelain")).toBe("");
  }, 60_000);

  it("C-8 archive：描述目录干净才跑 sketch archive <设计> --project；改到的提交；三关不过不提交；描述目录有没提交的改动先不归档", async () => {
    const head = git(d.root, "rev-parse", "HEAD");
    const failing = new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_LOG: d.log, FAKE_ARCHIVE_FAIL: "1" } });
    const f = await failing.archive({ archProject: "gix3", design: "offline-cache", message: "说明书：归档\n\nGIX-Design: offline-cache\n", sourceRoot: null });
    expect(f.error).toMatchObject({ code: "command", message: expect.stringContaining("三关没过") });
    expect(f.commands).toEqual(["npm run arch -- sketch archive offline-cache --project gix3"]);
    expect(git(d.root, "rev-parse", "HEAD")).toBe(head);
    writeFileSync(path.join(d.desk, "model", "gix3", "rules.yaml"), "rules: [x]\n");
    const dirty = await ex.archive({ archProject: "gix3", design: "offline-cache", message: "m\n", sourceRoot: null });
    expect(dirty.error).toMatchObject({ code: "outside" });
    git(d.root, "checkout", "--", ".");
    const ok = await ex.archive({ archProject: "gix3", design: "offline-cache", message: "说明书：归档\n\nGIX-Design: offline-cache\n", sourceRoot: "/src/gix3" });
    expect(ok.error).toBeNull();
    expect(ok.files).toEqual(["packages/h5p-arch-desk/model/gix3/designs/offline-cache.yaml"]);
    expect(ok.commit).toBe(git(d.root, "rev-parse", "HEAD"));
    expect(git(d.root, "log", "-1", "--format=%B")).toContain("GIX-Design: offline-cache");
    expect(d.calls().at(-1)).toMatchObject({ cmd: "sketch", rest: ["archive", "offline-cache", "--project", "gix3"], src: "/src/gix3" });
  }, 60_000);

  it("stale：在被描述项目的仓库里跑，ARCH_SOURCE_ROOT_<项目> 指它，读回 JSON 并记下架构台提交", async () => {
    const st = await new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_LOG: d.log, FAKE_STALE_COUNT: "1" } }).stale({ archProject: "gix3", repoPath: d.root, base: "aaa", head: "bbb" });
    expect(st.env_error).toBeNull();
    expect(st.step).toMatchObject({ exit_code: 0, command: "npm run arch -- stale --project gix3 --base aaa --head bbb --schema 1 --json" });
    expect(st.json).toMatchObject({ schemaVersion: 1, kind: "arch.stale", base: "aaa", head: "bbb", count: 1 });
    expect(st.arch_desk_commit).toBe(git(d.root, "rev-parse", "HEAD"));
    const last = d.calls().at(-1)!;
    expect(last).toMatchObject({ cmd: "stale", src: d.root });
  }, 60_000);
});

describe("65 号 C-1 执行机找 / 核描述分支上带 GIX-Task 的提交（ArchExec.taskCommits，真 git）", () => {
  it("核汇报的提交号：在描述分支上、有这一行才认；别的分支上的、没这一行的、不存在的、不像提交号的各写原因；不给就找最近的", async () => {
    const d = makeDesk();
    const ex = new ArchExec({ env: { ARCH_DESK: d.desk } });
    const commit = (file: string, msg: string) => {
      writeFileSync(path.join(d.desk, "model", "gix3", file), `${file}\n`);
      git(d.root, "add", ".");
      git(d.root, "commit", "-qm", msg);
      return git(d.root, "rev-parse", "HEAD");
    };
    const good = commit("a.yaml", "说明书：补描述\n\nGIX-Task: gix3#10042");
    const runner = commit("b.yaml", "说明书：确认归属\n\nGIX-Card: K-3\nGIX-Task: gix3#10042");
    const other = commit("c.yaml", "说明书：别的任务\n\nGIX-Task: gix3#100421");
    // 别的分支上的提交
    git(d.root, "checkout", "-qb", "side");
    const side = commit("d.yaml", "说明书：在侧分支\n\nGIX-Task: gix3#10042");
    git(d.root, "checkout", "-q", "fusion/main");
    try {
      const found = await ex.taskCommits({ archProject: "gix3", task: "gix3#10042" });
      expect(found).toMatchObject({ branch: "fusion/main", error: null, rejected: [] });
      expect(found.commits.map((c) => [c.sha, c.runner, c.subject])).toEqual([[runner, true, "说明书：确认归属"], [good, false, "说明书：补描述"]]);
      expect(found.commits[0]!.at).toMatch(/^\d{4}-/);

      const chk = await ex.taskCommits({ archProject: "gix3", task: "gix3#10042", commits: [good.slice(0, 10), other, side, "deadbeef", "不是号"] });
      expect(chk.commits.map((c) => c.sha)).toEqual([good]);
      expect(chk.rejected).toEqual([
        { commit: other, why: "提交说明里没有「GIX-Task: gix3#10042」这一行" },
        { commit: side, why: "不在描述分支 fusion/main 上" },
        { commit: "deadbeef", why: "描述仓库里没有这个提交" },
        { commit: "不是号", why: "不是提交号" },
      ]);
      expect((await ex.taskCommits({ archProject: "gix3", task: "gix3#9" })).commits).toEqual([]);
      // 没配 ARCH_DESK 时会退到服务进程环境；GIX 本机替跑时进程环境里有 ARCH_DESK，这里临时去掉才测得到「没配」（gix#10023 C8 替跑时发现）
      const saved = process.env.ARCH_DESK;
      delete process.env.ARCH_DESK;
      try {
        expect((await new ArchExec({ env: {} }).taskCommits({ archProject: "gix3", task: "gix3#1" })).error).toContain("ARCH_DESK");
      } finally {
        if (saved !== undefined) process.env.ARCH_DESK = saved;
      }
    } finally {
      rmSync(d.root, { recursive: true, force: true });
    }
  });
});

describe("/api/arch/* HTTP 端点 + 说明书卡端到端", () => {
  let env: TestEnv;
  let app: FastifyInstance;
  let d: Desk;
  const inject = (o: { method: "GET" | "POST"; url: string; payload?: unknown; headers?: Record<string, string>; remoteAddress?: string }) =>
    app.inject({ ...o, payload: o.payload as Record<string, unknown> | undefined });
  const tool = async (name: string, body: unknown, actor = "human:qingkong") =>
    (await app.inject({ method: "POST", url: `/api/tools/${name}`, payload: body as Record<string, unknown>, headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor } })).json();
  const decision = (o: Record<string, unknown> = {}) => ({
    schemaVersion: 1, kind: "arch.decision-request", request_id: "gix3:confirm_owned:aaaaaaaaaaaa", type: "confirm_owned", project: "gix3", repo: "gix3",
    title: "核心可以读证据", situation: "人改了分层，要确认", files: [{ path: "intent/strata.yaml", change: "modified", diff: STRATA_DIFF }], after: ["own"], ...o,
  });

  beforeAll(async () => {
    d = makeDesk();
    env = await createTestEnv("arch_w4_http");
    (env.deps.ports as unknown as Ports).arch = new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_LOG: d.log } });
    await runWrite(env.db, { kind: "system", id: "t" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix3", gitlab_path: "x/gix3" }));
    env.deps.config.archDesk = { url: "http://localhost:5720", projects: { gix3: "gix3" } };
    app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  });
  afterAll(async () => {
    await app?.close();
    await env?.cleanup();
    rmSync(d.root, { recursive: true, force: true });
  });

  it("本机免令牌；外机 403；跨站 Origin 403；别的 /api/* 照旧要令牌", async () => {
    const r = await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ schemaVersion: 1, kind: "arch.pending", count: 0 });
    const far = await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3", remoteAddress: "10.1.2.3" });
    expect(far.statusCode).toBe(401); // 外机连令牌这一关都过不去
    const farTok = await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3", remoteAddress: "10.1.2.3", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(farTok.statusCode).toBe(403);
    expect(farTok.json()).toMatchObject({ kind: "arch.error", error: { code: "forbidden" } });
    const cross = await inject({ method: "POST", url: "/api/arch/decision", payload: decision(), headers: { origin: "https://evil.example" } });
    expect(cross.statusCode).toBe(403);
    expect((await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3", headers: { origin: "http://localhost:5720" } })).statusCode).toBe(200);
    expect((await inject({ method: "POST", url: "/api/tools/waiting_list", payload: {} })).statusCode).toBe(401);
  });

  it("版本不支持 400（写明支持哪些）；入参错 400；查不到 404", async () => {
    const v = await inject({ method: "POST", url: "/api/arch/decision", payload: decision({ schemaVersion: 2 }) });
    expect(v.statusCode).toBe(400);
    expect(v.json()).toMatchObject({ schemaVersion: 1, kind: "arch.error", error: { code: "unsupported_version" }, supported: [1] });
    const nov = await inject({ method: "POST", url: "/api/arch/lead", payload: { request_id: "x" } });
    expect(nov.statusCode).toBe(400);
    expect(nov.json().supported).toEqual([1]);
    expect((await inject({ method: "GET", url: "/api/arch/history?project=gix3&paths=src&schemaVersion=9" })).statusCode).toBe(400);
    const bad = await inject({ method: "POST", url: "/api/arch/decision", payload: decision({ type: "nope" }) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("bad_input");
    expect((await inject({ method: "GET", url: "/api/arch/decision/nope" })).statusCode).toBe(404);
    expect((await inject({ method: "GET", url: "/api/arch/lead/nope" })).statusCode).toBe(404);
    expect((await inject({ method: "GET", url: "/api/arch/sketch?ref=gix3%2399%2Fplan%2F1" })).statusCode).toBe(404);
    expect((await inject({ method: "GET", url: "/api/arch/history?project=gix3&paths=src" })).json()).toEqual({ schemaVersion: 1, kind: "arch.history", tasks: [], truncated: false, unavailable: 0 });
  });

  it("D-3 草图端点口径：任务或版本不存在 404；版本在但没有草图 200 + yaml: null", async () => {
    env.deps.ports.gitlab.seedIssue("x/gix3", { iid: 5, title: "没有草图的任务", labels: [] });
    expect((await tool("task_open", { project: "gix3", task: "#5" })).ok).toBe(true);
    expect((await tool("task_claim", { project: "gix3", task: "#5", sessionId: "s5" }, "agent:s5")).ok).toBe(true);
    const ps = await tool("plan_submit", { project: "gix3", task: "#5", phase: "start", intent: { statements: [{ part: "goal", text: "g", source: { kind: "issue", ref: "#5" } }], readiness: "ready", reason: "r" } }, "agent:s5");
    expect(ps.ok).toBe(true);
    const v = (await env.db.query("select max(p.version)::int as v from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 5 and p.phase = 'start'")).rows[0].v as number;
    const ok = await inject({ method: "GET", url: `/api/arch/sketch?ref=${encodeURIComponent(`gix3#5/plan/${v}`)}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ schemaVersion: 1, kind: "arch.sketch", task: "gix3#5", version: v, yaml: null });
    expect((await inject({ method: "GET", url: `/api/arch/sketch?ref=${encodeURIComponent(`gix3#5/plan/${v + 50}`)}` })).statusCode).toBe(404);
    expect((await inject({ method: "GET", url: `/api/arch/sketch?ref=${encodeURIComponent("gix3#999/plan/1")}` })).statusCode).toBe(404);
  });

  it("决定请求 → 回执（X6 §6.4）→ 「等你」说明书组；重复发 duplicate；人同意 → 执行机在架构台仓库提交、提交说明带卡号；GET 带决定与落盘", async () => {
    const r = await inject({ method: "POST", url: "/api/arch/decision", payload: decision() });
    expect(r.statusCode).toBe(200);
    const rc = r.json();
    expect(Object.keys(rc).sort()).toEqual(["card", "duplicate", "kind", "request_id", "schemaVersion", "state", "url"]);
    expect(rc).toMatchObject({ schemaVersion: 1, kind: "arch.decision-receipt", request_id: "gix3:confirm_owned:aaaaaaaaaaaa", state: "waiting", duplicate: false });
    const card = rc.card as string;
    const dup = (await inject({ method: "POST", url: "/api/arch/decision", payload: decision() })).json();
    expect(dup).toMatchObject({ card, duplicate: true });
    const w = await tool("waiting_list", {});
    expect(w.data.groups.find((g: { id: string }) => g.id === "arch").items.map((x: { card: string }) => x.card)).toEqual([card]);
    const ev = (await env.db.query("select actor from event where action = 'arch.decision_request'")).rows;
    expect(ev).toEqual([{ actor: "agent:arch-desk" }]);
    expect((await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3" })).json()).toMatchObject({ count: 1, breakdown: { cards: 1 } });

    const before = git(d.root, "rev-parse", "HEAD");
    const dc = await tool("card_decide", { project: "gix3", card, decision: "confirm", answers: { q: "agree" }, via: "ui" });
    expect(dc.ok).toBe(true);
    await awaitArchExec(undefined, 60_000);
    const g = (await inject({ method: "GET", url: `/api/arch/decision/${encodeURIComponent("gix3:confirm_owned:aaaaaaaaaaaa")}` })).json();
    expect(g).toMatchObject({ card, state: "decided", exec_status: "done", decision: { option: "agree", label: "同意", by: "human:qingkong" }, exec: { branch: "fusion/main", exit: 0, mr: null, error: null } });
    expect(g.exec.commit).toBe(git(d.root, "rev-parse", "HEAD"));
    expect(git(d.root, "rev-parse", "HEAD~1")).toBe(before);
    const msg = git(d.root, "log", "-1", "--format=%B");
    expect(msg.split("\n")[0]).toBe("说明书：确认归属 · 核心可以读证据");
    expect(msg).toContain(`GIX-Card: ${card}`);
    expect(msg).toContain("GIX-Request: gix3:confirm_owned:aaaaaaaaaaaa");
    expect(git(d.root, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["packages/h5p-arch-desk/model/gix3/intent/strata.yaml", "packages/h5p-arch-desk/model/gix3/owned.json"]);
    expect((await inject({ method: "GET", url: "/api/arch/pending?archProject=gix3" })).json()).toMatchObject({ count: 0 });
  }, 60_000);

  it("记线索：回执（X11）、去重、查去向；MCP 工具同样能调", async () => {
    const body = { schemaVersion: 1, kind: "arch.lead", request_id: "gix3:fix:k1", type: "fix", project: "gix3", title: "核对待修", text: "rules.yaml 里的豁免过期了", source: { archProject: "gix3", check: "waiver.expired:w1" } };
    const r = (await inject({ method: "POST", url: "/api/arch/lead", payload: body })).json();
    expect(Object.keys(r).sort()).toEqual(["duplicate", "kind", "lead", "request_id", "schemaVersion", "url"]);
    expect(r).toMatchObject({ kind: "arch.lead-receipt", duplicate: false });
    expect((await inject({ method: "POST", url: "/api/arch/lead", payload: body })).json()).toMatchObject({ lead: r.lead, duplicate: true });
    expect((await inject({ method: "GET", url: "/api/arch/lead/gix3%3Afix%3Ak1" })).json()).toMatchObject({ lead: r.lead, state: "pending" });
    const viaTool = await tool("arch_lead_get", { request_id: "gix3:fix:k1" }, "agent:s1");
    expect(viaTool).toMatchObject({ ok: true, data: { lead: r.lead } });
  });
});

describe("端到端：本地合入 → 执行机跑 arch stale → 自建任务（只建一次）", () => {
  let t: OfflineApp;
  let d: Desk;
  beforeAll(async () => {
    t = await startOffline("arch_w4_post_merge");
    d = makeDesk("gix");
    (t.env.deps.ports as unknown as Ports).arch = new ArchExec({ env: { ARCH_DESK: d.desk, FAKE_ARCH_LOG: d.log, FAKE_STALE_COUNT: "1" } });
    t.env.deps.config.archDesk = { url: "http://localhost:5720", projects: { gix: "gix" } };
  }, 60_000);
  afterAll(async () => {
    await t?.close();
    if (d) rmSync(d.root, { recursive: true, force: true });
  });

  it("合入后有过期的讲解 → 自动建出任务（created_via = post_merge，智能体自建）；同一合入不重复建", async () => {
    const r = await offlineFlow(t);
    await awaitPostMerge(60_000);
    const stale = d.calls().filter((c) => c.cmd === "stale");
    expect(stale).toHaveLength(1);
    expect(stale[0]!.rest).toEqual(["--project", "gix", "--base", git(t.repo, "rev-parse", `${r.mergeSha}^1`), "--head", r.mergeSha, "--schema", "1", "--json"]);
    expect(stale[0]).toMatchObject({ cwd: realpathSync(d.desk), src: t.repo });
    const pm = (await t.env.db.query("select * from post_merge_check where mr_iid = $1", [r.mrIid])).rows;
    expect(pm).toHaveLength(1);
    expect(pm[0]).toMatchObject({ status: "created", head: r.mergeSha });
    const nt = (await t.env.db.query("select * from task where id = $1", [pm[0].new_task_id])).rows[0];
    expect(nt).toMatchObject({ created_via: "post_merge", created_by: "agent:gix-post-merge", status: "open" });
    expect(nt.title).toContain("说明书过期：门的判定");
    const tg = await t.ok("task_get", { task: `gix#${nt.issue_iid}` }, "human:qingkong");
    expect(tg.data.self_made).toMatchObject({ via: "post_merge", via_label: "合入后发现说明书过期自建", ack: null });
    // 同一合入再来一次（比如对账又看到）：不再跑、不再建
    const pid = (await t.env.db.query("select id from project where key = 'gix'")).rows[0].id as string;
    await postMergeCheck(t.env.deps, { projectId: pid, mrIid: r.mrIid, taskId: null, base: `${r.mergeSha}^1`, head: r.mergeSha });
    expect(d.calls().filter((c) => c.cmd === "stale")).toHaveLength(1);
    expect((await t.env.db.query("select count(*)::int as n from task where created_via = 'post_merge'")).rows[0].n).toBe(1);
  }, 180_000);
});
