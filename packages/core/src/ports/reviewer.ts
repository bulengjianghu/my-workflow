/**
 * 交叉审核拉起接口（gix#10006 / L-25）：在本机仓库为某提交建临时只读副本（detached worktree），
 * 无界面拉起审核者（codex exec / claude -p），等它结束，原样记下输出。端口只执行和记录，不判定。
 * 真实现：packages/server/src/adapters/local-reviewer.ts。
 */

export type ReviewerKind = "codex" | "claude" | "glm";

export interface ReviewerRequest {
  /** review_run.id（临时目录名用） */
  runId: string;
  reviewer: ReviewerKind;
  /** 审核者每次调 gix3 要带的 sessionId（GIX 发的） */
  sessionId: string;
  repoPath: string;
  commit: string;
  prompt: string;
  /** 这一次审核专用的令牌：审核者拿它连 gix3 MCP（服务端据此认出这次审核）；不是服务主令牌 */
  token: string;
  /** 临时副本与输出文件的父目录（数据目录下） */
  workRoot: string;
}

export interface ReviewerRecord {
  started_at: string;
  finished_at: string;
  /** 实际执行的命令（不含令牌） */
  command: string[];
  exit_code: number | null;
  timed_out: boolean;
  /** 审核者最后的完整回复（codex -o 文件 / claude 的 result） */
  output: string;
  stdout: string;
  stderr: string;
  worktree: { path: string; created: boolean; removed: boolean };
  /** 前提不满足（仓库 / 提交 / 副本 / 命令不存在 / 缺密钥）：有值即没跑成 */
  env_error: string | null;
}

export interface ReviewerPort {
  review(req: ReviewerRequest): Promise<ReviewerRecord>;
}
