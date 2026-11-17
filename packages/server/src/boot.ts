import { Client } from "pg";

/** logger 就绪前 / 退出路径上的一行 JSON 日志（与 pino 输出同形，launchd 收进 server.log） */
export function bootLine(level: number, msg: string): void {
  try {
    console.log(JSON.stringify({ level, time: Date.now(), pid: process.pid, msg }));
  } catch {
    /* 退出路径上不再抛 */
  }
}

export interface WaitForDbOptions {
  connectionString: string;
  /** 最多尝试次数（含第一次），默认 60（× 默认间隔 ≈ 2 分钟；launchd KeepAlive 会在进程退出后再拉起） */
  attempts?: number;
  /** 每次尝试间隔毫秒，默认 2000 */
  intervalMs?: number;
  /** 单次连接超时毫秒，默认 3000 */
  connectTimeoutMs?: number;
  log?: (msg: string) => void;
}

/**
 * L5：启动先等数据库就绪再接活——Postgres 短暂重启时服务原地等待自愈，
 * 不再「连不上就裸崩」。每次尝试独立建连；超上限抛「数据库一直未就绪」（调用方留因后退出）。
 */
export async function waitForDb(o: WaitForDbOptions): Promise<void> {
  const attempts = o.attempts ?? 60;
  const intervalMs = o.intervalMs ?? 2000;
  const log = o.log ?? (() => {});
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const client = new Client({ connectionString: o.connectionString, connectionTimeoutMillis: o.connectTimeoutMs ?? Math.min(intervalMs, 3000) });
    try {
      await client.connect();
      await client.end();
      if (attempt > 1) log(`数据库已就绪（第 ${attempt} 次尝试）`);
      return;
    } catch (e) {
      lastErr = e;
      log(`数据库还没就绪（第 ${attempt}/${attempts} 次）：${String((e as Error)?.message ?? e).split("\n")[0]}`);
      try {
        await client.end();
      } catch {
        /* 连接没建起来 */
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  throw new Error(`数据库一直未就绪（尝试 ${attempts} 次）：${String((lastErr as Error)?.message ?? lastErr ?? "未知错误").split("\n")[0]}`);
}

export interface ExitReasonOptions {
  /** 默认 process.exit；测试注入拦截，避免真退出测试进程 */
  exit?: (code: number) => void;
}

/**
 * L5：退出必留原因——未捕获异常 / 未处理的 rejection 写日志后退出（非 0）；
 * SIGTERM / SIGINT 写「收到信号」（关闭流程由入口自己的处理器接手）；
 * 真正退出时经 exit 钩子补一条「进程退出 code=N」（同步写，pino 异步缓冲这时不可靠）。
 * 返回卸载函数，测试用完摘掉，不留全局副作用。
 */
export function installExitReasonLog(log: (level: number, msg: string) => void, o: ExitReasonOptions = {}): () => void {
  const exit = o.exit ?? ((code: number) => process.exit(code));
  const detail = (e: unknown): string => String((e as Error)?.stack ?? e).split("\n").slice(0, 4).join("\n");
  const onUncaught = (e: unknown) => {
    log(50, `未捕获异常，即将退出：${detail(e)}`);
    exit(1);
  };
  const onRejection = (e: unknown) => {
    log(50, `未处理的 rejection，即将退出：${detail(e)}`);
    exit(1);
  };
  const onSigterm = () => log(30, "收到 SIGTERM，开始关闭");
  const onSigint = () => log(30, "收到 SIGINT，开始关闭");
  const onExit = (code: number) => bootLine(30, `进程退出 code=${code}`);
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onRejection);
  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);
  process.on("exit", onExit);
  return () => {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onRejection);
    process.off("SIGTERM", onSigterm);
    process.off("SIGINT", onSigint);
    process.off("exit", onExit);
  };
}

/**
 * 审核批次 66486bf3【高】：启动尚未完成（等数据库等）时收到 SIGTERM / SIGINT 要能立刻退出——
 * 只要挂了信号监听，Node 默认「收到即退出」就被取消；优雅关闭处理器要到服务就绪后才挂，
 * 这段窗口里信号若只写日志不退出，launchctl stop / Ctrl+C 都停不掉等库中的服务。
 * 服务就绪后由入口卸载本处理器、换成优雅关闭。返回卸载函数。
 */
export function installBootSignalExit(log: (level: number, msg: string) => void, o: ExitReasonOptions = {}): () => void {
  const exit = o.exit ?? ((code: number) => process.exit(code));
  const on = (sig: string) => () => {
    log(30, `收到 ${sig}，启动尚未完成，直接退出`);
    exit(0);
  };
  const onSigterm = on("SIGTERM");
  const onSigint = on("SIGINT");
  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);
  return () => {
    process.off("SIGTERM", onSigterm);
    process.off("SIGINT", onSigint);
  };
}
