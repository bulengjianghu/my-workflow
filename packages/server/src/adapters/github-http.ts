import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import {
  PortError,
  type GitLabPort,
  type GlBlameRange,
  type GlBridge,
  type GlCommit,
  type GlCommitState,
  type GlCommitStatusInput,
  type GlFileMeta,
  type GlIssue,
  type GlJob,
  type GlMr,
  type GlNote,
  type GlPipeline,
  type GlTestReport,
  type MrFileStat,
  type MrMergeability,
} from "@gix3/core";
import { nextPageQuery } from "./gitlab-http.ts";

/**
 * GitHub 托管端（决策 GH-D1…GH-D6）：实现 GitLabPort（名字沿用，三种托管端共用的接口），Node 内置 fetch 调 GitHub REST。
 * - projectPath 是 owner/repo（project.gitlab_path）；
 * - iid / mr_iid 是 issue / PR 的 number（GitHub 上两者共用一个编号段）；
 * - issue 评论、PR 顶层评论都是 issue comments；PR 的行级评论（review comments）不碰；
 * - 提交状态走 statuses 接口（context = gix/gate）；没有 CI 取证（GH-D3）：流水线相关方法返回空；
 * - REST 没有 blame：不做远端 blame，明确报错让人登记本机仓库（溯源已冻结，本机仓库优先）。
 * 令牌：config.yaml 的 github.token，或 github.tokenFile 指向的文件（0600）；都没有才试 `gh auth token`（本机装了 gh 并登录才有用）。
 * 查不到返回 null，不抛；网络 / 权限 / 限流错抛 PortError（提示写进消息）。
 * 按官方文档写成，只用本地假服务测过（同 GitLab 适配器的 M-5），装好后的连通检查见 docs/决策.md GH-D8。
 */

const run = promisify(execFile);
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Q = Record<string, string | number | undefined>;

const TOKEN_HINT = "在 ~/.gix3/config.yaml 写 github.token，或 github.tokenFile 指向一个 0600 的令牌文件（如 ~/.gix3/github.token）；令牌要对项目的仓库有读写 issue、PR、提交状态的权限";

/**
 * 提交状态 description 的保守上限。GitHub 文档没写数值上限；取一个各处都安全的长度，
 * 超了截前面的文字，末尾若有门判身份标记（`[gix mr=… ]`）原样保留。
 */
export const GITHUB_STATUS_DESCRIPTION_MAX = 140;

export function fitStatusDescription(d: string, max = GITHUB_STATUS_DESCRIPTION_MAX): string {
  if (d.length <= max) return d;
  const mark = /\s*\[gix [^\]]*\]$/.exec(d)?.[0] ?? "";
  return `${d.slice(0, Math.max(max - mark.length - 1, 1)).trimEnd()}…${mark}`;
}

/** GlCommitState → GitHub statuses 的 state（只认 error / failure / pending / success） */
export const githubStatusState = (s: GlCommitState): "error" | "failure" | "pending" | "success" =>
  s === "success" ? "success" : s === "failed" ? "failure" : s === "pending" || s === "running" ? "pending" : "error";

/** GitHub 错误响应 → 一句话（限流带恢复时间） */
export function githubErrorMessage(status: number, body: string, headers: Headers): string {
  let message = "";
  try {
    const j = JSON.parse(body) as { message?: string; errors?: Array<{ message?: string }> };
    message = [j.message, ...(j.errors ?? []).map((e) => e.message ?? "")].filter(Boolean).join("；");
  } catch {
    message = body.slice(0, 200);
  }
  if ((status === 403 || status === 429) && headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(headers.get("x-ratelimit-reset"));
    const at = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : "稍后";
    return `触发 GitHub 速率限制（${at} 恢复）`;
  }
  return message || `HTTP ${status}`;
}

