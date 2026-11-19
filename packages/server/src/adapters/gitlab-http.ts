import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mergeabilityFromGitlab, PortError, type GitLabPort, type GlBlameRange, type GlBridge, type GlCommit, type GlCommitStatusInput, type GlFileMeta, type GlIssue, type GlJob, type GlMr, type GlNote, type GlPipeline, type GlTestReport } from "@gix3/core";

/**
 * GitLab 真实现（REST v4，fetch）。决策 M-5：gitlab.iptco.me 外网被 Cloudflare 403，
 * 本文件按官方文档 + 离线快照写成，只用本地假 HTTP 服务测过，**未实测 live**（docs/待办.md）。
 * - 只读 + 写 MR 备注 + 建 issue；不触发流水线。
 * - 返回 HTML 且含 Cloudflare → PortError「环境异常」。404 → null（流水线 / 作业 / 触发作业 / 已合入 MR 列表与写提交状态除外：404 或分页没取完抛 PortError）。
 * - Node 内置 fetch 不走 HTTP(S)_PROXY，直连即等价于 NO_PROXY=gitlab.iptco.me。
 */

const run = promisify(execFile);
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Q = Record<string, string | number | undefined>;

/**
 * 下一页的查询参数：`X-Next-Page` 或 `Link: <…>; rel="next"` 任一存在即有下一页（Codex 审核 r2 F1）。
 * 有 X-Next-Page 按页号翻；只有 Link 时用 Link 里那个 URL 的全部查询参数（兼容 keyset 分页的游标参数）。没有下一页返回 null。
 */
export function nextPageQuery(headers: Headers, query: Q): Q | null {
  const xnp = headers.get("x-next-page");
  if (xnp) return { ...query, per_page: 100, page: xnp };
  const link = headers.get("link");
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;(.*)$/.exec(part.trim());
    if (!m || !/\brel\s*=\s*"?next"?/i.test(m[2]!)) continue;
    try {
      return Object.fromEntries(new URL(m[1]!, "http://x").searchParams);
    } catch {
      return null;
    }
  }
  return null;
}

export interface GitLabHttpOptions {
  host: string;
  token?: string;
  /** 默认 https://<host>/api/v4（测试指向本地假服务） */
  baseUrl?: string;
  timeoutMs?: number;
  /** 取令牌：默认 `glab config get token --host <host>` */
  resolveToken?: () => Promise<string>;
}

export class GitLabHttp implements GitLabPort {
  private readonly base: string;
  private token: string | null;
  private readonly timeoutMs: number;
  private readonly resolveToken: () => Promise<string>;
  private readonly o: GitLabHttpOptions;

  constructor(o: GitLabHttpOptions) {
    this.o = o;
    this.base = (o.baseUrl ?? `https://${o.host}/api/v4`).replace(/\/+$/, "");
    this.token = o.token ?? null;
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.resolveToken =
      o.resolveToken ??
      (async () => {
        const env = { ...process.env, NO_PROXY: [process.env.NO_PROXY, o.host].filter(Boolean).join(","), no_proxy: [process.env.no_proxy, o.host].filter(Boolean).join(",") };
        const { stdout } = await run("glab", ["config", "get", "token", "--host", o.host], { timeout: 10_000, env });
        return stdout.trim();
      });
  }

  private async auth(): Promise<string> {
    if (!this.token) {
      try {
        this.token = await this.resolveToken();
      } catch (e) {
        throw new PortError("gitlab", `取不到 GitLab 令牌（glab config get token --host ${this.o.host}）：${(e as Error).message}`);
      }
      if (!this.token) throw new PortError("gitlab", `GitLab 令牌为空：在 config.yaml 写 gitlab.token，或先 glab auth login --hostname ${this.o.host}`);
    }
    return this.token;
  }

  private pid = (projectPath: string) => encodeURIComponent(projectPath);

