/**
 * GitLab 接口（W0 只定义 + 内存假实现；真实现放 packages/server/src/adapters/gitlab-http.ts，W2 写）。
 * projectPath 一律是 GitLab 项目路径（如 web/h5player），由 project.gitlab_path 给。
 * 查不到返回 null，不抛；网络 / 权限错抛 PortError。
 */

export interface GlIssue {
  iid: number;
  title: string;
  description: string;
  state: "opened" | "closed";
  labels: string[];
  web_url: string;
  milestone: string | null;
}

export interface GlMr {
  iid: number;
  title: string;
  description: string;
  state: "opened" | "merged" | "closed";
  source_branch: string;
  target_branch: string;
  /** 头提交 */
  sha: string;
  merge_commit_sha: string | null;
  merged_at: string | null;
  web_url: string;
}

export interface GlNote {
  id: number;
  body: string;
}

export interface GlPipeline {
  id: number;
  sha: string;
  ref: string;
  status: string;
  web_url: string;
  created_at: string;
}

export interface GlJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  pipeline_id: number;
  sha: string;
  web_url: string;
  finished_at: string | null;
}

export interface GlTestCase {
  name: string;
  classname: string;
  file: string | null;
  status: "success" | "failed" | "skipped" | "error";
  system_output: string | null;
}

export interface GlTestReport {
  total_count: number;
  success_count: number;
  failed_count: number;
  skipped_count: number;
  error_count: number;
  test_suites: Array<{ name: string; test_cases: GlTestCase[] }>;
}

export interface GlCommit {
  id: string;
  short_id: string;
  title: string;
  message: string;
  parent_ids: string[];
  author_name: string;
  authored_date: string;
}

export interface GlBlameRange {
  commit: GlCommit;
  /** 本段覆盖的行号（1 起，含） */
  start: number;
  end: number;
}

export interface GitLabPort {
  createIssue(projectPath: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue>;
  getIssue(projectPath: string, iid: number): Promise<GlIssue | null>;

  getMr(projectPath: string, iid: number): Promise<GlMr | null>;
  addMrNote(projectPath: string, iid: number, body: string): Promise<GlNote>;
  /** 近期已合入的 MR（绕过核对用），按 merged_at 倒序 */
  listMergedMrs(projectPath: string, opts: { since: string; targetBranch?: string }): Promise<GlMr[]>;

  listPipelines(projectPath: string, opts: { sha?: string; ref?: string }): Promise<GlPipeline[]>;
  listPipelineJobs(projectPath: string, pipelineId: number): Promise<GlJob[]>;
  getJob(projectPath: string, jobId: number): Promise<GlJob | null>;
  /** pipeline 的 junit 汇总报告 */
  getPipelineTestReport(projectPath: string, pipelineId: number): Promise<GlTestReport | null>;
  /** job 产物里的单个文件；没有返回 null */
  getJobArtifactFile(projectPath: string, jobId: number, artifactPath: string): Promise<Uint8Array | null>;

  /** 溯源：提交详情、某文件某行的 blame、提交反查 MR */
  getCommit(projectPath: string, sha: string): Promise<GlCommit | null>;
  blame(projectPath: string, file: string, ref: string, range?: { start: number; end: number }): Promise<GlBlameRange[]>;
  listMrsForCommit(projectPath: string, sha: string): Promise<GlMr[]>;
}
