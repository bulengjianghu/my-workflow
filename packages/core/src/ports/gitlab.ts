/**
 * 托管端接口。名字沿用 GitLabPort：GH-D1 起三种托管端共用它——GitLab 适配器、GitHub 适配器（都是 GitLabPort 的实现）和本地托管 LocalForge。
 * projectPath 是项目在托管端的路径，由 project.gitlab_path 给（GitLab 如 web/h5player，GitHub 是 owner/repo；本地托管是登记时的占位路径）。
 * iid / mr_iid 等字段名沿用 GitLab 的叫法：GitHub 上是 issue / PR 的 number，本地托管从 10001 起。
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
  /** 指派人用户名（K1 任务包 / 审阅页显示；可缺） */
  assignees?: string[];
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
  /**
   * MR 详情里的 head_pipeline（只有单个 MR 详情给；列表不给 → 缺）：GitLab 为 MR 当前头提交挑的那条流水线，
   * 合并结果流水线（merged results）的 sha 是临时合并提交，不等于头提交。合入门优先按它取作业（Codex 审核 r2 G2）。
   */
  head_pipeline?: GlPipeline | null;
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
  /** .gitlab-ci.yml 错误（W2 判环境异常用；可缺） */
  yaml_errors?: string | null;
  /** 触发来源（push / merge_request_event / external …；external = 外部提交状态挂出来的，合入门不算；可缺） */
  source?: string | null;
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
  /** 失败原因（script_failure / runner_system_failure …；W2 判环境异常用；可缺） */
  failure_reason?: string | null;
  /** 允许失败（失败不算流水线失败；合入门读流水线用；可缺） */
  allow_failure?: boolean;
}

/** 下游触发作业（trigger / bridge job，GET /projects/:id/pipelines/:pipeline_id/bridges）；下游流水线还没建时 downstream_pipeline 为 null */
export interface GlBridge extends GlJob {
  downstream_pipeline: { id: number; status: string; web_url: string } | null;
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

/** 仓库文件元信息（GET /projects/:id/repository/files/:path?ref=）；W2 测试指纹（G5）用 */
export interface GlFileMeta {
  file_path: string;
  blob_id: string;
  content_sha256: string;
}

/** 提交状态（K3，X8：合入门过渡 = GIX 判完写 MR 头提交的 commit status `gix/gate`，CI job 读它） */
export type GlCommitState = "pending" | "running" | "success" | "failed" | "canceled";
export interface GlCommitStatusInput {
  name: string;
  state: GlCommitState;
  /** ≤255 字 */
  description: string;
  target_url?: string;
}
export interface GlCommitStatus extends GlCommitStatusInput {
  sha: string;
}

/** 一个改动文件的规模（新路径；删除的文件用旧路径） */
export interface MrFileStat {
  path: string;
  added: number | null;
  removed: number | null;
}

/**
 * 合入请求能不能干净合进目标分支（L-40）：本地托管按 `git merge-tree` 实算，GitLab 读合入请求的冲突状态字段（has_conflicts / detailed_merge_status）。
 * clean = 能干净合入；conflict = 有冲突（files 尽量给出冲突文件，GitLab 取不到时为空）；checking = 托管端还在算（目标分支刚动过）；unknown = 取不到。
 */
export interface MrMergeability {
  state: "clean" | "conflict" | "checking" | "unknown";
  target_branch: string;
  /** 判的时候目标分支的头提交（取不到为 null）；门判记下它，目标分支前进后旧门判过期 */
  target_sha: string | null;
  files: string[];
  /** 托管端给的原始状态（GitLab 的 detailed_merge_status / merge_status），给人看 */
  detail?: string | null;
}

export interface GitLabPort {
  createIssue(projectPath: string, input: { title: string; description: string; labels?: string[] }): Promise<GlIssue>;
  getIssue(projectPath: string, iid: number): Promise<GlIssue | null>;
  /** issue 评论（K1，X9：只放 GIX 任务页链接 + 一行状态）；issue 不存在抛 PortError */
  addIssueNote(projectPath: string, iid: number, body: string): Promise<GlNote>;
  /** 改那条评论（状态变了时更新）；评论不存在返回 null */
  updateIssueNote(projectPath: string, iid: number, noteId: number, body: string): Promise<GlNote | null>;

