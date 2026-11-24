/**
 * 执行机调架构台（融合 W4）：两件事都在跑 GIX 的这台机器上做，架构台检出目录沿用执行机环境 `runner.env.ARCH_DESK`。
 * - apply：G10 说明书决定卡人决定「同意」后，在架构台仓库执行 `arch own` / `arch baseline`（契约 X6 §6.5），
 *   直接提交到描述分支（ARCH_DESK 当前检出的分支），提交说明带 `GIX-Card: K-n`（P4 = A）。
 * - stale：G11 合入后在目标分支的新头上跑 `arch stale`（55 号 X10），只读。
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
}

export interface ArchApplyRequest {
  /** 架构台项目 ID */
  archProject: string;
  /** 按序执行；空 = 不执行（调用方不会这样调） */
  after: Array<"own" | "baseline">;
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

export interface ArchPort {
  apply(req: ArchApplyRequest): Promise<ArchApplyRecord>;
  stale(req: ArchStaleRequest): Promise<ArchStaleRecord>;
}