export interface GitHubHttpOptions {
  /** GitHub 网站 host；默认 github.com，企业版写自己的域名 */
  host?: string;
  /** API 根地址，默认 https://api.github.com（企业版 https://<host>/api/v3）；测试指向本地假服务 */
  baseUrl?: string;
  token?: string;
  /** 令牌文件（0600），和 token 二选一 */
  tokenFile?: string;
  timeoutMs?: number;
  /** 最后的兜底取令牌方式：默认 `gh auth token` */
  resolveToken?: () => Promise<string>;
}

const num = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Number(v) : null);

export class GitHubHttp implements GitLabPort {
  private readonly base: string;
  private readonly host: string;
  private token: string | null;
  private readonly timeoutMs: number;
  private readonly tokenFile: string | null;
  private readonly resolveToken: () => Promise<string>;

  constructor(o: GitHubHttpOptions = {}) {
    this.host = o.host ?? "github.com";
    this.base = (o.baseUrl ?? (this.host === "github.com" ? "https://api.github.com" : `https://${this.host}/api/v3`)).replace(/\/+$/, "");
    this.token = o.token ?? null;
    this.tokenFile = o.tokenFile ?? null;
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.resolveToken =
      o.resolveToken ??
      (async () => {
        const env = { ...process.env, ...(this.host === "github.com" ? {} : { GH_HOST: this.host }) };
        try {
          const { stdout } = await run("gh", ["auth", "token"], { timeout: 10_000, env, cwd: homedir() });
          return stdout.trim();
        } catch {
          return ""; // 没装 gh / 没登录：当没有，由 auth() 统一说清楚怎么配
        }
      });
  }

  private async auth(): Promise<string> {
    if (this.token) return this.token;
    if (this.tokenFile) {
      if (!existsSync(this.tokenFile)) throw new PortError("github", `GitHub 令牌文件不存在：${this.tokenFile}`);
      this.token = readFileSync(this.tokenFile, "utf8").trim();
      if (!this.token) throw new PortError("github", `GitHub 令牌文件是空的：${this.tokenFile}`);
    } else {
      try {
        this.token = await this.resolveToken();
      } catch (e) {
        throw new PortError("github", `取不到 GitHub 令牌：${(e as Error).message}`);
      }
      if (!this.token) throw new PortError("github", `取不到 GitHub 令牌：config.yaml 没写 github.token / github.tokenFile，本机也没有可用的 gh 登录态。${TOKEN_HINT}`);
    }
    return this.token;
  }

  /** owner/repo → 路径段（各自编码） */
  private repo(projectPath: string): string {
    const [owner, repo] = projectPath.split("/");
    if (!owner || !repo) throw new PortError("github", `GitHub 项目路径要写成 owner/repo，现在是「${projectPath}」`);
    return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }
  private file(filePath: string): string {
    return filePath.split("/").map(encodeURIComponent).join("/");
  }