  /**
   * 建合入请求（GH-D2，可选）：只有 GitHub 适配器实现，mr_open 用——令牌留在服务端，不让智能体自己建。
   * GitLab 的合入请求仍由智能体用 glab 建再 round_report 登记；本地托管的合入请求是本机仓库里的分支，见 modules/forge/service.ts。
   * 同一源分支已有开着的合入请求时抛 PortError（调用方先查，这里只兜底）。
   */
  createMr?(projectPath: string, input: { source_branch: string; target_branch: string; title: string; description: string }): Promise<GlMr>;

  getMr(projectPath: string, iid: number): Promise<GlMr | null>;
  addMrNote(projectPath: string, iid: number, body: string): Promise<GlNote>;
  /** MR 备注（新在前）；合入门写备注前查重用 */
  listMrNotes(projectPath: string, iid: number): Promise<GlNote[]>;
  /** 改 MR 上那条 GIX 备注（K3：同一条更新）；备注不存在返回 null */
  updateMrNote(projectPath: string, iid: number, noteId: number, body: string): Promise<GlNote | null>;
  /** MR 改动规模（K3：图解篇幅下限）：文件数 + 增删行数（取不到行数为 null）；MR 不存在返回 null */
  getMrDiffStat(projectPath: string, iid: number): Promise<{ files: number; lines: number | null } | null>;
  /** 写提交状态（K3）：POST /projects/:id/statuses/:sha；同名同状态重复写不算错 */
  setCommitStatus(projectPath: string, sha: string, status: GlCommitStatusInput): Promise<void>;
  /** MR 改动的文件路径（新旧路径并集，含改名 / 删除）；MR 不存在返回 null（F1-5：合入门按实际改动算规则缺项） */
  getMrChanges(projectPath: string, iid: number): Promise<string[] | null>;
  /** 放行门「动了哪里」：每个改动文件的增删行数（取不到某文件行数给 null）；MR 不存在返回 null。可选：没实现的托管端审阅页只显示文件数 */
  getMrFileStats?(projectPath: string, iid: number): Promise<MrFileStat[] | null>;
  /** L-40：合入请求能不能干净合进目标分支；MR 不存在返回 null。可选：没实现的托管端门判不核冲突（记 merge_check = null） */
  getMrMergeability?(projectPath: string, iid: number): Promise<MrMergeability | null>;
  /** L-40：分支现在的头提交（判门判是否因目标分支前进而过期）；分支不存在返回 null */
  getBranchHead?(projectPath: string, branch: string): Promise<string | null>;
  /** 近期已合入的 MR（绕过核对用），按 merged_at 倒序 */
  listMergedMrs(projectPath: string, opts: { since: string; targetBranch?: string }): Promise<GlMr[]>;

  listPipelines(projectPath: string, opts: { sha?: string; ref?: string }): Promise<GlPipeline[]>;
  /**
   * 该 MR 的流水线（GET /projects/:id/merge_requests/:iid/pipelines；Codex 审核 r4 G2）：head_pipeline 没带 ref 时，
   * 用它确认一条流水线属于这个 MR。404 / 没取完抛 PortError；没有流水线概念的托管端返回空。
   */
  listMrPipelines(projectPath: string, iid: number): Promise<GlPipeline[]>;
  listPipelineJobs(projectPath: string, pipelineId: number): Promise<GlJob[]>;
  /** 流水线的下游触发作业（bridge）；404 / 没取完抛 PortError（同作业列表，合入门靠它判）；没有流水线概念的托管端返回空 */
  listPipelineBridges(projectPath: string, pipelineId: number): Promise<GlBridge[]>;
  getJob(projectPath: string, jobId: number): Promise<GlJob | null>;
  /** pipeline 的 junit 汇总报告 */
  getPipelineTestReport(projectPath: string, pipelineId: number): Promise<GlTestReport | null>;
  /** job 产物里的单个文件；没有返回 null */
  getJobArtifactFile(projectPath: string, jobId: number, artifactPath: string): Promise<Uint8Array | null>;
  /** 某提交上某文件的元信息（content_sha256 / blob_id）；文件不存在返回 null */
  getFileMeta(projectPath: string, filePath: string, ref: string): Promise<GlFileMeta | null>;

  /** 溯源：提交详情、某文件某行的 blame、提交反查 MR */
  getCommit(projectPath: string, sha: string): Promise<GlCommit | null>;
  blame(projectPath: string, file: string, ref: string, range?: { start: number; end: number }): Promise<GlBlameRange[]>;
  listMrsForCommit(projectPath: string, sha: string): Promise<GlMr[]>;
}
