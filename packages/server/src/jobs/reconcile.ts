import type { FastifyBaseLogger } from "fastify";
import { reconcileAll, type ServiceDeps } from "@gix3/core";

/**
 * 在途对账定时任务（G10）：默认每 30 分钟跑一次 reconcileAll（同步 MR 状态、生成 / 关闭提醒；绕过核对每天一次，由 reconcile 自己按上次扫描时间判）。
 * 上一次没跑完不叠跑；出错只记日志。HTTP 手动触发走工具 reconcile_run（POST /api/reconcile/run）。
 */
export interface ReconcileJobOptions {
  intervalMinutes: number;
  /** 测试用：直接给毫秒间隔 */
  intervalMs?: number;
  /** 启动后先跑一次（默认 true） */
  runOnStart?: boolean;
}

export function startReconcileJob(deps: ServiceDeps, o: ReconcileJobOptions, log?: FastifyBaseLogger): { stop(): void; runOnce(): Promise<void> } {
  let running = false;
  const runOnce = async () => {
    if (running) return;
    running = true;
    try {
      const out = await reconcileAll(deps, deps.config.reconcile ?? {});
      log?.info({ projects: out.map((p) => ({ project: p.project, opened: p.opened.length, resolved: p.resolved.length, errors: p.errors.length })) }, "在途对账完成");
    } catch (e) {
      log?.error({ err: e }, "在途对账失败");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void runOnce(), o.intervalMs ?? o.intervalMinutes * 60000);
  timer.unref();
  if (o.runOnStart !== false) setTimeout(() => void runOnce(), 0).unref();
  return { stop: () => clearInterval(timer), runOnce };
}
