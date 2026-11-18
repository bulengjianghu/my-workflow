import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invokeTool, PortError, type Ports, type ServiceDeps } from "@gix3/core";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { allTools } from "@gix3/core";
import { GitLabHttp } from "../src/adapters/gitlab-http.ts";
import { LocalSmokeFile } from "../src/adapters/local-smoke-file.ts";
import { RemoteMediactl } from "../src/adapters/remote-mediactl.ts";
import { GL_PATH, L3_BUILD_HASH, L3_FILE, REMOTE_DIR, REMOTE_REG, TEST_FILE, hex64, junit, seedTask, sha } from "../../core/test/w2/seed.ts";

const tool = (name: string) => allTools().find((t) => t.name === name)!;

/* ───────── 假 GitLab HTTP 服务（按 REST v4 形状，未实测 live，决策 M-5） ───────── */
const PID = encodeURIComponent(GL_PATH);
let gl: Server;
let glBase = "";
const hits: string[] = [];
const notes: Array<{ id: number; body: string }> = [];
const statusBodies: Array<Record<string, string>> = [];

beforeAll(async () => {
  gl = createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    hits.push(`${req.method} ${u.pathname}${u.search}`);
    const json = (code: number, v: unknown, h: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...h });
      res.end(JSON.stringify(v));
    };
    if (req.headers["private-token"] !== "tok") return json(401, { message: "401 Unauthorized" });
    const p = u.pathname.replace(`/api/v4/projects/${PID}`, "");
    if (u.pathname.startsWith("/cf/")) {
      res.writeHead(403, { "content-type": "text/html" });
      return res.end("<html><title>Attention Required! | Cloudflare</title></html>");
    }
    // K1：issue 读取、评论写入 / 修改
    if (p === "/issues/104" && req.method === "GET") return json(200, { iid: 104, title: "时移事件", description: "原文", state: "opened", labels: ["feature"], web_url: "w104", milestone: null, assignees: [{ username: "dev-a" }] });
    if (p === "/issues/104/notes" && req.method === "POST") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => json(201, { id: 900, body: JSON.parse(b).body }));
      return;
    }
    if (p === "/issues/104/notes/900" && req.method === "PUT") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => json(200, { id: 900, body: JSON.parse(b).body }));
      return;
    }
    if (p === "/issues/104/notes/901" && req.method === "PUT") return json(404, { message: "404 Not found" });
    if (p === "/merge_requests/307") return json(200, { iid: 307, title: "fix", description: "", state: "opened", source_branch: "fix/b17", target_branch: "release/5.2.8", sha: sha("2"), merge_commit_sha: null, merged_at: null, web_url: "w" });
    if (p === "/merge_requests/999") return json(404, { message: "404 Not found" });
    if (p === "/merge_requests/307/notes" && req.method === "POST") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        const n = { id: 700 + notes.length, body: JSON.parse(b).body };
        notes.push(n);
        json(201, n);
      });
      return;
    }
    // K3：提交状态、MR 备注修改、改动行数
    if (p === `/statuses/${sha("2")}` && req.method === "POST") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        const body = JSON.parse(b);
        statusBodies.push(body);
        if (body.state === "success" && statusBodies.filter((x) => x.state === "success").length > 1) return json(400, { message: "Cannot transition status via :run from :success" });
        json(201, { id: 1, ...body });
      });
      return;
    }
    // r4 H6：400 Cannot transition 后回读同名状态（此处最新一条已是 success）
    if (p === `/repository/commits/${sha("2")}/statuses` && req.method === "GET") return json(200, [{ id: 2, name: "gix/gate", status: "success" }, { id: 1, name: "gix/gate", status: "pending" }]);
    if (p === `/statuses/${sha("9")}` && req.method === "POST") return json(403, { message: "403 Forbidden" });
    if (p === "/merge_requests/307/notes/700" && req.method === "PUT") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => json(200, { id: 700, body: JSON.parse(b).body }));
      return;
    }
    if (p === "/merge_requests/307/notes/799" && req.method === "PUT") return json(404, { message: "404 Not found" });
    if (p === "/merge_requests/309/diffs")
      return json(200, [
        { old_path: "a.ts", new_path: "a.ts", diff: "@@ -1,2 +1,3 @@\n-old\n+new\n+more\n ctx" },
        { old_path: "b.ts", new_path: "b.ts", diff: "--- a\n+++ b\n+x" },
      ]);
    if (p === "/merge_requests/310/diffs") return json(200, [{ old_path: "big.bin", new_path: "big.bin", diff: "", too_large: true }]);
    if (p === "/merge_requests/307/diffs") {
      const page = u.searchParams.get("page") ?? "1";
      if (page === "1") return json(200, [{ old_path: "src/fhls/foreground.ts", new_path: "src/fhls/foreground.ts" }], { "x-next-page": "2" });
      return json(200, [{ old_path: "src/old.ts", new_path: "src/new.ts" }], { "x-next-page": "" });
    }
    if (p === "/merge_requests/308/changes") return json(200, { changes: [{ old_path: "a.ts", new_path: "a.ts" }] });
    if (p === "/merge_requests/307/notes") return json(200, [...notes].reverse());
    if (p === "/merge_requests" && u.searchParams.get("state") === "merged") {
      const page = u.searchParams.get("page") ?? "1";
      if (page === "1") return json(200, [{ iid: 300, state: "merged", sha: sha("a"), merged_at: "2026-11-15T01:00:00Z", source_branch: "a", target_branch: "main" }], { "x-next-page": "2" });
      return json(200, [{ iid: 299, state: "merged", sha: sha("b"), merged_at: "2026-10-01T01:00:00Z", source_branch: "b", target_branch: "main" }], { "x-next-page": "" });
    }
    if (p === "/pipelines") return json(200, u.searchParams.get("sha") === sha("2") ? [{ id: 44362, sha: sha("2"), ref: "refs/merge-requests/307/head", status: "failed", yaml_errors: null }] : []);
    // Codex 审核 F1：作业列表一直有下一页（取不完）
    if (p === "/pipelines/55555/jobs") {
      const page = Number(u.searchParams.get("page") ?? "1");
      return json(200, [{ id: 95000 + page, name: `j${page}`, stage: "test", status: "success", commit: { id: sha("2") }, pipeline: { id: 55555 } }], { "x-next-page": String(page + 1) });
    }
    if (p === "/pipelines/44362/jobs")
      return json(200, [
        { id: 90002, name: "test", stage: "test", status: "failed", failure_reason: "script_failure", commit: { id: sha("2") }, pipeline: { id: 44362 } },
        { id: 90003, name: "build", stage: "build", status: "success", commit: { id: sha("2") }, pipeline: { id: 44362 } },
      ]);
    if (p === "/jobs/90002/artifacts/reports/junit.xml") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(junit("assertion"));
    }
    if (p === `/repository/files/${encodeURIComponent(TEST_FILE)}` && req.method === "HEAD") {
      res.writeHead(200, { "x-gitlab-content-sha256": hex64("7"), "x-gitlab-blob-id": "b".repeat(40) });
      return res.end();
    }
    if (p === "/repository/files/src%2Fa.ts/blame")
      return json(200, [
        { commit: { id: sha("c"), title: "c1" }, lines: ["a", "b"] },
        { commit: { id: sha("d"), title: "c2" }, lines: ["c"] },
      ]);
    if (p === `/repository/commits/${sha("c")}/merge_requests`) return json(200, [{ iid: 244, state: "merged", sha: sha("c"), merged_at: "2026-09-01T00:00:00Z" }]);
    return json(404, { message: "404 Not found" });
  });
  await new Promise<void>((r) => gl.listen(0, "127.0.0.1", () => r()));
  glBase = `http://127.0.0.1:${(gl.address() as AddressInfo).port}/api/v4`;
});
afterAll(async () => new Promise<void>((r) => gl.close(() => r())));

