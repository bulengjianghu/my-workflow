import { countLineChanges } from "./line-count.ts";
import { createHash } from "node:crypto";
import type { ServiceDeps } from "../context.ts";
import { withTx, type Queryable } from "../db/pool.ts";
import type { Project } from "../domain/entities.ts";
import { PortError } from "../ports/index.ts";
import type {
  GitLabPort,
  GlBlameRange,
  GlBridge,
  GlCommit,
  GlCommitStatusInput,
  GlFileMeta,
  GlIssue,
  GlJob,
  GlMr,
  GlNote,
  GlPipeline,
  GlTestReport,
  MrFileStat,
  MrMergeability,
} from "../ports/gitlab.ts";

/**
 * 本地托管端（决策 LF-D2）：项目 forge = local 时代替 GitLab。正式实现，不是测试假实现：
 * - issue、合入请求、备注、提交状态存本机库（local_issue / local_mr / local_note / local_commit_status，迁移 0801）；
 * - 合入请求 = 本机仓库里的源分支相对目标分支；开着时头提交实时取源分支（refs/heads/<分支>），合入后固定为合入时的头提交；
 * - 没有 CI：流水线 / job / 测试报告一律为空（「CI」类检查项改用本机 runner，见 LF-D6）；
 * - 合入不在这里（不是 GitLabPort 的方法），见 forge/merge.ts。
 * 每张表留远端编号与同步状态（unsynced / synced），本期不做同步。
 */

/** 本地编号从 10001 起，与 GitLab 的编号段分开（LF-D3） */
export const LOCAL_IID_BASE = 10000;

export const localBaseUrl = (deps: ServiceDeps, project: Pick<Project, "key">): string =>
  `${(deps.config.reviewBaseUrl ?? deps.config.publicUrl).replace(/\/$/, "")}/local/${project.key}`;

interface IssueRow {
  iid: number;
  title: string;
  description: string;
  state: "opened" | "closed";
  labels: string[];
  assignees: string[];
  milestone: string | null;
}

export interface LocalMrRow {
  iid: number;
  title: string;
  description: string;
  state: "opened" | "merged" | "closed";
  source_branch: string;
  target_branch: string;
  head_sha: string;
  merge_commit_sha: string | null;
  merged_at: string | null;
  merged_by: string | null;
  commits: string[];
  created_by: string;
  created_at: string;
  remote_iid: number | null;
  sync_state: "unsynced" | "synced";
}

export class LocalForge implements GitLabPort {
  readonly kind = "local" as const;
  private readonly deps: ServiceDeps;
  readonly project: Project;
  constructor(deps: ServiceDeps, project: Project) {
    this.deps = deps;
    this.project = project;
  }

  private get repo(): string {
    if (!this.project.local_repo_path) throw new PortError("localForge", `本地托管项目 ${this.project.key} 没登记本机仓库`);
    return this.project.local_repo_path;
  }

  private issueOut(r: IssueRow): GlIssue {
    return { iid: r.iid, title: r.title, description: r.description, state: r.state, labels: r.labels, web_url: `${localBaseUrl(this.deps, this.project)}/-/issues/${r.iid}`, milestone: r.milestone, assignees: r.assignees };
  }

  mrUrl(iid: number): string {
    return `${localBaseUrl(this.deps, this.project)}/-/merge_requests/${iid}`;
  }

  /** 开着的合入请求：头提交 = 源分支现在的提交；源分支没了用记下的 */
  async liveHead(m: Pick<LocalMrRow, "state" | "source_branch" | "head_sha">): Promise<string> {
    if (m.state !== "opened") return m.head_sha;
    const sha = await this.deps.ports.gitLocal.revParse(this.repo, `refs/heads/${m.source_branch}`);
    return (sha ?? m.head_sha).toLowerCase();
  }

  private async mrOut(r: LocalMrRow): Promise<GlMr> {
    return {
      iid: r.iid, title: r.title, description: r.description, state: r.state, source_branch: r.source_branch, target_branch: r.target_branch,
      sha: await this.liveHead(r), merge_commit_sha: r.merge_commit_sha, merged_at: r.merged_at, web_url: this.mrUrl(r.iid),
    };
  }

