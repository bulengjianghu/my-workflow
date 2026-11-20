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
  /** 审核者每次调 gix3 要带的 sessionId（GIX 发的；意见 / 回执据此归到这次审核，精简改造 B2 起不再发专用令牌） */
  sessionId: string;
  repoPath: string;
  commit: string;
  prompt: string;
  /** 临时副本与输出文件的父目录（数据目录下） */
  workRoot: string;
  /** gix#10016：这一轮按开工约定的审法用的模型（不给 = 服务配置里的默认） */
  model?: string | null;
  /** gix#10016：这一轮的推理强度（low / medium / high / xhigh / max；不给 = 命令行自己的默认值） */
  effort?: string | null;
}

/** gix#10016：本机能选的审核者、模型和推理强度（开始门「怎么审」只列这些）；efforts 为空 = 这一种设不了强度 */
export type ReviewerOptions = Partial<Record<ReviewerKind, { models: string[]; efforts: string[]; default_model: string | null }>>;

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
  /** gix#10016：本机配了哪几种审核者、各能选什么模型和推理强度（不实现 = 用 DEFAULT_REVIEWER_OPTIONS） */
  options?(): ReviewerOptions;
}

/** 推理强度（Claude Code --effort / Codex model_reasoning_effort 都认这五档，11-20 按本机 claude 2.1.316、codex 0.169 核实） */
export const REVIEW_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** 没配时的默认可选项：codex / claude 能设强度；glm 走 Claude Code 改地址，智谱后端认不认 --effort 没核实，不给配强度 */
export const DEFAULT_REVIEWER_OPTIONS: ReviewerOptions = {
  codex: { models: [], efforts: [...REVIEW_EFFORTS], default_model: null },
  claude: { models: ["opus", "sonnet"], efforts: [...REVIEW_EFFORTS], default_model: "opus" },
};
