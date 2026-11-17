#!/usr/bin/env node
import { createPool, DEFAULT_PRICING, defaultCoreConfig, migrate } from "@gix3/core";
import { createPorts } from "./adapters/index.ts";
import { bootLine, installExitReasonLog, waitForDb } from "./boot.ts";
import { createApp } from "./app.ts";
import { cliEnvOf, loadConfig } from "./config.ts";

/** 常驻服务入口：读配置 → 等数据库就绪 → 迁移 → 起 HTTP + /mcp；退出路径全部留因（L5）。 */
const log = (level: number, msg: string) => bootLine(level, msg);
installExitReasonLog(log);
try {
  const config = loadConfig(process.env, { ensureToken: true });
  await waitForDb({ connectionString: config.databaseUrl, log: (msg) => log(30, msg) });
  const r = await migrate(config.databaseUrl, config.schema);
  const db = createPool({ connectionString: config.databaseUrl, schema: config.schema === "public" ? undefined : config.schema });
  const app = await createApp({
    deps: {
      db,
      ports: createPorts(config),
      config: defaultCoreConfig({
        dataDir: config.home,
        publicUrl: config.publicUrl,
        ...(config.reviewBaseUrl ? { reviewBaseUrl: config.reviewBaseUrl } : {}),
        claimMinutes: config.claimMinutes,
        renewMinutes: config.renewMinutes,
        cliEnv: cliEnvOf(config),
        reconcile: { unpushedHours: config.reconcile.unpushedHours, stuckHours: config.reconcile.stuckHours, bypassEveryHours: config.reconcile.bypassEveryHours },
        ...(config.pricing ? { pricing: { models: { ...DEFAULT_PRICING.models, ...config.pricing.models }, remoteRunCny: config.pricing.remoteRunCny } } : {}),
      }),
      now: () => new Date(),
    },
    token: config.token,
    logLevel: config.logLevel,
    reconcileJob: config.reconcile.enabled ? { intervalMinutes: config.reconcile.intervalMinutes } : false,
  });
  app.log.info({ applied: r.applied }, "迁移完成");
  const close = async () => {
    await app.close();
    await db.end();
    process.exit(0);
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  await app.listen({ host: config.host, port: config.port });
} catch (e) {
  log(50, `gix3 启动失败，即将退出：${String((e as Error)?.stack ?? e).split("\n").slice(0, 6).join("\n")}`);
  process.exit(1);
}