const client = () => new GitLabHttp({ host: "gitlab.example", baseUrl: glBase, token: "tok" });

describe("GitLabHttp（假 GitLab；未实测 live）", () => {
  it("MR / 流水线 / job / junit 原文 / 文件指纹 / blame / 反查 MR 的映射", async () => {
    const c = client();
    expect(await c.getMr(GL_PATH, 307)).toMatchObject({ iid: 307, sha: sha("2"), state: "opened" });
    expect(await c.getMr(GL_PATH, 999)).toBeNull();
    expect(await c.listPipelines(GL_PATH, { sha: sha("2") })).toEqual([expect.objectContaining({ id: 44362, sha: sha("2"), yaml_errors: null })]);
    expect(await c.listPipelineJobs(GL_PATH, 44362)).toEqual([
      expect.objectContaining({ id: 90002, pipeline_id: 44362, sha: sha("2"), failure_reason: "script_failure" }),
      expect.objectContaining({ id: 90003, name: "build" }),
    ]);
    const x = await c.getJobArtifactFile(GL_PATH, 90002, "reports/junit.xml");
    expect(new TextDecoder().decode(x!)).toContain('type="AssertionError"');
    expect(await c.getFileMeta(GL_PATH, TEST_FILE, sha("2"))).toEqual({ file_path: TEST_FILE, content_sha256: hex64("7"), blob_id: "b".repeat(40) });
    expect(await c.getFileMeta(GL_PATH, "nope.ts", sha("2"))).toBeNull();
    expect((await c.blame(GL_PATH, "src/a.ts", "main")).map((b) => [b.commit.id, b.start, b.end])).toEqual([
      [sha("c"), 1, 2],
      [sha("d"), 3, 3],
    ]);
    expect((await c.listMrsForCommit(GL_PATH, sha("c")))[0]).toMatchObject({ iid: 244, state: "merged" });
  });

  it("Codex 审核 F1：流水线 / 作业列表 404 或分页没取完 → 抛 PortError，不当「没有」；其余列表 404 照旧当空", async () => {
    const c = client();
    await expect(c.listPipelines("nope/proj", { sha: sha("2") })).rejects.toThrow(PortError);
    await expect(c.listPipelines("nope/proj", { sha: sha("2") })).rejects.toThrow(/404/);
    await expect(c.listPipelines("nope/proj", {})).rejects.toThrow(/404/);
    await expect(c.listPipelineJobs("nope/proj", 1)).rejects.toThrow(/404/);
    await expect(c.listPipelineJobs(GL_PATH, 55555)).rejects.toThrow(/还没取完/);
    // 成功读到、确实没有流水线 → 空数组
    expect(await c.listPipelines(GL_PATH, { sha: sha("3") })).toEqual([]);
    // 非流水线列表不受影响：404 仍是空
    expect(await c.listMrNotes("nope/proj", 1)).toEqual([]);
  });

  it("F1-5 MR 改动路径：diffs 分页、新旧路径都计入；没有 diffs 退回 changes；MR 不存在 → null", async () => {
    const c = client();
    expect(await c.getMrChanges(GL_PATH, 307)).toEqual(["src/fhls/foreground.ts", "src/new.ts", "src/old.ts"]);
    expect(await c.getMrChanges(GL_PATH, 308)).toEqual(["a.ts"]);
    expect(await c.getMrChanges(GL_PATH, 999)).toBeNull();
  });

  it("K1 issue：读原文 / 标签 / 指派人；评论写入、修改，评论不在了返回 null", async () => {
    const c = client();
    expect(await c.getIssue(GL_PATH, 104)).toMatchObject({ iid: 104, title: "时移事件", description: "原文", labels: ["feature"], assignees: ["dev-a"] });
    expect(await c.addIssueNote(GL_PATH, 104, "GIX 任务页")).toEqual({ id: 900, body: "GIX 任务页" });
    expect(await c.updateIssueNote(GL_PATH, 104, 900, "状态：门通过")).toEqual({ id: 900, body: "状态：门通过" });
    expect(await c.updateIssueNote(GL_PATH, 104, 901, "x")).toBeNull();
    expect(hits).toEqual(expect.arrayContaining([`PUT /api/v4/projects/${PID}/issues/104/notes/900`]));
  });

  it("K3 提交状态写入（同状态重写的 400 回读已是目标状态 → 成功）、403 抛 PortError；MR 备注改写 / 不在了返回 null；改动行数", async () => {
    const c = client();
    await c.setCommitStatus(GL_PATH, sha("2"), { name: "gix/gate", state: "pending", description: "判定中", target_url: "http://127.0.0.1:7331/ui/#/tasks/h5player-104" });
    await c.setCommitStatus(GL_PATH, sha("2"), { name: "gix/gate", state: "success", description: "x".repeat(300) });
    await c.setCommitStatus(GL_PATH, sha("2"), { name: "gix/gate", state: "success", description: "再写一次" });
    expect(statusBodies[0]).toEqual({ state: "pending", name: "gix/gate", description: "判定中", target_url: "http://127.0.0.1:7331/ui/#/tasks/h5player-104" });
    expect(statusBodies[1]!.description).toHaveLength(255);
    await expect(c.setCommitStatus(GL_PATH, sha("9"), { name: "gix/gate", state: "failed", description: "x" })).rejects.toBeInstanceOf(PortError);
    expect(await c.updateMrNote(GL_PATH, 307, 700, "**GIX 合入门**：通过")).toEqual({ id: 700, body: "**GIX 合入门**：通过" });
    expect(await c.updateMrNote(GL_PATH, 307, 799, "x")).toBeNull();
    expect(await c.getMrDiffStat(GL_PATH, 309)).toEqual({ files: 2, lines: 4 });
    expect(await c.getMrDiffStat(GL_PATH, 310)).toEqual({ files: 1, lines: null });
    expect(await c.getMrDiffStat(GL_PATH, 999)).toBeNull();
  });

  it("已合入 MR 分页拉全并按 merged_at 过滤；备注写入与读回", async () => {
    const c = client();
    expect((await c.listMergedMrs(GL_PATH, { since: "2026-11-01T00:00:00Z" })).map((m) => m.iid)).toEqual([300]);
    expect(hits.filter((h) => h.includes("state=merged"))).toHaveLength(2);
    const n = await c.addMrNote(GL_PATH, 307, "GIX 通过 · 版本 c3d4c36f");
    expect(await c.listMrNotes(GL_PATH, 307)).toEqual([n]);
  });

  it("Cloudflare HTML → PortError（环境异常）；令牌错 → PortError", async () => {
    const cf = new GitLabHttp({ host: "gitlab.example", baseUrl: glBase.replace("/api/v4", "/cf"), token: "tok" });
    await expect(cf.getMr(GL_PATH, 1)).rejects.toThrow(/Cloudflare/);
    await expect(new GitLabHttp({ host: "x", baseUrl: glBase, token: "bad" }).getMr(GL_PATH, 307)).rejects.toBeInstanceOf(PortError);
  });
});