  /** 分配本地编号（issue / 合入请求各一段；同项目串行，且不和已有任务 / 已登记合入请求撞号） */
  static async allocIid(q: Queryable, projectId: string, kind: "issue" | "mr"): Promise<number> {
    await q.query("select pg_advisory_xact_lock(hashtext($1))", [`gix3:local-iid:${kind}:${projectId}`]);
    const r = await q.query<{ n: number }>(
      kind === "issue"
        ? `select greatest($2::int, (select coalesce(max(iid), 0) from local_issue where project_id = $1), (select coalesce(max(issue_iid), 0) from task where project_id = $1)) + 1 as n`
        : `select greatest($2::int, (select coalesce(max(iid), 0) from local_mr where project_id = $1), (select coalesce(max(mr_iid), 0) from task_mr where project_id = $1)) + 1 as n`,
      [projectId, LOCAL_IID_BASE],
    );
    return Number(r.rows[0]!.n);
  }

  /* ───────── issue ───────── */

  async createIssue(_p: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue> {
    const row = await withTx(this.deps.db, async (tx) => {
      const iid = await LocalForge.allocIid(tx, this.project.id, "issue");
      const r = await tx.query<IssueRow>(
        `insert into local_issue(project_id, iid, title, description, labels, created_by) values ($1,$2,$3,$4,$5,'system:gix') returning *`,
        [this.project.id, iid, input.title, input.description, input.labels ?? []],
      );
      return r.rows[0]!;
    });
    return this.issueOut(row);
  }

  async getIssue(_p: string, iid: number): Promise<GlIssue | null> {
    const r = await this.deps.db.query<IssueRow>("select * from local_issue where project_id = $1 and iid = $2", [this.project.id, iid]);
    return r.rows[0] ? this.issueOut(r.rows[0]) : null;
  }

  /* ───────── 备注 ───────── */

  private async addNote(target: "issue" | "mr", iid: number, body: string): Promise<GlNote> {
    const t = target === "issue" ? "local_issue" : "local_mr";
    const ex = await this.deps.db.query(`select 1 from ${t} where project_id = $1 and iid = $2`, [this.project.id, iid]);
    if (!ex.rows.length) throw new PortError("localForge", `本地${target === "issue" ? " issue" : "合入请求"} ${iid} 不存在`);
    const r = await this.deps.db.query<{ id: string }>("insert into local_note(project_id, target, target_iid, body) values ($1,$2,$3,$4) returning id", [this.project.id, target, iid, body]);
    return { id: Number(r.rows[0]!.id), body };
  }

  private async updateNote(target: "issue" | "mr", iid: number, id: number, body: string): Promise<GlNote | null> {
    const r = await this.deps.db.query(
      "update local_note set body = $5, updated_at = now(), sync_state = 'unsynced' where project_id = $1 and target = $2 and target_iid = $3 and id = $4 returning id",
      [this.project.id, target, iid, id, body],
    );
    return r.rows.length ? { id, body } : null;
  }

  addIssueNote(_p: string, iid: number, body: string) {
    return this.addNote("issue", iid, body);
  }
  updateIssueNote(_p: string, iid: number, noteId: number, body: string) {
    return this.updateNote("issue", iid, noteId, body);
  }
  addMrNote(_p: string, iid: number, body: string) {
    return this.addNote("mr", iid, body);
  }
  updateMrNote(_p: string, iid: number, noteId: number, body: string) {
    return this.updateNote("mr", iid, noteId, body);
  }
  async listMrNotes(_p: string, iid: number): Promise<GlNote[]> {
    const r = await this.deps.db.query<{ id: string; body: string }>("select id, body from local_note where project_id = $1 and target = 'mr' and target_iid = $2 order by id desc", [this.project.id, iid]);
    return r.rows.map((x) => ({ id: Number(x.id), body: x.body }));
  }

  /* ───────── 合入请求 ───────── */

  async getMrRow(iid: number): Promise<LocalMrRow | null> {
    const r = await this.deps.db.query<LocalMrRow>("select * from local_mr where project_id = $1 and iid = $2", [this.project.id, iid]);
    return r.rows[0] ?? null;
  }

  async getMr(_p: string, iid: number): Promise<GlMr | null> {
    const m = await this.getMrRow(iid);
    return m ? this.mrOut(m) : null;
  }

  /** 改动文件：开着的 = 目标分支...头提交；合入后 = 合入提交第一父...头提交 */
  private async baseOf(m: LocalMrRow): Promise<string> {
    return m.state === "merged" && m.merge_commit_sha ? `${m.merge_commit_sha}^1` : `refs/heads/${m.target_branch}`;
  }

  async getMrChanges(_p: string, iid: number): Promise<string[] | null> {
    const m = await this.getMrRow(iid);
    if (!m) return null;
    return this.deps.ports.gitLocal.changedFiles(this.repo, await this.baseOf(m), await this.liveHead(m));
  }

  /**
   * 放行门：逐文件增删行。合入基点 = 源分支在目标分支之后最早那个提交的父提交（线性分支即分叉点）；没有新提交 = 没改动。
   * 读两版文件内容在 GIX 里数行（不调 git diff --numstat：gitLocal 端口没有逐文件口径）；二进制 / 取不到的文件行数给 null。
   */
  async getMrFileStats(_p: string, iid: number): Promise<MrFileStat[] | null> {
    const m = await this.getMrRow(iid);
    if (!m) return null;
    const head = await this.liveHead(m);
    const target = await this.baseOf(m);
    const files = await this.deps.ports.gitLocal.changedFiles(this.repo, target, head);
    const commits = await this.deps.ports.gitLocal.commitsBetween(this.repo, target, head);
    const oldest = commits[commits.length - 1];
    const base = oldest ? `${oldest.sha}^` : head;
    const text = async (ref: string, f: string) => {
      const b = await this.deps.ports.gitLocal.fileAt(this.repo, ref, f).catch(() => null);
      if (!b) return "";
      return b.includes(0) ? null : new TextDecoder().decode(b);
    };
    const out: MrFileStat[] = [];
    for (const f of files.slice(0, 400)) {
      const [x, y] = await Promise.all([text(base, f), text(head, f)]);
      if (x === null || y === null) out.push({ path: f, added: null, removed: null });
      else {
        const c = countLineChanges(x, y);
        out.push({ path: f, added: c.added, removed: c.removed });
      }
    }
    return out;
  }

  /** L-40：开着的合入请求用 `git merge-tree` 实算能不能干净合进目标分支（不动工作目录）；已合入 / 关闭的不算 */
  async getMrMergeability(_p: string, iid: number): Promise<MrMergeability | null> {
    const m = await this.getMrRow(iid);
    if (!m) return null;
    const target = await this.getBranchHead(_p, m.target_branch);
    const base = { target_branch: m.target_branch, target_sha: target, files: [] as string[] };
    if (m.state !== "opened") return { ...base, state: "unknown", detail: `合入请求已是 ${m.state}` };
    if (!target) return { ...base, state: "unknown", detail: `本机仓库没有目标分支 ${m.target_branch}` };
    const r = await this.deps.ports.gitLocal.mergeTree(this.repo, target, await this.liveHead(m));
    return { ...base, state: r.clean ? "clean" : "conflict", files: r.files, detail: "git merge-tree" };
  }

  async getBranchHead(_p: string, branch: string): Promise<string | null> {
    const sha = await this.deps.ports.gitLocal.revParse(this.repo, `refs/heads/${branch}`);
    return sha ? sha.toLowerCase() : null;
  }

  async getMrDiffStat(_p: string, iid: number): Promise<{ files: number; lines: number | null } | null> {
    const m = await this.getMrRow(iid);
    if (!m) return null;
    return this.deps.ports.gitLocal.diffStat(this.repo, await this.baseOf(m), await this.liveHead(m));
  }

  async setCommitStatus(_p: string, sha: string, s: GlCommitStatusInput): Promise<void> {
    await this.deps.db.query(
      `insert into local_commit_status(project_id, sha, name, state, description, target_url) values ($1,$2,$3,$4,$5,$6)
       on conflict (project_id, sha, name) do update set state = excluded.state, description = excluded.description, target_url = excluded.target_url,
         updated_at = now(), sync_state = 'unsynced'`,
      [this.project.id, sha.toLowerCase(), s.name, s.state, s.description.slice(0, 255), s.target_url ?? null],
    );
  }

  async listMergedMrs(_p: string, opts: { since: string; targetBranch?: string }): Promise<GlMr[]> {
    const r = await this.deps.db.query<LocalMrRow>(
      `select * from local_mr where project_id = $1 and state = 'merged' and merged_at >= $2::timestamptz and ($3::text is null or target_branch = $3) order by merged_at desc`,
      [this.project.id, opts.since, opts.targetBranch ?? null],
    );
    return Promise.all(r.rows.map((m) => this.mrOut(m)));
  }

  /* ───────── CI：本地托管没有流水线（LF-D6） ───────── */

  async listPipelines(): Promise<GlPipeline[]> {
    return [];
  }
  async listMrPipelines(): Promise<GlPipeline[]> {
    return [];
  }
  async listPipelineJobs(): Promise<GlJob[]> {
    return [];
  }
  async listPipelineBridges(): Promise<GlBridge[]> {
    return [];
  }
  async getJob(): Promise<GlJob | null> {
    return null;
  }
  async getPipelineTestReport(): Promise<GlTestReport | null> {
    return null;
  }
  async getJobArtifactFile(): Promise<Uint8Array | null> {
    return null;
  }

  /* ───────── 仓库内容与溯源：直接读本机仓库 ───────── */

  async getFileMeta(_p: string, filePath: string, ref: string): Promise<GlFileMeta | null> {
    const b = await this.deps.ports.gitLocal.fileAt(this.repo, ref, filePath);
    if (!b) return null;
    const sha256 = createHash("sha256").update(b).digest("hex");
    const blob = createHash("sha1").update(`blob ${b.byteLength}\0`).update(b).digest("hex");
    return { file_path: filePath, blob_id: blob, content_sha256: sha256 };
  }

  async getCommit(_p: string, sha: string): Promise<GlCommit | null> {
    const full = await this.deps.ports.gitLocal.revParse(this.repo, sha);
    if (!full) return null;
    const c = (await this.deps.ports.gitLocal.commitsBetween(this.repo, `${full}~1`, full).catch(() => []))[0];
    // 父提交（合并结果判定用，同 GitLab repository/commits/:sha 的 parent_ids；Codex 审核 r3 G2）：最多看前两个父提交
    const parents: string[] = [];
    for (const n of [1, 2]) {
      const p = await this.deps.ports.gitLocal.revParse(this.repo, `${full}^${n}`).catch(() => null);
      if (p) parents.push(p);
    }
    return { id: full, short_id: full.slice(0, 8), title: c?.title ?? "", message: c?.title ?? "", parent_ids: parents, author_name: "", authored_date: c?.authoredAt ?? "" };
  }

  async blame(_p: string, file: string, ref: string, range?: { start: number; end: number }): Promise<GlBlameRange[]> {
    const line = range?.start ?? 1;
    const c = await this.deps.ports.gitLocal.blameLine(this.repo, file, line, ref);
    if (!c) return [];
    return [{ commit: { id: c.sha, short_id: c.sha.slice(0, 8), title: c.title, message: c.title, parent_ids: [], author_name: "", authored_date: c.authoredAt }, start: line, end: range?.end ?? line }];
  }

  async listMrsForCommit(_p: string, sha: string): Promise<GlMr[]> {
    const s = sha.toLowerCase();
    const r = await this.deps.db.query<LocalMrRow>(
      `select * from local_mr where project_id = $1 and (head_sha = $2 or merge_commit_sha = $2 or $2 = any(commits) or state = 'opened') order by iid desc`,
      [this.project.id, s],
    );
    const out: GlMr[] = [];
    for (const m of r.rows) {
      if (m.state !== "opened") {
        out.push(await this.mrOut(m));
        continue;
      }
      // 开着的：提交在源分支上、还不在目标分支上
      const head = await this.liveHead(m);
      const g = this.deps.ports.gitLocal;
      if ((await g.isAncestor(this.repo, s, head).catch(() => false)) && !(await g.isAncestor(this.repo, s, `refs/heads/${m.target_branch}`).catch(() => true))) out.push(await this.mrOut(m));
    }
    return out;
  }
}
