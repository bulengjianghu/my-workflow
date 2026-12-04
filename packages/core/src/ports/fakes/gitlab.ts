import { PortError } from "../index.ts";
import { mergeabilityFromGitlab, type GlMergeFields } from "../../forge/mergeability.ts";
import type { GitLabPort, GlBlameRange, GlBridge, GlCommit, GlCommitStatus, GlCommitStatusInput, GlFileMeta, GlIssue, GlJob, GlMr, GlNote, GlPipeline, GlTestReport } from "../gitlab.ts";

interface ProjectState {
  issues: Map<number, GlIssue>;
  mrs: Map<number, GlMr>;
  notes: Map<number, GlNote[]>;
  /** issue iid → 评论 */
  issueNotes: Map<number, GlNote[]>;
  pipelines: GlPipeline[];
  jobs: Map<number, GlJob>;
  /** 流水线 id → 下游触发作业（bridge） */
  bridges: Map<number, GlBridge[]>;
  testReports: Map<number, GlTestReport>;
  artifacts: Map<string, Uint8Array>;
  commits: Map<string, GlCommit>;
  /** `${ref}:${file}` → 段 */
  blames: Map<string, GlBlameRange[]>;
  /** commit sha → mr iid[] */
  commitMrs: Map<string, number[]>;
  /** `${ref}:${file}` → 文件元信息 */
  files: Map<string, GlFileMeta>;
  /** MR iid → 改动路径；或要抛的错误信息 */
  mrChanges: Map<number, string[] | { error: string }>;
  mrFileStats: Map<number, Array<{ path: string; added: number | null; removed: number | null }>>;
  /** MR iid → 改动行数（K3） */
  mrLines: Map<number, number>;
  /** sha → 提交状态（同名后写覆盖前写；K3） */
  statuses: Map<string, GlCommitStatus[]>;
  /** MR iid → 显式挂到该 MR 流水线列表的流水线 id（listMrPipelines） */
  mrPipelines: Map<number, number[]>;
  /** L-40：MR iid → GitLab 合入请求的冲突状态字段（没灌 = has_conflicts false）与 /conflicts 接口给的冲突文件 */
  mergeFields: Map<number, Omit<GlMergeFields, "target_branch"> & { conflict_files?: string[] }>;
  /** 分支名 → 头提交 */
  branches: Map<string, string>;
}

const empty = (): ProjectState => ({
  issues: new Map(),
  mrs: new Map(),
  notes: new Map(),
  issueNotes: new Map(),
  pipelines: [],
  jobs: new Map(),
  bridges: new Map(),
  testReports: new Map(),
  artifacts: new Map(),
  commits: new Map(),
  blames: new Map(),
  commitMrs: new Map(),
  files: new Map(),
  mrChanges: new Map(),
  mrFileStats: new Map(),
  mrLines: new Map(),
  statuses: new Map(),
  mrPipelines: new Map(),
  mergeFields: new Map(),
  branches: new Map(),
});

/** 内存假 GitLab：测试用 seed* 灌数据，服务层按 GitLabPort 读写；calls 记录每次调用供断言。 */
export class FakeGitLab implements GitLabPort {
  private readonly projects = new Map<string, ProjectState>();
  private seq = 100;
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  /** 让某个方法抛错（方法名 → 错误信息；K3 测「GitLab 写失败不影响判定」） */
  readonly failures = new Map<string, string>();

  p(path: string): ProjectState {
    let s = this.projects.get(path);
    if (!s) this.projects.set(path, (s = empty()));
    return s;
  }
  private log(method: string, ...args: unknown[]) {
    this.calls.push({ method, args });
    const f = this.failures.get(method);
    if (f) throw new PortError("gitlab", f);
  }

  /* ── 建合入请求（GH-D2；只有 GitHub 项目走）── */
  /** 分配下一个号；头提交取 seedBranch 给的分支头（没灌是空串）；同一源分支已有开着的合入请求抛 PortError */
  async createMr(path: string, input: { source_branch: string; target_branch: string; title: string; description: string }): Promise<GlMr> {
    this.log("createMr", path, input);
    const s = this.p(path);
    if ([...s.mrs.values()].some((m) => m.state === "opened" && m.source_branch === input.source_branch))
      throw new PortError("gitlab", `源分支 ${input.source_branch} 上已经有开着的合入请求`);
    const iid = Math.max(this.seq++, ...s.mrs.keys(), 0) + 1;
    return this.seedMr(path, { iid, title: input.title, description: input.description, source_branch: input.source_branch, target_branch: input.target_branch, sha: s.branches.get(input.source_branch) ?? "" });
  }

