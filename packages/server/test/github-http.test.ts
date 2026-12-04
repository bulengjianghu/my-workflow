import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PortError } from "@gix3/core";
import { GitHubHttp, fitStatusDescription, githubErrorMessage, githubStatusState } from "../src/adapters/github-http.ts";

/**
 * GitHub 适配器对本地假 REST 服务的逐方法核对（GH-D1…GH-D6）。假服务按 GitHub REST 的形状写，
 * 没实测 live（同 GitLab 适配器的 M-5）；装好后的只读连通检查见 docs/决策.md GH-D8。
 */

const R = "/repos/o/r";
let gh: Server;
let base = "";
let hits: Array<{ m: string; p: string; q: string; auth: string | undefined; accept: string | undefined; ver: string | undefined; body: unknown }>;
let statusBodies: Array<Record<string, string>>;
let openForBranch: unknown[] | "unset";
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
const HEAD2 = "0f0e0d0c0b0a09080706050403020100feedface";

const pr = (o: Record<string, unknown> = {}) => ({
  number: 307,
  title: "fix",
  body: "d",
  state: "open",
  head: { ref: "feat/x", sha: SHA },
  base: { ref: "main" },
  merge_commit_sha: null,
  merged_at: null,
  html_url: "https://github.com/o/r/pull/307",
  ...o,
});
const readBody = (req: IncomingMessage) => new Promise<unknown>((resolve) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => resolve(b ? JSON.parse(b) : null));
});
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** 已关闭 PR 列表（按页号给内容）；默认两页，第二页比测试用的起点旧；undefined = 假服务回 404 */
let closedPages: Record<string, unknown[]> | undefined;
const defaultClosed = () => ({
  "1": [pr({ number: 9, merged_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z" }), pr({ number: 8, merged_at: null, state: "closed", updated_at: "2026-11-19T00:00:00Z" })],
  "2": [pr({ number: 3, merged_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" })],
});

beforeAll(async () => {
  gh = createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    const auth = req.headers.authorization;
    const json = (code: number, v: unknown, h: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...h });
      res.end(JSON.stringify(v));
    };
    void readBody(req).then((body) => {
      hits.push({ m: req.method!, p: u.pathname, q: u.search, auth, accept: req.headers.accept as string | undefined, ver: req.headers["x-github-api-version"] as string | undefined, body });
      if (u.pathname === "/rate") {
        res.writeHead(403, { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" });
        return res.end(JSON.stringify({ message: "API rate limit exceeded" }));
      }
      if (auth !== "Bearer tok" && auth !== "Bearer tok-from-file" && auth !== "Bearer from-gh") return json(401, { message: "Bad credentials" });
      const p = u.pathname;
      // issue：PR 号也从这个接口返回（带 pull_request）
      if (p === `${R}/issues/104` && req.method === "GET") return json(200, { number: 104, title: "时移事件", body: "原文", state: "open", labels: [{ name: "player" }, { name: "bug" }], html_url: "https://github.com/o/r/issues/104", milestone: { title: "v1" }, assignees: [{ login: "dev-a" }] });
      if (p === `${R}/issues/307` && req.method === "GET") return json(200, { number: 307, title: "a pr", body: "", state: "open", pull_request: { url: "x" }, labels: [] });
      if (p === `${R}/issues/999`) return json(404, { message: "Not Found" });
      if (p === `${R}/issues` && req.method === "POST") return json(201, { number: 200, ...(body as object), state: "open", html_url: "https://github.com/o/r/issues/200", labels: ((body as { labels?: string[] }).labels ?? []).map((name) => ({ name })) });
      if (p === `${R}/labels`) return json(200, [{ name: "gix" }, { name: "bug" }]);
      if (p === `${R}/issues/104/comments` && req.method === "POST") return json(201, { id: 900, body: (body as { body: string }).body });
      if (p === `${R}/issues/comments/900` && req.method === "PATCH") return json(200, { id: 900, body: (body as { body: string }).body });
      if (p === `${R}/issues/comments/901`) return json(404, { message: "Not Found" });
      // PR
      if (p === `${R}/pulls/307` && req.method === "GET") return json(200, pr({ changed_files: 3, additions: 10, deletions: 4, mergeable: false, mergeable_state: "dirty" }));
      if (p === `${R}/pulls/308` && req.method === "GET") return json(200, pr({ number: 308, mergeable: null }));
      if (p === `${R}/pulls/309` && req.method === "GET") return json(200, pr({ number: 309, mergeable: true, mergeable_state: "clean" }));
      if (p === `${R}/pulls` && req.method === "GET" && u.searchParams.get("state") === "open") return json(200, openForBranch === "unset" ? [] : openForBranch);
      if (p === `${R}/pulls` && req.method === "POST") return json(201, pr((body as Record<string, unknown> | null) ?? {}));
      // 近期已合入：已关闭的 PR 列表（按页号），除最后一页外带 Link next
      if (p === `${R}/pulls` && req.method === "GET" && u.searchParams.get("state") === "closed") {
        if (closedPages === undefined) return json(404, { message: "Not Found" });
        const page = u.searchParams.get("page") ?? "1";
        const rows = closedPages[page] ?? [];
        const more = closedPages[String(Number(page) + 1)] !== undefined;
        return json(200, rows, more ? { link: `<http://x${R}/pulls?state=closed&page=${Number(page) + 1}&per_page=100>; rel="next"` } : {});
      }
      // 列表项缺 merged_at 时的详情回读
      if (p === `${R}/pulls/7` && req.method === "GET") return json(200, pr({ number: 7, merged_at: "2026-11-21T00:00:00Z", updated_at: "2026-11-21T00:00:00Z" }));
      if (p === `${R}/issues/307/comments` && req.method === "GET") return json(200, [{ id: 1, body: "old" }, { id: 2, body: "new" }]);
      if (p === `${R}/issues/307/comments` && req.method === "POST") return json(201, { id: 700, body: (body as { body: string }).body });
      if (p === `${R}/pulls/307/files`) {
        if (u.searchParams.get("page") === "2") return json(200, [{ filename: "c.md", additions: 1, deletions: 0 }]);
        return json(200, [{ filename: "b.ts", previous_filename: "a.ts", additions: 3, deletions: 2 }], { link: `<http://x${R}/pulls/307/files?page=2&per_page=100>; rel="next"` });
      }
      if (p === `${R}/pulls/404/files`) return json(404, { message: "Not Found" });
      if (p === `${R}/branches/main`) return json(200, { name: "main", commit: { sha: HEAD2.toUpperCase() } });
      if (p === `${R}/branches/${encodeURIComponent("release/0.0.1")}`) return json(200, { commit: { sha: HEAD2 } });
      if (p.startsWith(`${R}/statuses/`)) {
        statusBodies.push(body as Record<string, string>);
        if (p.endsWith("/deadbeef")) return json(404, { message: "Not Found" });
        return json(201, { id: 1, ...(body as object) });
      }
      // 仓库
      if (p === `${R}/contents/src/a.ts`) return json(200, { type: "file", sha: "blob1", size: 5, encoding: "base64", content: Buffer.from("hello").toString("base64") });
      if (p === `${R}/contents/big.bin`) {
        if ((req.headers.accept ?? "").includes("raw")) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          return res.end(Buffer.from("big-bytes"));
        }
        return json(200, { type: "file", sha: "blob2", size: 2 * 1024 * 1024, encoding: "none", content: "" });
      }
      if (p === `${R}/contents/src`) return json(200, [{ type: "file", name: "x" }]);
      if (p === `${R}/commits/${SHA}`) return json(200, { sha: SHA, commit: { message: "标题\n\n正文", author: { name: "dev-a", date: "2026-11-01T00:00:00Z" } }, parents: [{ sha: HEAD2 }] });
      if (p === `${R}/commits/${SHA}/pulls`) return json(200, [pr({ state: "closed", merged_at: "2026-11-02T00:00:00Z" })]);
      return json(404, { message: `假 GitHub 没有这个路由：${req.method} ${p}` });
    });
  });
  await new Promise<void>((ok) => gh.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(gh.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((ok) => gh.close(() => ok()));
});

beforeEach(() => {
  hits = [];
  statusBodies = [];
  openForBranch = "unset";
  closedPages = defaultClosed();
});

const mk = (o: Partial<ConstructorParameters<typeof GitHubHttp>[0]> = {}) => new GitHubHttp({ baseUrl: base, token: "tok", ...o });
const PATH = "o/r";

describe("GitHub 适配器：请求头、令牌与错误", () => {
  it("带 Bearer 令牌、API 版本头和 JSON Accept；owner/repo 各自编码", async () => {
    const i = await mk().getIssue(PATH, 104);
    expect(i).toEqual({ iid: 104, title: "时移事件", description: "原文", state: "opened", labels: ["player", "bug"], web_url: "https://github.com/o/r/issues/104", milestone: "v1", assignees: ["dev-a"] });
    expect(hits[0]).toMatchObject({ m: "GET", p: `${R}/issues/104`, auth: "Bearer tok", ver: "2022-11-28" });
    expect(hits[0]!.accept).toContain("application/vnd.github+json");
  });

  it("没令牌：config 没给、也没有 gh 登录态 → PortError 说清怎么配", async () => {
    const g = new GitHubHttp({ baseUrl: base, resolveToken: async () => "" });
    await expect(g.getIssue(PATH, 104)).rejects.toThrow(/取不到 GitHub 令牌.*github\.tokenFile/s);
    expect(hits).toHaveLength(0);
  });

  it("令牌从 tokenFile 读（trim）；文件不存在直接报", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gh-tok-"));
    const f = path.join(dir, "github.token");
    writeFileSync(f, " tok-from-file \n", { mode: 0o600 });
    await mk({ token: undefined as unknown as string, tokenFile: f }).getIssue(PATH, 104);
    expect(hits[0]!.auth).toBe("Bearer tok-from-file");
    await expect(mk({ token: undefined as unknown as string, tokenFile: path.join(dir, "nope") }).getIssue(PATH, 104)).rejects.toThrow(/令牌文件不存在/);
  });

  it("兜底取令牌的方式可以注入（gh auth token）", async () => {
    await mk({ token: undefined as unknown as string, resolveToken: async () => "from-gh" }).getIssue(PATH, 104);
    expect(hits[0]!.auth).toBe("Bearer from-gh");
  });

  it("项目路径不是 owner/repo → PortError，不发请求", async () => {
    await expect(mk().getIssue("onlyone", 1)).rejects.toThrow(/owner\/repo/);
    expect(hits).toHaveLength(0);
  });

  it("401 → PortError 带 GitHub 的说明；限流 → 带恢复时间", async () => {
    await expect(mk({ token: "bad" }).getIssue(PATH, 104)).rejects.toThrow(/→ 401：Bad credentials/);
    expect(githubErrorMessage(403, JSON.stringify({ message: "API rate limit exceeded" }), new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" }))).toBe("触发 GitHub 速率限制（2030-03-17T17:46:40.000Z 恢复）");
    expect(githubErrorMessage(422, JSON.stringify({ message: "Validation Failed", errors: [{ message: "No commits between" }] }), new Headers())).toBe("Validation Failed；No commits between");
    expect(githubErrorMessage(500, "<html>oops</html>", new Headers())).toBe("<html>oops</html>");
  });

  it("API 根地址：github.com 用 api.github.com，企业版用 <host>/api/v3", () => {
    expect((mk() as unknown as { base: string }).base).toBe(base);
    const g = new GitHubHttp({ token: "t" });
    const e = new GitHubHttp({ token: "t", host: "github.example.com" });
    expect((g as unknown as { base: string }).base).toBe("https://api.github.com");
    expect((e as unknown as { base: string }).base).toBe("https://github.example.com/api/v3");
  });
});

describe("GitHub 适配器：issue", () => {
  it("issue 接口对 PR 号也返回数据：带 pull_request 的当「不是 issue」", async () => {
    expect(await mk().getIssue(PATH, 307)).toBeNull();
  });

  it("没有的 issue 返回 null", async () => {
    expect(await mk().getIssue(PATH, 999)).toBeNull();
  });

  it("建 issue 只带仓库里已有的标签（GitHub 不自动建标签）", async () => {
    const i = await mk().createIssue(PATH, { title: "t", description: "d", labels: ["gix", "nope", "bug"] });
    expect(i).toMatchObject({ iid: 200, title: "t", description: "d", state: "opened", labels: ["gix", "bug"] });
    expect(hits.map((h) => `${h.m} ${h.p}`)).toEqual(["GET /repos/o/r/labels", "POST /repos/o/r/issues"]);
    expect(hits[1]!.body).toEqual({ title: "t", body: "d", labels: ["gix", "bug"] });
  });

  it("不给标签时不问标签列表", async () => {
    await mk().createIssue(PATH, { title: "t", description: "d" });
    expect(hits.map((h) => `${h.m} ${h.p}`)).toEqual(["POST /repos/o/r/issues"]);
  });

  it("issue 评论：写、改；改不存在的评论返回 null", async () => {
    const g = mk();
    expect(await g.addIssueNote(PATH, 104, "**GIX 任务页**")).toEqual({ id: 900, body: "**GIX 任务页**" });
    expect(hits[0]).toMatchObject({ m: "POST", p: `${R}/issues/104/comments`, body: { body: "**GIX 任务页**" } });
    expect(await g.updateIssueNote(PATH, 104, 900, "新")).toEqual({ id: 900, body: "新" });
    expect(hits[1]).toMatchObject({ m: "PATCH", p: `${R}/issues/comments/900` });
    expect(await g.updateIssueNote(PATH, 104, 901, "新")).toBeNull();
  });
});

describe("GitHub 适配器：合入请求（PR）", () => {
  it("PR 详情映射：号、分支、头提交、地址", async () => {
    expect(await mk().getMr(PATH, 307)).toEqual({
      iid: 307, title: "fix", description: "d", state: "opened", source_branch: "feat/x", target_branch: "main", sha: SHA, merge_commit_sha: null, merged_at: null, web_url: "https://github.com/o/r/pull/307",
    });
  });

  it("建 PR：这个分支上已有开着的 PR 就不建，报出几号", async () => {
    openForBranch = [pr({ number: 300 })];
    await expect(mk().createMr(PATH, { source_branch: "feat/x", target_branch: "main", title: "t", description: "d" })).rejects.toThrow(/已经有开着的合入请求 #300/);
    expect(hits.map((h) => `${h.m} ${h.p}${h.q}`)).toEqual(["GET /repos/o/r/pulls?state=open&head=o%3Afeat%2Fx&per_page=1"]);
  });

  it("建 PR：head / base / 标题 / 描述", async () => {
    const m = await mk().createMr(PATH, { source_branch: "feat/x", target_branch: "main", title: "t", description: "d" });
    expect(m.iid).toBe(307);
    expect(hits[1]).toMatchObject({ m: "POST", p: `${R}/pulls`, body: { head: "feat/x", base: "main", title: "t", body: "d" } });
  });

  it("PR 顶层评论走 issue comments；列表新在前", async () => {
    const g = mk();
    await g.addMrNote(PATH, 307, "n");
    expect(hits[0]).toMatchObject({ m: "POST", p: `${R}/issues/307/comments` });
    await g.updateMrNote(PATH, 307, 900, "u");
    expect(hits[1]).toMatchObject({ m: "PATCH", p: `${R}/issues/comments/900` });
    expect(await g.listMrNotes(PATH, 307)).toEqual([{ id: 2, body: "new" }, { id: 1, body: "old" }]);
  });

  it("改动文件分页取全：新旧路径并集", async () => {
    const g = mk();
    expect(await g.getMrChanges(PATH, 307)).toEqual(["b.ts", "a.ts", "c.md"]);
    expect(hits.map((h) => h.q)).toEqual(["?per_page=100", "?page=2&per_page=100"]);
    expect(await g.getMrFileStats(PATH, 307)).toEqual([
      { path: "b.ts", added: 3, removed: 2 },
      { path: "c.md", added: 1, removed: 0 },
    ]);
    expect(await g.getMrChanges(PATH, 404)).toBeNull();
  });

  it("改动规模取 PR 详情自带的数", async () => {
    expect(await mk().getMrDiffStat(PATH, 307)).toEqual({ files: 3, lines: 14 });
  });

  it("能不能干净合入：mergeable null → checking，false → conflict，true → clean；目标分支头取分支接口", async () => {
    const g = mk();
    expect(await g.getMrMergeability(PATH, 308)).toMatchObject({ state: "checking", target_branch: "main", target_sha: HEAD2, files: [] });
    expect(await g.getMrMergeability(PATH, 307)).toMatchObject({ state: "conflict", detail: "dirty" });
    expect(await g.getMrMergeability(PATH, 309)).toMatchObject({ state: "clean", detail: "clean" });
  });

  it("分支头提交：小写；带斜杠的分支名编码进路径", async () => {
    expect(await mk().getBranchHead(PATH, "main")).toBe(HEAD2);
    expect(await mk().getBranchHead(PATH, "release/0.0.1")).toBe(HEAD2);
    expect(hits[1]!.p).toBe(`${R}/branches/release%2F0.0.1`);
  });

  it("近期已合入：按起点过滤、没合入的不算、倒序；碰到比起点旧的那页就不再翻", async () => {
    const out = await mk().listMergedMrs(PATH, { since: "2026-11-01T00:00:00Z" });
    expect(out.map((m) => m.iid)).toEqual([9]);
    expect(hits).toHaveLength(2);
    expect(hits[0]!.q).toContain("state=closed");
    expect(hits[0]!.q).toContain("sort=updated");
  });

  it("近期已合入：列表项不带 merged_at 时再取一次详情", async () => {
    const noField = pr({ number: 7, updated_at: "2026-11-21T00:00:00Z" });
    delete (noField as { merged_at?: unknown }).merged_at;
    closedPages = { "1": [noField] };
    const out = await mk().listMergedMrs(PATH, { since: "2026-11-01T00:00:00Z" });
    expect(out.map((m) => [m.iid, m.merged_at])).toEqual([[7, "2026-11-21T00:00:00Z"]]);
    expect(hits.map((h) => `${h.m} ${h.p}`)).toEqual(["GET /repos/o/r/pulls", "GET /repos/o/r/pulls/7"]);
  });

  it("近期已合入：哪一页没取到就抛 PortError，不把「没读全」当「没有新合入」", async () => {
    closedPages = undefined; // 假服务对这一页回 404
    await expect(mk().listMergedMrs(PATH, { since: "2026-11-01T00:00:00Z" })).rejects.toThrow(PortError);
    await expect(mk().listMergedMrs(PATH, { since: "不是时间" })).rejects.toThrow(/起点时间不是合法时间/);
  });

  it("提交反查 PR：开着和已合入的都要", async () => {
    const viaCommit = await mk().listMrsForCommit(PATH, SHA);
    expect(viaCommit[0]).toMatchObject({ iid: 307, state: "merged", merged_at: "2026-11-02T00:00:00Z" });
    expect(hits[0]!.q).toContain("state=all");
  });
});

describe("GitHub 适配器：提交状态、仓库", () => {
  it("提交状态：state 映射、context、描述；404 抛 PortError 不当已写", async () => {
    const g = mk();
    await g.setCommitStatus(PATH, SHA, { name: "gix/gate", state: "failed", description: "GIX 门：还不能合", target_url: "http://127.0.0.1:7331/ui" });
    await g.setCommitStatus(PATH, SHA, { name: "gix/gate", state: "running", description: "p" });
    expect(hits[0]).toMatchObject({ m: "POST", p: `${R}/statuses/${SHA}` });
    expect(statusBodies[0]).toEqual({ state: "failure", context: "gix/gate", description: "GIX 门：还不能合", target_url: "http://127.0.0.1:7331/ui" });
    expect(statusBodies[1]).toMatchObject({ state: "pending" });
    await expect(g.setCommitStatus(PATH, "deadbeef", { name: "gix/gate", state: "success", description: "ok" })).rejects.toThrow(PortError);
  });

  it("state 映射：GitHub 只认 error / failure / pending / success", () => {
    expect(["pending", "running", "success", "failed", "canceled"].map((s) => githubStatusState(s as never))).toEqual(["pending", "pending", "success", "failure", "error"]);
  });

  it("描述超长截到 140，末尾的门判标记原样保留", () => {
    const long = `GIX 门：还不能合，缺 12 项：${"检查项 C1、".repeat(40)}`;
    const d = fitStatusDescription(long);
    expect(d.length).toBeLessThanOrEqual(140);
    expect(d.endsWith("…")).toBe(true);
    expect(fitStatusDescription("短")).toBe("短");
    const mark = "[gix mr=307 pipeline=- tested=-]";
    const withMark = fitStatusDescription(`${long} ${mark}`);
    expect(withMark.length).toBeLessThanOrEqual(140);
    expect(withMark.endsWith(mark)).toBe(true);
  });

  it("文件元信息：小文件用 contents 的 base64 算 sha256；大文件改用 raw 媒体类型", async () => {
    const g = mk();
    const small = await g.getFileMeta(PATH, "src/a.ts", SHA);
    expect(small).toEqual({ file_path: "src/a.ts", content_sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824", blob_id: "blob1" });
    expect(hits[0]).toMatchObject({ p: `${R}/contents/src/a.ts`, q: `?ref=${SHA}` });
    hits = [];
    const big = await g.getFileMeta(PATH, "big.bin", SHA);
    expect(big).toEqual({ file_path: "big.bin", content_sha256: sha256("big-bytes"), blob_id: "blob2" });
    expect(hits.map((h) => `${h.accept}`)).toEqual(["application/vnd.github+json", "application/vnd.github.raw+json"]);
    // 目录不是文件
    expect(await g.getFileMeta(PATH, "src", SHA)).toBeNull();
  });

  it("提交详情：标题取首行、父提交、作者", async () => {
    expect(await mk().getCommit(PATH, SHA)).toEqual({ id: SHA, short_id: SHA.slice(0, 7), title: "标题", message: "标题\n\n正文", parent_ids: [HEAD2], author_name: "dev-a", authored_date: "2026-11-01T00:00:00Z" });
  });

  it("REST 没有 blame：明确报错，不返回空", async () => {
    await expect(mk().blame(PATH, "a.ts", SHA)).rejects.toThrow(/不支持在线 blame.*登记本机仓库/s);
  });

  it("CI 本期没接：流水线相关一律为空", async () => {
    const g = mk();
    expect(await g.listPipelines(PATH, {})).toEqual([]);
    expect(await g.listMrPipelines(PATH, 307)).toEqual([]);
    expect(await g.listPipelineJobs(PATH, 1)).toEqual([]);
    expect(await g.listPipelineBridges(PATH, 1)).toEqual([]);
    expect(await g.getJob(PATH, 1)).toBeNull();
    expect(await g.getPipelineTestReport(PATH, 1)).toBeNull();
    expect(await g.getJobArtifactFile(PATH, 1, "junit.xml")).toBeNull();
    expect(hits).toHaveLength(0);
  });
});
