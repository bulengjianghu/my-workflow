/**
 * 同一本机仓库上会改 git 元数据的操作串行（worktree 增删、本地合入改分支指针）：
 * 本机 runner 与本地托管合入共用这一把锁（决策 LF-D5）。只管本进程；跨进程靠 git 自己的锁和 update-ref 比较交换。
 */
const repoLocks = new Map<string, Promise<unknown>>();

export function withRepoLock<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  const prev = repoLocks.get(repo) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  repoLocks.set(
    repo,
    next.catch(() => undefined),
  );
  return next;
}
