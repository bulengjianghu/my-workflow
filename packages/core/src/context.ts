import type { Actor } from "./domain/actor.ts";
import type { Db } from "./db/pool.ts";
import type { Ports } from "./ports/index.ts";
import type { PricingConfig } from "./modules/trail/pricing.ts";

/**
 * 架构台根地址与项目对应（融合 W2 G9；契约 X5）。类型归地基：方案档案的深链（modules/plan/arch-link.ts）反过来引用它，
 * 地基不依赖业务模块。
 */
export interface ArchDeskConfig {
  /** 架构台页面根地址，如 http://localhost:5720 */
  url: string;
  /** GIX 项目 key → 架构台项目 ID；没列的项目没有架构描述，不出深链 */
  projects: Record<string, string>;
}

/** 服务层需要的配置（由 server 从 ~/.gix3/config.yaml 组装；测试直接给）。 */
export interface CoreConfig {
  /** 服务对外地址，如 http://127.0.0.1:7331（拼图解链接用） */
  publicUrl: string;
  /** K3：合入门写到 GitLab 的审阅页链接前缀（默认 = publicUrl），如 http://127.0.0.1:7331 */
  reviewBaseUrl?: string;
  /** 数据目录（evidence/、explain/ 等），测试给临时目录 */
  dataDir: string;
  /** 领取默认时长（分钟），G4 = 120 */
  claimMinutes: number;
  /** 续期间隔（分钟），G4 = 30 */
  renewMinutes: number;
  /**
   * F3-D4：服务不是默认实例（数据目录不是 ~/.gix3 或端口不是 7331）时，next.command 里 `gix3 …` 命令前加的环境，
   * 如 `GIX3_HOME=/tmp/walk GIX3_URL=http://127.0.0.1:7339`；默认实例不给。
   */
  cliEnv?: string;
  /** 在途对账阈值（W3，G10）；不给用默认：未推送 4 小时、卡住 4 小时、绕过核对每 24 小时 */
  reconcile?: { unpushedHours?: number; stuckHours?: number; bypassEveryHours?: number };
  /** K2 费用估算价目表（元 / 百万 token）；不给用 modules/trail/pricing.ts 的默认表 */
  pricing?: PricingConfig;
  /** 融合 W2 G9：架构台根地址与项目对应（放行门页头「在架构台里看」深链）；不给就不出深链 */
  archDesk?: ArchDeskConfig;
}

export const defaultCoreConfig = (o: Partial<CoreConfig> & Pick<CoreConfig, "dataDir">): CoreConfig => ({
  publicUrl: "http://127.0.0.1:7331",
  claimMinutes: 120,
  renewMinutes: 30,
  ...o,
});

/** 进程级依赖：一个服务实例一份。 */
export interface ServiceDeps {
  db: Db;
  ports: Ports;
  config: CoreConfig;
  /** 当前时间（测试可注入固定时钟） */
  now(): Date;
}

/** 一次工具调用的上下文。 */
export interface ToolCtx {
  deps: ServiceDeps;
  actor: Actor;
  requestId: string | null;
  /** gix#10013：MCP 客户端每个请求自报的名字（HTTP User-Agent，如 claude-code/2.1.316、codex-mcp-client/0.169.0）；不是经 MCP 来的为空 */
  client?: string | null;
}