/* ───────── 真适配器接到取证流程 ───────── */
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w2_adapters");
});
afterAll(async () => env.cleanup());

const withPorts = (ports: Partial<Ports>): ServiceDeps => ({ ...env.deps, ports: { ...env.deps.ports, ...ports } });
const ctx = (deps: ServiceDeps, actor = { kind: "agent" as const, id: "t" }) => ({ deps, actor, requestId: null });

describe("真适配器 → 取证判定", () => {
  it("GitLabHttp：CI 断言红 → 锁测试指纹（文件指纹走 HEAD repository/files）", async () => {
    await seedTask(env, { task: "B-201", mrIid: 307 });
    const r = await invokeTool(tool("evidence_fetch"), ctx(withPorts({ gitlab: client() })), { project: "h5player", task: "B-201", source: "ci", mr_iid: 307 });
    expect(r).toMatchObject({ ok: true, data: { fetched: [expect.objectContaining({ check: "C1", outcome: "fail" })], locked: [expect.objectContaining({ commit: sha("2") })] } });
  });

  it("RemoteMediactl 读导出目录（export_dir）：5/5 通过、包指纹相符、产物 sha256 复核通过", async () => {
    await seedTask(env, { task: "B-202" });
    const remote = new RemoteMediactl({ exportRoot: mkdtempSync(path.join(tmpdir(), "gix3-rx-")), mediactlPath: "/nonexistent/mediactl" });
    const s = remote.readExport(REMOTE_DIR, "run-b17-1", "export_dir")!;
    expect(s).toMatchObject({ via: "export_dir", packageFingerprint: null, artifacts: [{ name: "device-log-run-b17-1.txt", ok: true }] });
    expect(remote.readExport(REMOTE_DIR, "run-b17-9", "export_dir")).toBeNull();
    expect(() => remote.readExport(REMOTE_DIR, "../report", "export_dir")).toThrow(/runId/);
    await expect(remote.getSealedReport("run-b17-1", { debugId: "dbg-b17" })).rejects.toThrow(/找不到 mediactl/);

    const deps = withPorts({ remote });
    const reg = await invokeTool(tool("verify_register"), ctx(deps), { project: "h5player", task: "B-202", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("2"), min_runs: 5 });
    expect(reg.ok).toBe(true);
    const r = await invokeTool(tool("evidence_fetch"), ctx(deps), {
      project: "h5player",
      task: "B-202",
      source: "remote",
      registration: (reg as { data: { registration: string } }).data.registration,
      export_dir: REMOTE_DIR,
      run_ids: [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`),
    });
    expect(r).toMatchObject({ ok: true, data: { fetched: [expect.objectContaining({ level: "sealed", outcome: "pass", reason: "5/5 次通过，包指纹相符", verdict: expect.objectContaining({ state: "pass" }) })] } });
    const ev = await env.db.query(`select env, facts->>'via' as via from evidence where check_id = (select id from "check" where task_id = (select id from task where code = 'B-202') and code = 'C2')`);
    expect(ev.rows[0]).toMatchObject({ via: "export_dir", env: expect.objectContaining({ deviceName: "iPhone 15（测试机 01）", platform: "ios" }) });
  });

  it("RemoteMediactl 调 mediactl 导出（假 mediactl 脚本）：同一 debugId 只导出一次；产物被改 → 证据不完整", async () => {
    await seedTask(env, { task: "B-203" });
    const dir = mkdtempSync(path.join(tmpdir(), "gix3-mctl-"));
    const counter = path.join(dir, "count");
    const tamper = path.join(dir, "tamper");
    const bin = path.join(dir, "mediactl");
    writeFileSync(
      bin,
      `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(counter)}, argv.join(" ") + "\\n");
const a = JSON.parse(argv[argv.indexOf("--args") + 1]);
const out = path.join(a.directory, "remote-report-" + a.debugId);
fs.cpSync(${JSON.stringify(REMOTE_DIR)}, out, { recursive: true });
// F2-3：一次运行只挂一个登记——本用例的运行改名 run-b203-*（B-202 已用过 run-b17-*）
const ren = (t) => t.replace(/("runId":\s*")run-b17-/g, "$1run-b203-");
fs.writeFileSync(path.join(out, "report.json"), ren(fs.readFileSync(path.join(out, "report.json"), "utf8")));
for (const f of fs.readdirSync(path.join(out, "runs"))) {
  const src = path.join(out, "runs", f);
  fs.writeFileSync(path.join(out, "runs", f.replace("run-b17-", "run-b203-")), ren(fs.readFileSync(src, "utf8")));
  fs.rmSync(src);
}
if (fs.existsSync(${JSON.stringify(tamper)})) fs.writeFileSync(path.join(out, "device-log-run-b17-1.txt"), "被改过");
process.stdout.write(JSON.stringify({ ok: true, result: { value: { path: out, debugId: a.debugId, selfContained: true } } }));
`,
    );
    chmodSync(bin, 0o755);
    const remote = new RemoteMediactl({ exportRoot: path.join(dir, "export"), mediactlPath: bin });
    const deps = withPorts({ remote });
    const reg = (await invokeTool(tool("verify_register"), ctx(deps), { project: "h5player", task: "B-203", check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: sha("2"), min_runs: 5 })) as { data: { registration: string } };
    const runIds = [1, 2, 3, 4, 5].map((i) => `run-b203-${i}`);
    const r = await invokeTool(tool("evidence_fetch"), ctx(deps), { project: "h5player", task: "B-203", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: runIds });
    expect(r).toMatchObject({ ok: true, data: { fetched: [expect.objectContaining({ outcome: "pass" })] } });
    const lines = readFileSync(counter, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("call remote.app.debug.report.export");
    expect(lines[0]).toContain("--yes --wait");

    writeFileSync(tamper, "1");
    const remote2 = new RemoteMediactl({ exportRoot: path.join(dir, "export2"), mediactlPath: bin });
    const r2 = await invokeTool(tool("evidence_fetch"), ctx(withPorts({ remote: remote2 })), { project: "h5player", task: "B-203", source: "remote", registration: reg.data.registration, debug_id: "dbg-b17", run_ids: runIds });
    expect(r2).toMatchObject({ ok: true, data: { fetched: [expect.objectContaining({ outcome: "incomplete", reason: expect.stringContaining("产物 sha256 复核不符") })] } });
  });

  it("LocalSmokeFile 读 L3 样本：sha256、buildHash；判据用例通过 → 通过", async () => {
    const f = new LocalSmokeFile();
    const rep = (await f.readReport(L3_FILE))!;
    expect(rep.packageFingerprint).toBe(L3_BUILD_HASH);
    expect(rep.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await f.readReport(path.join(path.dirname(L3_FILE), "nope.json"))).toBeNull();
    await expect(f.readReport("relative.json")).rejects.toThrow(/绝对路径/);

    const tmp = mkdtempSync(path.join(tmpdir(), "gix3-l3-"));
    cpSync(L3_FILE, path.join(tmp, "l3.json"));
    await seedTask(env, { task: "B-204", checks: [{ code: "C1", category: "local_smoke", criteria: { tests: ["config.auto-init.live-flv.mse", "config.decrypt.vod-mp4-encrypted.mse"] } }] });
    const r = await invokeTool(tool("evidence_fetch"), ctx(withPorts({ localSmoke: f })), { project: "h5player", task: "B-204", source: "local_smoke", check: "C1", path: path.join(tmp, "l3.json"), package_fingerprint: L3_BUILD_HASH });
    expect(r).toMatchObject({ ok: true, data: { fetched: [expect.objectContaining({ level: "sealed", outcome: "pass" })] } });
    expect(existsSync(env.deps.config.dataDir)).toBe(true);
  });
});