  /** 发请求；404 返回 null；其他非 2xx 抛 PortError */
  private async req(method: string, path: string, opts: { query?: Record<string, string | number | undefined>; body?: unknown; raw?: boolean; head?: boolean } = {}): Promise<{ data: unknown; headers: Headers } | null> {
    const url = new URL(`${this.base}${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { "PRIVATE-TOKEN": await this.auth(), ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new PortError("gitlab", `连不上 ${url.host}（环境异常）：${(e as Error).message}`, { cause: e });
    }
    const ct = res.headers.get("content-type") ?? "";
    if (res.status === 404) return null;
    if (!opts.raw && !opts.head && ct.includes("text/html")) {
      const text = await res.text();
      if (/cloudflare|attention required/i.test(text)) throw new PortError("gitlab", `被 Cloudflare 拦截（${res.status}，环境异常）：切到内网 / 公司出口后再取`);
      throw new PortError("gitlab", `GitLab 返回 HTML（${res.status}）而不是 JSON：${text.slice(0, 120)}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new PortError("gitlab", `${method} ${path} → ${res.status}：${text.slice(0, 300)}`);
    }
    if (opts.head) return { data: null, headers: res.headers };
    if (opts.raw) return { data: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    return { data: res.status === 204 ? null : await res.json(), headers: res.headers };
  }

  private async get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T | null> {
    return ((await this.req("GET", path, { query }))?.data ?? null) as T | null;
  }

  /**
   * 分页取全（`X-Next-Page` 或 `Link rel="next"`，见 nextPageQuery），最多 maxPages 页。
   * strict（流水线 / 作业列表，合入门靠它们判流水线状态；已合入 MR 列表，绕过扫描靠它）：notFound → 任一页 404（含中途缺页）或返回的不是列表抛 PortError；
   * truncated → maxPages 页后还有下一页抛 PortError，
   * 不把「没读到 / 没读完」当成「没有」（Codex 审核 F1）；其余列表照旧 404 → 已取到的部分。
   */
  private async getAll<T>(path: string, query: Q = {}, maxPages = 20, strict: { notFound?: boolean; truncated?: boolean } = {}): Promise<T[]> {
    const out: T[] = [];
    let q: Q | null = { ...query, per_page: 100, page: 1 };
    for (let i = 0; q && i < maxPages; i++) {
      const r = await this.req("GET", path, { query: q });
      if (!r) {
        if (strict.notFound) throw new PortError("gitlab", `GET ${path} → 404（项目不存在或令牌无权读取），不当作「没有」`);
        q = null;
        break;
      }
      if (strict.notFound && !Array.isArray(r.data)) throw new PortError("gitlab", `GET ${path} 第 ${i + 1} 页返回的不是列表，不按部分结果判`);
      out.push(...((r.data as T[]) ?? []));
      q = nextPageQuery(r.headers, query);
    }
    if (strict.truncated && q) throw new PortError("gitlab", `GET ${path} 超过 ${maxPages} 页（每页 100 条）还没取完，不按部分结果判`);
    return out;
  }

  /* ── 映射 ── */
  private mr = (m: J): GlMr => ({
    iid: m.iid,
    title: m.title ?? "",
    description: m.description ?? "",
    state: m.state === "merged" ? "merged" : m.state === "closed" ? "closed" : "opened",
    source_branch: m.source_branch,
    target_branch: m.target_branch,
    sha: m.sha,
    merge_commit_sha: m.merge_commit_sha ?? null,
    merged_at: m.merged_at ?? null,
    web_url: m.web_url ?? "",
    ...(m.head_pipeline !== undefined ? { head_pipeline: m.head_pipeline ? this.pipeline(m.head_pipeline) : null } : {}),
  });
  private issue = (i: J): GlIssue => ({
    iid: i.iid,
    title: i.title,
    description: i.description ?? "",
    state: i.state === "closed" ? "closed" : "opened",
    labels: i.labels ?? [],
    web_url: i.web_url ?? "",
    milestone: i.milestone?.title ?? null,
    assignees: Array.isArray(i.assignees) ? i.assignees.map((a: J) => a.username).filter(Boolean) : [],
  });
  private pipeline = (p: J): GlPipeline => ({ id: p.id, sha: p.sha, ref: p.ref ?? "", status: p.status, web_url: p.web_url ?? "", created_at: p.created_at ?? "", yaml_errors: p.yaml_errors ?? null, source: p.source ?? null });
  private job = (j: J): GlJob => ({
    id: j.id,
    name: j.name,
    stage: j.stage ?? "",
    status: j.status,
    pipeline_id: j.pipeline?.id ?? j.pipeline_id,
    sha: j.commit?.id ?? j.pipeline?.sha ?? "",
    web_url: j.web_url ?? "",
    finished_at: j.finished_at ?? null,
    failure_reason: j.failure_reason ?? null,
    allow_failure: j.allow_failure === true,
  });
  private bridge = (b: J, pipelineId: number): GlBridge => ({
    ...this.job({ ...b, pipeline: b.pipeline ?? { id: pipelineId } }),
    downstream_pipeline: b.downstream_pipeline ? { id: b.downstream_pipeline.id, status: b.downstream_pipeline.status, web_url: b.downstream_pipeline.web_url ?? "" } : null,
  });
  private commit = (c: J): GlCommit => ({ id: c.id, short_id: c.short_id ?? String(c.id).slice(0, 8), title: c.title ?? "", message: c.message ?? "", parent_ids: c.parent_ids ?? [], author_name: c.author_name ?? "", authored_date: c.authored_date ?? "" });

  /* ── GitLabPort ── */
  async createIssue(projectPath: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue> {
    const r = await this.req("POST", `/projects/${this.pid(projectPath)}/issues`, { body: { title: input.title, description: input.description, labels: (input.labels ?? []).join(",") } });
    if (!r) throw new PortError("gitlab", `项目 ${projectPath} 不存在或无权限`);
    return this.issue(r.data as J);
  }
  async getIssue(projectPath: string, iid: number) {
    const i = await this.get<J>(`/projects/${this.pid(projectPath)}/issues/${iid}`);
    return i ? this.issue(i) : null;
  }
  async addIssueNote(projectPath: string, iid: number, body: string): Promise<GlNote> {
    const r = await this.req("POST", `/projects/${this.pid(projectPath)}/issues/${iid}/notes`, { body: { body } });
    if (!r) throw new PortError("gitlab", `issue #${iid} 不存在`);
    const n = r.data as J;
    return { id: n.id, body: n.body };
  }
  async updateIssueNote(projectPath: string, iid: number, noteId: number, body: string): Promise<GlNote | null> {
    const r = await this.req("PUT", `/projects/${this.pid(projectPath)}/issues/${iid}/notes/${noteId}`, { body: { body } });
    if (!r) return null;
    const n = r.data as J;
    return { id: n.id, body: n.body };
  }
  async getMr(projectPath: string, iid: number) {
    const m = await this.get<J>(`/projects/${this.pid(projectPath)}/merge_requests/${iid}`);
    return m ? this.mr(m) : null;
  }
  /**
   * L-40：能不能干净合进目标分支——读 MR 详情的 has_conflicts / detailed_merge_status（GitLab 在目标分支前进后重算），
   * 目标分支头取 repository/branches/:branch；有冲突时再试 merge_requests/:iid/conflicts 取冲突文件（GitLab 解不了的冲突这个接口 404，文件留空）。
   */
  async getMrMergeability(projectPath: string, iid: number) {
    const m = await this.get<J>(`/projects/${this.pid(projectPath)}/merge_requests/${iid}`);
    if (!m) return null;
    const target = String(m.target_branch);
    const target_sha = await this.getBranchHead(projectPath, target).catch(() => null);
    const r = mergeabilityFromGitlab({ has_conflicts: m.has_conflicts ?? null, detailed_merge_status: m.detailed_merge_status ?? null, merge_status: m.merge_status ?? null, target_branch: target }, { target_sha });
    if (r.state !== "conflict") return r;
    try {
      const cs = (await this.get<J[]>(`/projects/${this.pid(projectPath)}/merge_requests/${iid}/conflicts`)) ?? [];
      r.files = [...new Set(cs.map((c) => String(c.new_path ?? c.old_path ?? "")).filter(Boolean))];
    } catch {
      /* 取不到冲突文件不影响「有冲突」的结论 */
    }
    return r;
  }
  async getBranchHead(projectPath: string, branch: string): Promise<string | null> {
    const b = await this.get<J>(`/projects/${this.pid(projectPath)}/repository/branches/${encodeURIComponent(branch)}`);
    const sha = b?.commit?.id;
    return typeof sha === "string" ? sha.toLowerCase() : null;
  }
  /**
   * MR 改动路径：先 GET merge_requests/:iid/diffs（分页，GitLab 15.7+），取不到再退回 merge_requests/:iid/changes（老接口）。
   * 新旧路径都计入（改名 / 删除的旧路径也可能命中规则）。
   */
  async getMrChanges(projectPath: string, iid: number): Promise<string[] | null> {
    const diffs = await this.mrDiffs(projectPath, iid);
    if (!diffs) return null;
    return [...new Set(diffs.flatMap((d) => [d.new_path, d.old_path]).filter((x): x is string => typeof x === "string" && x.length > 0))];
  }
  /** K3：改动规模。行数 = 各文件 diff 里以 + / - 开头的行（不含 +++ / ---）；有文件 diff 被截断（too_large / collapsed 且没 diff）时行数给 null */
  async getMrDiffStat(projectPath: string, iid: number): Promise<{ files: number; lines: number | null } | null> {
    const diffs = await this.mrDiffs(projectPath, iid);
    if (!diffs) return null;
    let lines = 0;
    let unknown = false;
    for (const d of diffs) {
      if (typeof d.diff !== "string" || (!d.diff && (d.too_large || d.collapsed))) {
        unknown = true;
        continue;
      }
      for (const l of d.diff.split("\n")) if ((l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---"))) lines++;
    }
    return { files: diffs.length, lines: unknown ? null : lines };
  }
  /** 放行门：逐文件增删行（diff 被截断的文件行数给 null） */
  async getMrFileStats(projectPath: string, iid: number): Promise<Array<{ path: string; added: number | null; removed: number | null }> | null> {
    const diffs = await this.mrDiffs(projectPath, iid);
    if (!diffs) return null;
    return diffs.map((d) => {
      const path = String(d.deleted_file ? d.old_path : (d.new_path ?? d.old_path));
      if (typeof d.diff !== "string" || (!d.diff && (d.too_large || d.collapsed))) return { path, added: null, removed: null };
      let added = 0;
      let removed = 0;
      for (const l of d.diff.split("\n")) {
        if (l.startsWith("+") && !l.startsWith("+++")) added++;
        else if (l.startsWith("-") && !l.startsWith("---")) removed++;
      }
      return { path, added, removed };
    });
  }
  async updateMrNote(projectPath: string, iid: number, noteId: number, body: string): Promise<GlNote | null> {
    const r = await this.req("PUT", `/projects/${this.pid(projectPath)}/merge_requests/${iid}/notes/${noteId}`, { body: { body } });
    if (!r) return null;
    const n = r.data as J;
    return { id: n.id, body: n.body };
  }
  /**
   * POST statuses/:sha。404（项目 / 提交不存在或令牌无权写）与其他非 2xx 一律抛 PortError，不当已写（Codex 审核 r3 H6）。
   * 400 Cannot transition status：GitLab 拒绝这次状态转换——同状态重写会这样，从终态转到别的状态也可能这样（如 success → failed）。
   * 不再一律当成功（Codex 审核 r4 H6）：回读该提交上同名状态的最新一条，已是目标状态才算写上，否则抛 PortError。
   */
  async setCommitStatus(projectPath: string, sha: string, st: GlCommitStatusInput): Promise<void> {
    const path = `/projects/${this.pid(projectPath)}/statuses/${encodeURIComponent(sha)}`;
    try {
      const r = await this.req("POST", path, {
        body: { state: st.state, name: st.name, description: st.description.slice(0, 255), ...(st.target_url ? { target_url: st.target_url } : {}) },
      });
      if (!r) throw new PortError("gitlab", `POST ${path} → 404（项目 / 提交不存在或令牌无权写提交状态），提交状态没写上`);
    } catch (e) {
      if (!(e instanceof PortError && /→ 400/.test(e.message) && /Cannot transition status/i.test(e.message))) throw e;
      const cur = await this.latestCommitStatus(projectPath, sha, st.name);
      if (cur === st.state) return;
      throw new PortError("gitlab", `POST ${path} 被 GitLab 拒绝（Cannot transition status）：回读同名状态 ${st.name} 是 ${cur ?? "没有"}，不是要写的 ${st.state}，提交状态没写上`, { cause: e });
    }
  }
  /** 回读提交上某个名字的状态（GET repository/commits/:sha/statuses?name=…，按 id 取最新一条）；404 / 读不全抛 PortError（r4 H6） */
  private async latestCommitStatus(projectPath: string, sha: string, name: string): Promise<string | null> {
    const path = `/projects/${this.pid(projectPath)}/repository/commits/${encodeURIComponent(sha)}/statuses`;
    const rows = await this.getAll<J>(path, { name }, 5, { notFound: true, truncated: true });
    const mine = rows.filter((s) => s.name === name).sort((a, b) => Number(b.id) - Number(a.id));
    return mine[0] ? String(mine[0].status) : null;
  }
  /** MR 改动：先 diffs（分页），取不到退回 changes */
  private async mrDiffs(projectPath: string, iid: number): Promise<J[] | null> {
    const base = `/projects/${this.pid(projectPath)}/merge_requests/${iid}`;
    let diffs: J[] | null = null;
    const first = await this.req("GET", `${base}/diffs`, { query: { per_page: 100, page: 1 } });
    if (first) {
      diffs = [...((first.data as J[]) ?? [])];
      let q = nextPageQuery(first.headers, {});
      for (let i = 0; q && i < 20; i++) {
        const r = await this.req("GET", `${base}/diffs`, { query: q });
        if (!r) break;
        diffs.push(...((r.data as J[]) ?? []));
        q = nextPageQuery(r.headers, {});
      }
    } else {
      const c = await this.get<J>(`${base}/changes`);
      if (!c) return null;
      diffs = Array.isArray(c.changes) ? c.changes : [];
    }
    return diffs;
  }
  async addMrNote(projectPath: string, iid: number, body: string): Promise<GlNote> {
    const r = await this.req("POST", `/projects/${this.pid(projectPath)}/merge_requests/${iid}/notes`, { body: { body } });
    if (!r) throw new PortError("gitlab", `MR !${iid} 不存在`);
    const n = r.data as J;
    return { id: n.id, body: n.body };
  }
  async listMrNotes(projectPath: string, iid: number): Promise<GlNote[]> {
    const ns = await this.getAll<J>(`/projects/${this.pid(projectPath)}/merge_requests/${iid}/notes`, { sort: "desc", order_by: "created_at" }, 5);
    return ns.map((n) => ({ id: n.id, body: n.body }));
  }
  /** merged_after 依赖较新的 GitLab，版本未知：用 updated_after 拉，再本地按 merged_at 过滤（调研 §2.1） */
  /** 起点一律规范化成 UTC ISO 再发给 GitLab，合入时间按时间戳比（带时区偏移的起点不再按字符串比漏掉；Codex 审核 r2 G4） */
  async listMergedMrs(projectPath: string, opts: { since: string; targetBranch?: string }) {
    const sinceMs = Date.parse(opts.since);
    if (Number.isNaN(sinceMs)) throw new PortError("gitlab", `起点时间不是合法时间：${opts.since}`);
    const since = new Date(sinceMs).toISOString();
    // Codex 审核 r3 H5：严格模式——404、中途缺页、页数上限后还有下一页都抛 PortError（不把没读全当「没有新合入」）
    const ms = await this.getAll<J>(`/projects/${this.pid(projectPath)}/merge_requests`, { state: "merged", updated_after: since, target_branch: opts.targetBranch, order_by: "updated_at", sort: "desc" }, 20, { notFound: true, truncated: true });
    return ms
      .map(this.mr)
      .filter((m) => m.merged_at && Date.parse(m.merged_at) >= sinceMs)
      .sort((a, b) => Date.parse(b.merged_at!) - Date.parse(a.merged_at!));
  }
  /** 404 一律抛；按 sha 取时（合入门 / 取证看头提交）没取完也抛；不带 sha 的全项目列表只取最近 3 页（按流水线号找） */
  async listPipelines(projectPath: string, opts: { sha?: string; ref?: string }) {
    const ps = await this.getAll<J>(`/projects/${this.pid(projectPath)}/pipelines`, { sha: opts.sha, ref: opts.ref, order_by: "id", sort: "desc" }, 3, { notFound: true, truncated: !!opts.sha });
    return ps.map(this.pipeline);
  }
  /** MR 的流水线（Codex 审核 r4 G2：确认 head_pipeline 属于该 MR）：404 / 没取完抛，不把没读到当「不属于」 */
  async listMrPipelines(projectPath: string, iid: number) {
    const ps = await this.getAll<J>(`/projects/${this.pid(projectPath)}/merge_requests/${iid}/pipelines`, {}, 5, { notFound: true, truncated: true });
    return ps.map(this.pipeline);
  }
  async listPipelineJobs(projectPath: string, pipelineId: number) {
    const js = await this.getAll<J>(`/projects/${this.pid(projectPath)}/pipelines/${pipelineId}/jobs`, {}, 5, { notFound: true, truncated: true });
    return js.map((j) => this.job({ ...j, pipeline: j.pipeline ?? { id: pipelineId } }));
  }
  /** 下游触发作业（bridge）：404 / 没取完抛，同作业列表（Codex 审核 r2 G1） */
  async listPipelineBridges(projectPath: string, pipelineId: number) {
    const bs = await this.getAll<J>(`/projects/${this.pid(projectPath)}/pipelines/${pipelineId}/bridges`, {}, 5, { notFound: true, truncated: true });
    return bs.map((b) => this.bridge(b, pipelineId));
  }
  async getJob(projectPath: string, jobId: number) {
    const j = await this.get<J>(`/projects/${this.pid(projectPath)}/jobs/${jobId}`);
    return j ? this.job(j) : null;
  }
  async getPipelineTestReport(projectPath: string, pipelineId: number) {
    return this.get<GlTestReport>(`/projects/${this.pid(projectPath)}/pipelines/${pipelineId}/test_report`);
  }
  async getJobArtifactFile(projectPath: string, jobId: number, artifactPath: string) {
    const p = artifactPath.split("/").map(encodeURIComponent).join("/");
    const r = await this.req("GET", `/projects/${this.pid(projectPath)}/jobs/${jobId}/artifacts/${p}`, { raw: true });
    return (r?.data as Uint8Array | undefined) ?? null;
  }
  /** HEAD repository/files：响应头 X-Gitlab-Content-Sha256 / X-Gitlab-Blob-Id，不下载内容 */
  async getFileMeta(projectPath: string, filePath: string, ref: string): Promise<GlFileMeta | null> {
    const r = await this.req("HEAD", `/projects/${this.pid(projectPath)}/repository/files/${encodeURIComponent(filePath)}`, { query: { ref }, head: true });
    if (!r) return null;
    const sha = r.headers.get("x-gitlab-content-sha256");
    const blob = r.headers.get("x-gitlab-blob-id");
    if (!sha) throw new PortError("gitlab", `repository/files 没返回 X-Gitlab-Content-Sha256（${filePath}@${ref}）`);
    return { file_path: filePath, content_sha256: sha, blob_id: blob ?? "" };
  }
  async getCommit(projectPath: string, sha: string) {
    const c = await this.get<J>(`/projects/${this.pid(projectPath)}/repository/commits/${encodeURIComponent(sha)}`);
    return c ? this.commit(c) : null;
  }
  async blame(projectPath: string, file: string, ref: string, range?: { start: number; end: number }): Promise<GlBlameRange[]> {
    const q: Record<string, string | number | undefined> = { ref, ...(range ? { "range[start]": range.start, "range[end]": range.end } : {}) };
    const parts = (await this.get<J[]>(`/projects/${this.pid(projectPath)}/repository/files/${encodeURIComponent(file)}/blame`, q)) ?? [];
    let line = range?.start ?? 1;
    return parts.map((p) => {
      const n = Array.isArray(p.lines) ? p.lines.length : 0;
      const seg = { commit: this.commit(p.commit ?? {}), start: line, end: line + n - 1 };
      line += n;
      return seg;
    });
  }
  async listMrsForCommit(projectPath: string, sha: string) {
    const ms = (await this.get<J[]>(`/projects/${this.pid(projectPath)}/repository/commits/${encodeURIComponent(sha)}/merge_requests`)) ?? [];
    return ms.map(this.mr);
  }
}
