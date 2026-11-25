import type { ArchAfter, ArchModuleSummary } from "./desk-contract.ts";

/**
 * 执行机调架构台（融合 W4）：两件事都在跑 GIX 的这台机器上做，架构台检出目录沿用执行机环境 `runner.env.ARCH_DESK`。
 * - apply：G10 说明书决定卡人决定「同意」后，在架构台仓库执行 `arch own` / `arch baseline` / `arch review`（契约 X6 §6.5；命令参数见 ports/desk-contract.ts），
 *   直接提交到描述分支（ARCH_DESK 当前检出的分支），提交说明带 `GIX-Card: K-n`（P4 = A）。
 * - diff：卡上人拥有的文件没附 diff 时（57 号 C-2），在描述仓库里算 `git diff` 给人看；落盘前 apply 再算一次核对。
 * - stale：G11 合入后在目标分支的新头上跑 `arch stale`（55 号 X10），只读。
 * - archive：G11 合入后对任务都合入了的设计跑 `arch sketch archive <设计>`（X10「合入后尝试归档」，C-8），有改动就提交。
 * - taskCommits：65 号 C-1，在描述分支上找 / 核对带 `GIX-Task: <任务号>` 的提交（说明书类任务的完成证据），只读。
 * 端口只执行和记录；判「要不要执行」「建不建任务」在 core/modules/arch。
 * 真实现：packages/server/src/adapters/arch-exec.ts（git / npm 子进程，全部带超时）。
 */

export interface ArchStep {
  /** 给人看的命令（不含环境变量与路径） */
  command: string;
  exit_code: number | null;
  timed_out: boolean;
  spawn_error: string | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
}

export interface ArchOwnedFile {
  /** 相对描述目录（model/<项目>/）的路径 */
  path: string;
  change: "added" | "modified" | "removed";
  /** unified diff（可以只有 @@ 块，没有 ---/+++ 头） */
  diff?: string;
  /** 57 号 C-2：卡上没附 diff、执行机出卡时算给人看的那份；落盘前再算一次，不一样就不落盘 */
  shown_diff?: string;
}

export interface ArchApplyRequest {
  /** 架构台项目 ID */
  archProject: string;
  /** 按序执行；空 = 不执行（调用方不会这样调） */
  after: ArchAfter[];
  /** after 含 review 时复核哪些模块（57 号 C-1） */
  modules?: string[];
  /** 卡上的文件：只登记这些（P8）；卡外的描述文件有未提交改动就不执行 */
  files: ArchOwnedFile[];
  /** 提交说明全文（首行 + 空行 + GIX-Card 等） */
  message: string;
  /** 被描述项目的本机仓库（注入 ARCH_SOURCE_ROOT_<项目>，baseline 要读源码）；没有为 null */
  sourceRoot: string | null;
}

export interface ArchApplyRecord {
  /** 执行过的命令（给人看） */
  commands: string[];
  steps: ArchStep[];
  /** 架构台仓库名（git 顶层目录名） */
  repo: string | null;
  /** 描述分支（ARCH_DESK 当前检出的分支） */
  branch: string | null;
  /** 执行机提交的提交号；没有要提交的改动时为 null */
  commit: string | null;
  /** 最后一条命令的退出码；没跑到命令为 null */
  exit: number | null;
  /** 提交了哪些文件（仓库根相对） */
  files: string[];
  /** 没做成：env 环境（没有 ARCH_DESK、不是 git 仓库、分支游离）/ diff 卡上的改动对不上 / outside 卡外还有未确认的改动 / command 命令失败 / commit 提交失败 */
  error: { code: "env" | "diff" | "outside" | "command" | "commit"; message: string } | null;
}

export interface ArchStaleRequest {
  archProject: string;
  /** 被描述项目的本机仓库（ARCH_SOURCE_ROOT_<项目>） */
  repoPath: string;
  base: string;
  head: string;
}

export interface ArchStaleRecord {
  step: ArchStep | null;
  /** stdout 里的 JSON（解析不了为 null） */
  json: unknown;
  /** $ARCH_DESK 检出的提交（只记不钉，同 X3 §0.1） */
  arch_desk_commit: string | null;
  /** 前提不满足（没有 ARCH_DESK、命令不在）：有值即环境异常 */
  env_error: string | null;
}

export interface ArchDiffRequest {
  archProject: string;
  files: Array<{ path: string; change: "added" | "modified" | "removed" }>;
}

export interface ArchDiffRecord {
  /** 每个文件：diff 原文（路径相对描述目录）；算不出时 diff 为 null、error 写原因 */
  files: Array<{ path: string; diff: string | null; error: string | null }>;
  /** 整体没算成（没有 ARCH_DESK 等） */
  error: string | null;
}

export interface ArchArchiveRequest {
  archProject: string;
  /** 设计 ID（source.design 去掉 @<版本>） */
  design: string;
  /** 提交说明全文 */
  message: string;
  sourceRoot: string | null;
}

export interface ArchTaskCommitsRequest {
  archProject: string;
  /** 任务号（项目#iid），提交说明里要有一行 `GIX-Task: <任务号>` */
  task: string;
  /** 智能体汇报的提交号：只核这些；不给 = 在描述分支上找（最近的若干个） */
  commits?: string[];
}

export interface ArchTaskCommit {
  sha: string;
  subject: string;
  /** 提交时间（ISO） */
  at: string | null;
  /** 执行机自己做的提交（带 GIX-Card / GIX-Design） */
  runner: boolean;
}

export interface ArchTaskCommitsRecord {
  repo: string | null;
  /** 描述分支（ARCH_DESK 当前检出的分支） */
  branch: string | null;
  /** 在描述分支上、带这一行的提交，新的在前 */
  commits: ArchTaskCommit[];
  /** 汇报的提交号里没认的，和原因（不在描述分支上 / 没有这一行 / 仓库里没有） */
  rejected: Array<{ commit: string; why: string }>;
  /** 整体没查成（没有 ARCH_DESK 等） */
  error: string | null;
}

/** 第三轮 S2：查模块一句话（只读） */
export interface ArchSummaryRequest {
  archProject: string;
  ids: string[];
  /** 约定草图原文（有就带：架构台按它返回约定新建的模块，契约 S2.3） */
  sketch?: string | null;
}
export interface ArchSummaryRecord {
  modules: ArchModuleSummary[];
  /** 项目首页路径（`/#/p/<项目>`，不含根地址）；没给为 null */
  home?: string | null;
  /** 没查成（没有 ARCH_DESK、命令不在、超时、返回认不出）；查成了为 null */
  error: string | null;
}

export interface ArchPort {
  apply(req: ArchApplyRequest): Promise<ArchApplyRecord>;
  diff(req: ArchDiffRequest): Promise<ArchDiffRecord>;
  stale(req: ArchStaleRequest): Promise<ArchStaleRecord>;
  /** 三关不过 = error.code command（不提交）；记录形状同 apply */
  archive(req: ArchArchiveRequest): Promise<ArchApplyRecord>;
  /** 65 号 C-1：描述分支上带 GIX-Task 的提交（只读） */
  taskCommits(req: ArchTaskCommitsRequest): Promise<ArchTaskCommitsRecord>;
  /** 第三轮 S2：模块的名字、一句话、层、父模块、深链（只读；失败不抛，写 error） */
  summary(req: ArchSummaryRequest): Promise<ArchSummaryRecord>;
}