  /* ── seed ── */
  seedIssue(path: string, i: Partial<GlIssue> & { iid: number }): GlIssue {
    const v: GlIssue = { title: `issue ${i.iid}`, description: "", state: "opened", labels: [], web_url: `https://gitlab.fake/${path}/-/issues/${i.iid}`, milestone: null, ...i };
    this.p(path).issues.set(v.iid, v);
    return v;
  }
  seedMr(path: string, m: Partial<GlMr> & { iid: number; sha: string }): GlMr {
    const v: GlMr = {
      title: `mr ${m.iid}`,
      description: "",
      state: "opened",
      source_branch: `branch-${m.iid}`,
      target_branch: "main",
      merge_commit_sha: null,
      merged_at: null,
      web_url: `https://gitlab.fake/${path}/-/merge_requests/${m.iid}`,
      ...m,
    };
    this.p(path).mrs.set(v.iid, v);
    return v;
  }
  seedPipeline(path: string, pl: GlPipeline, jobs: GlJob[] = [], report?: GlTestReport): void {
    const s = this.p(path);
    s.pipelines.push(pl);
    for (const j of jobs) s.jobs.set(j.id, j);
    if (report) s.testReports.set(pl.id, report);
  }
  /** 灌某条流水线的下游触发作业（bridge；Codex 审核 r2 G1） */
  seedBridges(path: string, pipelineId: number, bridges: GlBridge[]): void {
    this.p(path).bridges.set(pipelineId, bridges);
  }
  seedArtifact(path: string, jobId: number, artifactPath: string, content: string | Uint8Array): void {
    this.p(path).artifacts.set(`${jobId}:${artifactPath}`, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  seedCommit(path: string, c: Partial<GlCommit> & { id: string }, mrIids: number[] = []): GlCommit {
    const v: GlCommit = { short_id: c.id.slice(0, 8), title: `commit ${c.id.slice(0, 8)}`, message: "", parent_ids: [], author_name: "fake", authored_date: "2026-01-01T00:00:00.000Z", ...c };
    const s = this.p(path);
    s.commits.set(v.id, v);
    if (mrIids.length) s.commitMrs.set(v.id, mrIids);
    return v;
  }
  seedBlame(path: string, file: string, ref: string, ranges: GlBlameRange[]): void {
    this.p(path).blames.set(`${ref}:${file}`, ranges);
  }
  /** 灌某提交上某文件的内容哈希（content_sha256）；blob_id 缺省取哈希前 40 位 */
  seedFile(path: string, ref: string, file: string, contentSha256: string, blobId?: string): void {
    this.p(path).files.set(`${ref}:${file}`, { file_path: file, content_sha256: contentSha256, blob_id: blobId ?? contentSha256.slice(0, 40) });
  }
  /** 灌 MR 改动路径（没灌时已存在的 MR 返回 []） */
  seedMrChanges(path: string, iid: number, paths: string[]): void {
    this.p(path).mrChanges.set(iid, paths);
  }
  /** 灌 MR 逐文件增删行（放行门「动了哪里」）；没灌时按改动路径给 null 行数 */
  seedMrFileStats(path: string, iid: number, stats: Array<{ path: string; added: number | null; removed: number | null }>): void {
    this.p(path).mrFileStats.set(iid, stats);
  }
  /** 让 getMrChanges 抛 PortError（模拟外网取不到） */
  failMrChanges(path: string, iid: number, error: string): void {
    this.p(path).mrChanges.set(iid, { error });
  }
  notesOf(path: string, iid: number): GlNote[] {
    return this.p(path).notes.get(iid) ?? [];
  }

  /* ── GitLabPort ── */
  async createIssue(path: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue> {
    this.log("createIssue", path, input);
    const s = this.p(path);
    const iid = Math.max(0, ...s.issues.keys()) + 1;
    return this.seedIssue(path, { iid, title: input.title, description: input.description, labels: input.labels ?? [] });
  }
  async getIssue(path: string, iid: number) {
    this.log("getIssue", path, iid);
    return this.p(path).issues.get(iid) ?? null;
  }
  async addIssueNote(path: string, iid: number, body: string): Promise<GlNote> {
    this.log("addIssueNote", path, iid, body);
    const s = this.p(path);
    if (!s.issues.has(iid)) throw new PortError("gitlab", `issue #${iid} 不存在`);
    const note = { id: ++this.seq, body };
    s.issueNotes.set(iid, [...(s.issueNotes.get(iid) ?? []), note]);
    return note;
  }
  async updateIssueNote(path: string, iid: number, noteId: number, body: string): Promise<GlNote | null> {
    this.log("updateIssueNote", path, iid, noteId, body);
    const list = this.p(path).issueNotes.get(iid) ?? [];
    const n = list.find((x) => x.id === noteId);
    if (!n) return null;
    n.body = body;
    return { ...n };
  }
  issueNotesOf(path: string, iid: number): GlNote[] {
    return this.p(path).issueNotes.get(iid) ?? [];
  }
  async getMr(path: string, iid: number) {
    this.log("getMr", path, iid);
    return this.p(path).mrs.get(iid) ?? null;
  }
  async getMrChanges(path: string, iid: number) {
    this.log("getMrChanges", path, iid);
    const s = this.p(path);
    const c = s.mrChanges.get(iid);
    if (c && !Array.isArray(c)) throw new PortError("gitlab", c.error);
    if (!s.mrs.has(iid)) return null;
    return c ? [...c] : [];
  }
  async getMrFileStats(path: string, iid: number) {
    this.log("getMrFileStats", path, iid);
    const s = this.p(path);
    if (!s.mrs.has(iid)) return null;
    const st = s.mrFileStats.get(iid);
    if (st) return st.map((x) => ({ ...x }));
    const c = s.mrChanges.get(iid);
    return (Array.isArray(c) ? c : []).map((p) => ({ path: p, added: null, removed: null }));
  }
  /** 测试用：灌 MR 的冲突状态字段（同 GitLab：has_conflicts / detailed_merge_status / merge_status）与冲突文件 */
  seedMergeFields(path: string, iid: number, f: Omit<GlMergeFields, "target_branch"> & { conflict_files?: string[] }): void {
    this.p(path).mergeFields.set(iid, f);
  }
  seedBranch(path: string, branch: string, sha: string): void {
    this.p(path).branches.set(branch, sha);
  }
  async getMrMergeability(path: string, iid: number) {
    this.log("getMrMergeability", path, iid);
    const s = this.p(path);
    const m = s.mrs.get(iid);
    if (!m) return null;
    const f = s.mergeFields.get(iid) ?? { has_conflicts: false, detailed_merge_status: "mergeable" };
    return mergeabilityFromGitlab({ ...f, target_branch: m.target_branch }, { target_sha: s.branches.get(m.target_branch) ?? null, files: f.conflict_files ?? [] });
  }
  async getBranchHead(path: string, branch: string) {
    this.log("getBranchHead", path, branch);
    return this.p(path).branches.get(branch) ?? null;
  }
  async addMrNote(path: string, iid: number, body: string): Promise<GlNote> {
    this.log("addMrNote", path, iid, body);
    const s = this.p(path);
    if (!s.mrs.has(iid)) throw new Error(`假 GitLab：MR !${iid} 不存在`);
    const note = { id: ++this.seq, body };
    s.notes.set(iid, [...(s.notes.get(iid) ?? []), note]);
    return note;
  }
  async updateMrNote(path: string, iid: number, noteId: number, body: string): Promise<GlNote | null> {
    this.log("updateMrNote", path, iid, noteId, body);
    const n = (this.p(path).notes.get(iid) ?? []).find((x) => x.id === noteId);
    if (!n) return null;
    n.body = body;
    return { ...n };
  }
  /** 测试用：删一条 MR 备注（模拟人在 GitLab 上删了它） */
  deleteMrNote(path: string, iid: number, noteId: number): void {
    const s = this.p(path);
    s.notes.set(iid, (s.notes.get(iid) ?? []).filter((x) => x.id !== noteId));
  }
  seedMrLines(path: string, iid: number, lines: number): void {
    this.p(path).mrLines.set(iid, lines);
  }
  async getMrDiffStat(path: string, iid: number) {
    this.log("getMrDiffStat", path, iid);
    const s = this.p(path);
    if (!s.mrs.has(iid)) return null;
    const c = s.mrChanges.get(iid);
    if (c && !Array.isArray(c)) throw new PortError("gitlab", c.error);
    return { files: c ? c.length : 0, lines: s.mrLines.get(iid) ?? null };
  }
  async setCommitStatus(path: string, sha: string, st: GlCommitStatusInput): Promise<void> {
    this.log("setCommitStatus", path, sha, st);
    const s = this.p(path);
    const list = (s.statuses.get(sha) ?? []).filter((x) => x.name !== st.name);
    s.statuses.set(sha, [...list, { ...st, sha }]);
  }
  statusesOf(path: string, sha: string): GlCommitStatus[] {
    return this.p(path).statuses.get(sha) ?? [];
  }
  async listMrNotes(path: string, iid: number) {
    this.log("listMrNotes", path, iid);
    return [...(this.p(path).notes.get(iid) ?? [])].reverse();
  }
  async getFileMeta(path: string, file: string, ref: string) {
    this.log("getFileMeta", path, file, ref);
    return this.p(path).files.get(`${ref}:${file}`) ?? null;
  }
  async listMergedMrs(path: string, opts: { since: string; targetBranch?: string }) {
    this.log("listMergedMrs", path, opts);
    return [...this.p(path).mrs.values()]
      .filter((m) => m.state === "merged" && m.merged_at !== null && Date.parse(m.merged_at) >= Date.parse(opts.since) && (!opts.targetBranch || m.target_branch === opts.targetBranch))
      .sort((a, b) => Date.parse(b.merged_at!) - Date.parse(a.merged_at!));
  }
  async listPipelines(path: string, opts: { sha?: string; ref?: string }) {
    this.log("listPipelines", path, opts);
    return this.p(path)
      .pipelines.filter((pl) => (!opts.sha || pl.sha === opts.sha) && (!opts.ref || pl.ref === opts.ref))
      .sort((a, b) => b.id - a.id);
  }
  /** MR 的流水线：ref 是该 MR 的 refs/merge-requests/<iid>/… 的，加上 seedMrPipelines 显式挂上的 */
  async listMrPipelines(path: string, iid: number) {
    this.log("listMrPipelines", path, iid);
    const s = this.p(path);
    if (!s.mrs.has(iid)) throw new PortError("gitlab", `假 GitLab：MR !${iid} 不存在`);
    const extra = new Set(s.mrPipelines.get(iid) ?? []);
    return s.pipelines.filter((pl) => extra.has(pl.id) || pl.ref.startsWith(`refs/merge-requests/${iid}/`)).sort((a, b) => b.id - a.id);
  }
  /** 把流水线显式挂到 MR 的流水线列表（模拟 MR 流水线列表里有、但 head_pipeline 对象没带 ref 的情形） */
  seedMrPipelines(path: string, iid: number, pipelineIds: number[]): void {
    const s = this.p(path);
    s.mrPipelines.set(iid, [...(s.mrPipelines.get(iid) ?? []), ...pipelineIds]);
  }
  async listPipelineJobs(path: string, pipelineId: number) {
    this.log("listPipelineJobs", path, pipelineId);
    return [...this.p(path).jobs.values()].filter((j) => j.pipeline_id === pipelineId);
  }
  async listPipelineBridges(path: string, pipelineId: number) {
    this.log("listPipelineBridges", path, pipelineId);
    return [...(this.p(path).bridges.get(pipelineId) ?? [])];
  }
  async getJob(path: string, jobId: number) {
    this.log("getJob", path, jobId);
    return this.p(path).jobs.get(jobId) ?? null;
  }
  async getPipelineTestReport(path: string, pipelineId: number) {
    this.log("getPipelineTestReport", path, pipelineId);
    return this.p(path).testReports.get(pipelineId) ?? null;
  }
  async getJobArtifactFile(path: string, jobId: number, artifactPath: string) {
    this.log("getJobArtifactFile", path, jobId, artifactPath);
    return this.p(path).artifacts.get(`${jobId}:${artifactPath}`) ?? null;
  }
  async getCommit(path: string, sha: string) {
    this.log("getCommit", path, sha);
    return this.p(path).commits.get(sha) ?? null;
  }
  async blame(path: string, file: string, ref: string, range?: { start: number; end: number }) {
    this.log("blame", path, file, ref, range);
    const all = this.p(path).blames.get(`${ref}:${file}`) ?? [];
    return range ? all.filter((b) => b.end >= range.start && b.start <= range.end) : all;
  }
  async listMrsForCommit(path: string, sha: string) {
    this.log("listMrsForCommit", path, sha);
    const s = this.p(path);
    return (s.commitMrs.get(sha) ?? []).map((iid) => s.mrs.get(iid)).filter((m): m is GlMr => !!m);
  }
}