  /** 发请求；strict=false 时 404 返回 null，其他非 2xx 抛 PortError */
  private async req(method: string, path: string, opts: { query?: Q; body?: unknown; raw?: boolean; strict?: boolean; accept?: string } = {}): Promise<{ data: unknown; headers: Headers } | null> {
    const url = new URL(`${this.base}${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${await this.auth()}`,
          accept: opts.accept ?? (opts.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json"),
          "x-github-api-version": "2022-11-28",
          ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // 取不到令牌不是「连不上」：原样抛
      if (e instanceof PortError) throw e;
      throw new PortError("github", `连不上 ${url.host}（环境异常）：${(e as Error).message}`, { cause: e });
    }
    if (res.status === 404 && !opts.strict) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new PortError("github", `${method} ${decodeURIComponent(path)} → ${res.status}：${githubErrorMessage(res.status, text, res.headers)}`);
    }
    if (res.status === 204) return { data: null, headers: res.headers };
    if (opts.raw) return { data: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    return { data: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null, headers: res.headers };
  }

  private async get<T>(path: string, query?: Q, opts: { accept?: string } = {}): Promise<T | null> {
    return ((await this.req("GET", path, { query, ...opts }))?.data ?? null) as T | null;
  }

  /**
   * 分页取全（Link rel="next"，和 GitLabHttp 共用 nextPageQuery），每页 100，最多 maxPages 页。
   * 第一页 404：nullOnNotFound → null（「没有这个对象」），否则 → 空列表。
   * 后面的页 404：返回已取到的部分。
   * strict：任一页 404、返回的不是列表、页数用完还有下一页都抛 PortError（不把「没读全」当「没有」，同 GitLab 适配器）。
   */
  private async getAll<T>(path: string, query: Q = {}, o: { maxPages?: number; strict?: boolean; nullOnNotFound?: boolean } = {}): Promise<T[] | null> {
    const maxPages = o.maxPages ?? 20;
    const out: T[] = [];
    let q: Q | null = { ...query, per_page: 100 };
    for (let i = 0; q && i < maxPages; i++) {
      // 第一页允许「没有这个对象」（nullOnNotFound）：404 不算读失败
      const firstNullable = !!o.nullOnNotFound && i === 0;
      const strict = !!o.strict && !firstNullable;
      const r = await this.req("GET", path, { query: q, strict });
      if (!r) {
        if (strict) throw new PortError("github", `GET ${decodeURIComponent(path)} → 404（仓库不存在或令牌无权读取），不当作「没有」`);
        return firstNullable ? null : out;
      }
      if (!Array.isArray(r.data)) {
        if (strict) throw new PortError("github", `GET ${decodeURIComponent(path)} 第 ${i + 1} 页返回的不是列表，不按部分结果判`);
        break;
      }
      out.push(...(r.data as T[]));
      q = nextPageQuery(r.headers, query);
    }
    if (o.strict && q) throw new PortError("github", `GET ${decodeURIComponent(path)} 超过 ${maxPages} 页（每页 100 条）还没取完，不按部分结果判`);
    return out;
  }

  /* ── 映射 ── */
  private issue = (i: J): GlIssue => ({
    iid: i.number,
    title: i.title ?? "",
    description: i.body ?? "",
    state: i.state === "closed" ? "closed" : "opened",
    labels: Array.isArray(i.labels) ? i.labels.map((l: J | string) => (typeof l === "string" ? l : l?.name)).filter(Boolean) : [],
    web_url: i.html_url ?? "",
    milestone: i.milestone?.title ?? null,
    assignees: Array.isArray(i.assignees) ? i.assignees.map((a: J) => a.login).filter(Boolean) : [],
  });
  private mr = (m: J): GlMr => ({
    iid: m.number,
    title: m.title ?? "",
    description: m.body ?? "",
    state: m.merged_at || m.merged === true ? "merged" : m.state === "closed" ? "closed" : "opened",
    source_branch: m.head?.ref ?? "",
    target_branch: m.base?.ref ?? "",
    sha: m.head?.sha ?? "",
    merge_commit_sha: m.merge_commit_sha ?? null,
    merged_at: m.merged_at ?? null,
    web_url: m.html_url ?? "",
  });
  private note = (n: J): GlNote => ({ id: n.id, body: n.body ?? "" });
  private commit = (c: J): GlCommit => ({
    id: c.sha,
    short_id: String(c.sha ?? "").slice(0, 7),
    title: String(c.commit?.message ?? "").split("\n")[0] ?? "",
    message: c.commit?.message ?? "",
    parent_ids: Array.isArray(c.parents) ? c.parents.map((p: J) => p.sha) : [],
    author_name: c.commit?.author?.name ?? "",
    authored_date: c.commit?.author?.date ?? "",
  });

  /** 建东西时 GitHub 不会自动建标签：只带仓库里已有的，免得整个请求 422 */
  private async knownLabels(projectPath: string, labels?: string[]): Promise<string[]> {
    if (!labels?.length) return [];
    const have = new Set(((await this.getAll<J>(`/repos/${this.repo(projectPath)}/labels`)) ?? []).map((l) => l.name));
    return labels.filter((l) => have.has(l));
  }

  /* ── issue ── */
  async createIssue(projectPath: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue> {
    const labels = await this.knownLabels(projectPath, input.labels);
    const r = await this.req("POST", `/repos/${this.repo(projectPath)}/issues`, { body: { title: input.title, body: input.description, ...(labels.length ? { labels } : {}) }, strict: true });
    return this.issue(r!.data as J);
  }
  /** issue 接口对 PR 号也返回数据（靠 pull_request 字段分辨）：是 PR 就当「不是 issue」 */
  async getIssue(projectPath: string, iid: number): Promise<GlIssue | null> {
    const i = await this.get<J>(`/repos/${this.repo(projectPath)}/issues/${iid}`);
    return i && !i.pull_request ? this.issue(i) : null;
  }
  async addIssueNote(projectPath: string, iid: number, body: string): Promise<GlNote> {
    const r = await this.req("POST", `/repos/${this.repo(projectPath)}/issues/${iid}/comments`, { body: { body }, strict: true });
    return this.note(r!.data as J);
  }
  async updateIssueNote(projectPath: string, _iid: number, noteId: number, body: string): Promise<GlNote | null> {
    const r = await this.req("PATCH", `/repos/${this.repo(projectPath)}/issues/comments/${noteId}`, { body: { body } });
    return r ? this.note(r.data as J) : null;
  }

  /* ── 合入请求（PR） ── */
  /**
   * 建 PR（GH-D2，mr_open 用）。这个分支上已经有开着的 PR 时抛 PortError（先查一次，给得出是几号；
   * 并发下漏过去的由 GitHub 的 422 兜住）。
   */
  async createMr(projectPath: string, input: { source_branch: string; target_branch: string; title: string; description: string }): Promise<GlMr> {
    const repo = this.repo(projectPath);
    const [owner] = projectPath.split("/");
    const open = await this.get<J[]>(`/repos/${repo}/pulls`, { state: "open", head: `${owner}:${input.source_branch}`, per_page: 1 });
    if (open?.[0]) throw new PortError("github", `分支 ${input.source_branch} 上已经有开着的合入请求 #${open[0].number}`);
    const r = await this.req("POST", `/repos/${repo}/pulls`, { body: { head: input.source_branch, base: input.target_branch, title: input.title, body: input.description }, strict: true });
    return this.mr(r!.data as J);
  }
  async getMr(projectPath: string, iid: number): Promise<GlMr | null> {
    const m = await this.get<J>(`/repos/${this.repo(projectPath)}/pulls/${iid}`);
    return m ? this.mr(m) : null;
  }
  async addMrNote(projectPath: string, iid: number, body: string): Promise<GlNote> {
    const r = await this.req("POST", `/repos/${this.repo(projectPath)}/issues/${iid}/comments`, { body: { body }, strict: true });
    return this.note(r!.data as J);
  }
  /** 新在前 */
  async listMrNotes(projectPath: string, iid: number): Promise<GlNote[]> {
    return (((await this.getAll<J>(`/repos/${this.repo(projectPath)}/issues/${iid}/comments`, {}, { nullOnNotFound: true })) ?? []).map(this.note) as GlNote[]).reverse();
  }
  async updateMrNote(projectPath: string, _iid: number, noteId: number, body: string): Promise<GlNote | null> {
    const r = await this.req("PATCH", `/repos/${this.repo(projectPath)}/issues/comments/${noteId}`, { body: { body } });
    return r ? this.note(r.data as J) : null;
  }
  /** PR 的改动文件（分页取全；PR 不存在返回 null） */
  private mrFiles(projectPath: string, iid: number): Promise<J[] | null> {
    return this.getAll<J>(`/repos/${this.repo(projectPath)}/pulls/${iid}/files`, {}, { maxPages: 30, strict: true, nullOnNotFound: true });
  }
  /** 改动路径：新旧路径并集（改名 / 删除的旧路径也可能命中规则） */
  async getMrChanges(projectPath: string, iid: number): Promise<string[] | null> {
    const files = await this.mrFiles(projectPath, iid);
    return files ? [...new Set(files.flatMap((f) => [f.filename, f.previous_filename]).filter((x): x is string => typeof x === "string" && x.length > 0))] : null;
  }
  /** 改动规模：PR 详情自带的文件数和增删行数 */
  async getMrDiffStat(projectPath: string, iid: number): Promise<{ files: number; lines: number | null } | null> {
    const m = await this.get<J>(`/repos/${this.repo(projectPath)}/pulls/${iid}`);
    if (!m) return null;
    const added = num(m.additions);
    const removed = num(m.deletions);
    return { files: num(m.changed_files) ?? 0, lines: added === null || removed === null ? null : added + removed };
  }
  async getMrFileStats(projectPath: string, iid: number): Promise<MrFileStat[] | null> {
    const files = await this.mrFiles(projectPath, iid);
    return files?.map((f) => ({ path: String(f.filename ?? f.previous_filename ?? ""), added: num(f.additions), removed: num(f.deletions) })) ?? null;
  }
  /**
   * 能不能干净合进目标分支：PR 的 mergeable（null = GitHub 后台还在算 → checking；false = 有冲突）。
   * GitHub 不给冲突文件，files 留空；mergeable_state（clean / dirty / blocked …）原样放 detail 给人看。
   */
  async getMrMergeability(projectPath: string, iid: number): Promise<MrMergeability | null> {
    const m = await this.get<J>(`/repos/${this.repo(projectPath)}/pulls/${iid}`);
    if (!m) return null;
    const target_branch = m.base?.ref ?? "";
    const target_sha = await this.getBranchHead(projectPath, target_branch).catch(() => null);
    return {
      target_branch,
      target_sha,
      files: [],
      state: m.mergeable === null || m.mergeable === undefined ? "checking" : m.mergeable ? "clean" : "conflict",
      detail: m.mergeable_state ?? null,
    };
  }
  async getBranchHead(projectPath: string, branch: string): Promise<string | null> {
    const b = await this.get<J>(`/repos/${this.repo(projectPath)}/branches/${encodeURIComponent(branch)}`);
    const sha = b?.commit?.sha;
    return typeof sha === "string" ? sha.toLowerCase() : null;
  }
  /**
   * 近期已合入的 PR（绕过核对用）：pulls?state=closed 按 updated 倒序，碰到比起点还旧的就可以停；
   * 列表项没带 merged_at 的（文档说列表的 schema 不含合入字段）再取一次详情。起点一律按时间戳比。
   * 任何一页没取到、页数用完还没过起点都抛 PortError（不把「没读全」当「没有新合入」）。
   */
  async listMergedMrs(projectPath: string, opts: { since: string; targetBranch?: string }): Promise<GlMr[]> {
    const sinceMs = Date.parse(opts.since);
    if (Number.isNaN(sinceMs)) throw new PortError("github", `起点时间不是合法时间：${opts.since}`);
    const repo = this.repo(projectPath);
    const rows: J[] = [];
    const query: Q = { state: "closed", sort: "updated", direction: "desc", base: opts.targetBranch };
    let q: Q | null = { ...query };
    for (let i = 0; q && i < 20; i++) {
      const r = await this.req("GET", `/repos/${repo}/pulls`, { query: { ...q, per_page: 100 }, strict: true });
      if (!r || !Array.isArray(r.data)) throw new PortError("github", `GET /repos/${repo}/pulls 第 ${i + 1} 页没取到，不当作「没有新合入」`);
      rows.push(...(r.data as J[]));
      const oldest = (r.data as J[]).at(-1)?.updated_at;
      q = oldest && Date.parse(oldest) < sinceMs ? null : nextPageQuery(r.headers, query);
    }
    if (q) throw new PortError("github", `GET /repos/${repo}/pulls 超过 20 页（每页 100 条）还没过起点，不按部分结果判`);
    const out: GlMr[] = [];
    for (const row of rows) {
      const m = row.merged_at !== undefined ? row : await this.get<J>(`/repos/${repo}/pulls/${row.number}`);
      if (!m?.merged_at || Date.parse(m.merged_at) < sinceMs) continue;
      out.push(this.mr(m));
    }
    return out.sort((a, b) => Date.parse(b.merged_at!) - Date.parse(a.merged_at!));
  }

  /** 写提交状态（context = 名字）。404（仓库 / 提交不存在或令牌无权）与其他非 2xx 一律抛 PortError，不当已写 */
  async setCommitStatus(projectPath: string, sha: string, st: GlCommitStatusInput): Promise<void> {
    await this.req("POST", `/repos/${this.repo(projectPath)}/statuses/${encodeURIComponent(sha)}`, {
      body: { state: githubStatusState(st.state), context: st.name, description: fitStatusDescription(st.description), ...(st.target_url ? { target_url: st.target_url } : {}) },
      strict: true,
    });
  }

  /* ── 仓库 ── */
  /**
   * 某提交上某文件的元信息：contents 接口（≤1MB 带 base64 内容；更大的只有元信息，改用 raw 媒体类型取字节）。
   * content_sha256 = 文件字节的 sha256，和 GitLab 的 X-GitLab-Content-Sha256、本机回退算的是同一个口径。
   */
  async getFileMeta(projectPath: string, filePath: string, ref: string): Promise<GlFileMeta | null> {
    const path = `/repos/${this.repo(projectPath)}/contents/${this.file(filePath)}`;
    const meta = await this.get<J>(path, { ref });
    if (!meta || meta.type !== "file") return null;
    const bytes: Uint8Array | null = meta.content ? Buffer.from(meta.content, "base64") : ((await this.req("GET", path, { query: { ref }, raw: true }))?.data as Uint8Array | undefined) ?? null;
    if (!bytes) throw new PortError("github", `取不到 ${filePath}@${ref.slice(0, 8)} 的内容，算不了 content_sha256`);
    return { file_path: filePath, content_sha256: createHash("sha256").update(bytes).digest("hex"), blob_id: String(meta.sha ?? "") };
  }
  async getCommit(projectPath: string, sha: string): Promise<GlCommit | null> {
    const c = await this.get<J>(`/repos/${this.repo(projectPath)}/commits/${encodeURIComponent(sha)}`);
    return c ? this.commit(c) : null;
  }
  /** GitHub REST 没有 blame（只有 GraphQL 有）：不静默返回空，明确报错 */
  async blame(_projectPath: string, _file: string, _ref: string, _range?: { start: number; end: number }): Promise<GlBlameRange[]> {
    throw new PortError("github", "GitHub 托管不支持在线 blame（REST 接口没有）：请给项目登记本机仓库（gix3 project add … --repo …），溯源改用本机 git blame");
  }
  /** 提交关联的 PR（开着和已合入的都要，溯源用） */
  async listMrsForCommit(projectPath: string, sha: string): Promise<GlMr[]> {
    return (((await this.getAll<J>(`/repos/${this.repo(projectPath)}/commits/${encodeURIComponent(sha)}/pulls`, { state: "all" }, { nullOnNotFound: true })) ?? []) as J[]).map((m) => this.mr(m));
  }

  /* ── CI：本期没接（GH-D3）。没有 CI 的托管端业务层不靠 forgeHasCi 走到这里；接上 Actions 取证时改这几个 ── */
  async listPipelines(_projectPath: string, _opts: { sha?: string; ref?: string }): Promise<GlPipeline[]> {
    return [];
  }
  async listMrPipelines(_projectPath: string, _iid: number): Promise<GlPipeline[]> {
    return [];
  }
  async listPipelineJobs(_projectPath: string, _pipelineId: number): Promise<GlJob[]> {
    return [];
  }
  async listPipelineBridges(_projectPath: string, _pipelineId: number): Promise<GlBridge[]> {
    return [];
  }
  async getJob(_projectPath: string, _jobId: number): Promise<GlJob | null> {
    return null;
  }
  async getPipelineTestReport(_projectPath: string, _pipelineId: number): Promise<GlTestReport | null> {
    return null;
  }
  async getJobArtifactFile(_projectPath: string, _jobId: number, _artifactPath: string): Promise<Uint8Array | null> {
    return null;
  }
}
