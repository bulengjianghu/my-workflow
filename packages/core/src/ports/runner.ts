import type { RunSpec } from "../domain/entities.ts";

/**
 * 本机 runner 接口（决策 R-D2）：在本机仓库为某提交建临时干净 git worktree，按检查项登记的命令执行，原样记下发生了什么。
 * 端口只执行和记录，不判通过与否（判定在 core/modules/runner/judge.ts）。
 * 真实现：packages/server/src/adapters/local-runner.ts（git / bash 子进程，全部带超时，跑完删 worktree）。
 */

export interface RunnerRequest {
  /** 本次执行的 id（worktree 目录名用） */
  runId: string;
  /** 本机仓库（project.local_repo_path） */
  repoPath: string;
  /** 要验的提交（MR 头提交，全长） */
  commit: string;
  /** 本机没有这个提交时用来 fetch 合入请求的头提交引用（默认 refs/merge-requests/<iid>/head；GitHub 项目由 mrHeadRef 指定，GH-D6） */
  mrIid: number | null;
  /** 兜底 fetch 用的远端引用（forge/index.ts 的 mrHeadRef 给：GitHub 是 refs/pull/<n>/head）；不给 = GitLab 的写法 */
  mrHeadRef?: string;
  spec: RunSpec;
  /** 判据里 tests 涉及的测试文件（与 spec.test_files 合并后记哈希） */
  testFiles: string[];
  /** 临时 worktree 的父目录（数据目录下） */
  workRoot: string;
  /** 融合 W1 收尾 G-8：合入请求目标分支的引用（本地托管 = 分支名，GitLab = origin/<分支>），注入成 $GIX_TARGET_REF；解析得到时另注入 $GIX_TARGET_SHA */
  targetRef?: string | null;
  /** 融合 W2 G7：约定里的草图原文；有就写成临时文件（worktree 外），路径注入成 $GIX_SKETCH */
  sketch?: string | null;
}

export interface RunnerStep {
  phase: "probe" | "setup" | "run";
  /** 命令原文（不含 shell_init） */
  command: string;
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  /** 进程没起来（如 bash 不存在） */
  spawn_error: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
}

export interface RunnerRecord {
  commit: string;
  started_at: string;
  finished_at: string;
  /** 本机缺提交时的 fetch */
  fetch: { needed: boolean; ok: boolean; detail: string | null };
  worktree: {
    path: string;
    created: boolean;
    /** worktree 里实际检出的提交 */
    head: string | null;
    /** 刚建好时 git status 是否干净（含未跟踪文件） */
    clean_before: boolean | null;
    /** 跑完后被改动的已跟踪文件（git status --porcelain --untracked-files=no） */
    dirty_after: string[];
    removed: boolean;
  };
  linked: Array<{ path: string; target: string; mtime: string | null }>;
  /** 工具版本（node / npm / pnpm / git / os …，取不到为 null） */
  env: Record<string, string | null>;
  steps: RunnerStep[];
  test_files: Array<{ path: string; sha256: string | null }>;
  junit: { path: string; xml: string | null; truncated: boolean } | null;
  /** TAP 逐用例报告（node --test / vitest --reporter=tap 重定向成的文件；gix#10002） */
  tap: { path: string; content: string | null; truncated: boolean } | null;
  /** 融合 W2 G7：spec.sketch_check 指的草图核对 JSON（arch sketch-check --json 的输出） */
  sketch_check?: { path: string; content: string | null; truncated: boolean } | null;
  /** 融合 W1 收尾 G-8：注入的目标分支与它在本机仓库里的提交（解析不到为 null） */
  target?: { ref: string; sha: string | null } | null;
  /** 融合 W1 收尾 G-6：requires.env 里指向 git 目录的变量 → 该目录 HEAD 提交（不是 git 目录的不记） */
  env_refs?: Record<string, string>;
  /** 前提不满足（仓库 / 提交 / worktree / 软链 / shell_init / 缺命令 / 缺环境变量 / 缺文件）：有值即环境异常 */
  env_error: string | null;
}

export interface RunnerPort {
  run(req: RunnerRequest): Promise<RunnerRecord>;
}
