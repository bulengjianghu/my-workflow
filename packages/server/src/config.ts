import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";

export const expandHome = (p: string): string => (p === "~" || p.startsWith("~/") ? path.join(homedir(), p.slice(1)) : p);

/** ~/.gix3/config.yaml 的形状；全部可省。 */
export const ConfigFile = z.object({
  port: z.number().int().min(1).max(65535).default(7331),
  /** 只监听本机 */
  host: z.literal("127.0.0.1").default("127.0.0.1"),
  databaseUrl: z.string().default("postgres://gix3_app:gix3_app_dev@127.0.0.1:5432/gix3"),
  /** 业务 schema，默认 public */
  schema: z.string().regex(/^[a-z_][a-z0-9_]*$/).default("public"),
  publicUrl: z.string().optional(),
  /** K3：合入门写到 GitLab 的审阅页链接前缀（commit status target_url / MR 备注）；不写用 publicUrl */
  reviewBaseUrl: z.string().optional(),
  /** 个人令牌；不写则用 <home>/token（首次启动生成，0600） */
  token: z.string().optional(),
  claimMinutes: z.number().int().positive().default(120),
  renewMinutes: z.number().int().positive().default(30),
  gitlab: z
    .object({
      host: z.string().default("gitlab.iptco.me"),
      /** API 根地址，默认 https://<host>/api/v4；只给本机验证 / 演示指向假 GitLab 用 */
      baseUrl: z.string().url().optional(),
      /** 不写则由 W2 适配器按 `glab config get token --host <host>` 取 */
      token: z.string().optional(),
    })
    .default({ host: "gitlab.iptco.me" }),
  /**
   * GitHub 托管（GH-D1）：forge = github 的项目走它。host 默认 github.com，企业版写自己的域名。
   * 令牌写 token，或 tokenFile 指向一个 0600 的文件（推荐，和 review.glm.apiKeyFile 同一个做法）；都不写才试 `gh auth token`。
   */
  github: z
    .object({
      host: z.string().default("github.com"),
      /** API 根地址，默认 https://api.github.com（企业版 https://<host>/api/v3）；只给本机验证指向假 GitHub 用 */
      baseUrl: z.string().url().optional(),
      token: z.string().optional(),
      tokenFile: z.string().optional(),
    })
    .default({ host: "github.com" }),
  /** 在途对账（W3，G10）：定时间隔与阈值 */
  reconcile: z
    .object({
      enabled: z.boolean().default(true),
      intervalMinutes: z.number().positive().default(30),
      unpushedHours: z.number().positive().default(4),
      stuckHours: z.number().positive().default(4),
      bypassEveryHours: z.number().positive().default(24),
    })
    .default({ enabled: true, intervalMinutes: 30, unpushedHours: 4, stuckHours: 4, bypassEveryHours: 24 }),
  /**
   * K2 费用估算价目表（元 / 百万 token）：models 按「模型名包含匹配串」取最长的，和默认表合并（同名覆盖）；
   * remoteRunCny = Remote 真机跑一次估多少钱（统计「验证复用省下的花费」用）
   */
  pricing: z
    .object({
      models: z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), cacheRead: z.number().nonnegative(), cacheWrite: z.number().nonnegative() })).default({}),
      remoteRunCny: z.number().nonnegative().nullable().default(null),
    })
    .optional(),
  /** gix#10006 / L-25 交叉审核拉起：超时、各审核者用的模型与命令；GLM 走 Claude Code 改地址，密钥放文件 */
  review: z
    .object({
      timeoutMinutes: z.number().positive().default(20),
      codexBin: z.string().default("codex"),
      claudeBin: z.string().default("claude"),
      codexModel: z.string().nullable().default(null),
      claudeModel: z.string().default("opus"),
      /** gix#10016：开始门「怎么审」里各审核者可选的模型（空 = 只能用默认）；推理强度 codex / claude 都可设，glm 不给设 */
      models: z
        .object({ codex: z.array(z.string()).default([]), claude: z.array(z.string()).default(["opus", "sonnet"]), glm: z.array(z.string()).default([]) })
        .default({ codex: [], claude: ["opus", "sonnet"], glm: [] }),
      glm: z
        .object({
          baseUrl: z.string().url().default("https://open.bigmodel.cn/api/anthropic"),
          apiKeyFile: z.string().nullable().default(null),
          model: z.string().nullable().default(null),
        })
        .default({ baseUrl: "https://open.bigmodel.cn/api/anthropic", apiKeyFile: null, model: null }),
    })
    .default({ timeoutMinutes: 20, codexBin: "codex", claudeBin: "claude", codexModel: null, claudeModel: "opus", models: { codex: [], claude: ["opus", "sonnet"], glm: [] }, glm: { baseUrl: "https://open.bigmodel.cn/api/anthropic", apiKeyFile: null, model: null } }),
  /**
   * 融合 W1 收尾 G-7：执行机（本机 runner）环境。env 给每次执行加的环境变量（如 ARCH_DESK: ~/…/h5p-arch-desk），
   * 检查项的 run.env 不写死本机路径，由这里给；值里开头的 ~ 会展开。
   */
  runner: z
    .object({ env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}) })
    .default({ env: {} }),
  /**
   * 融合 W2 G9：架构台（放行门页头「在架构台里看」深链）。url = 架构台页面根地址（如 http://localhost:5720）；
   * projects = GIX 项目 key → 架构台项目 ID（没列的项目不出深链）。不配就不出深链。
   */
  archDesk: z
    .object({ url: z.string().url(), projects: z.record(z.string(), z.string()).default({}) })
    .optional(),
  logLevel: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});
export type ConfigFile = z.infer<typeof ConfigFile>;

export interface ResolvedConfig extends Omit<ConfigFile, "token" | "publicUrl"> {
  /** 数据目录（config.yaml、token、evidence/、explain/、logs/） */
  home: string;
  publicUrl: string;
  token: string;
}

/**
 * 读 <home>/config.yaml（home 默认 ~/.gix3，GIX3_HOME 覆盖），缺文件全取默认；GIX3_PORT / GIX3_DATABASE_URL 覆盖。
 * ensureToken=true 时没有令牌就在 <home>/token 生成一个（只给常驻服务用；测试直接构造 ResolvedConfig）。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, opts: { ensureToken?: boolean } = {}): ResolvedConfig {
  const home = expandHome(env.GIX3_HOME ?? "~/.gix3");
  const file = path.join(home, "config.yaml");
  const raw = (existsSync(file) ? (YAML.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null) : null) ?? {};
  if (env.GIX3_PORT) raw.port = Number(env.GIX3_PORT);
  if (env.GIX3_DATABASE_URL) raw.databaseUrl = env.GIX3_DATABASE_URL;
  const cfg = ConfigFile.parse(raw);
  const tokenFile = path.join(home, "token");
  let token = cfg.token ?? (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
  if (!token && opts.ensureToken) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    token = `gix3_${randomBytes(24).toString("base64url")}`;
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(tokenFile, 0o600);
  }
  return { ...cfg, home, token, publicUrl: cfg.publicUrl ?? `http://127.0.0.1:${cfg.port}` };
}

/**
 * F3-D4：服务不是默认实例（数据目录 ≠ ~/.gix3 或端口 ≠ 7331）时，给 next.command 里 `gix3 …` 命令前加的环境：
 * GIX3_HOME（CLI 从这里读令牌）、GIX3_URL（CLI 直连这个端口）。默认实例返回 undefined。
 */
export function cliEnvOf(c: { home: string; port: number }): string | undefined {
  const q = (v: string) => (/^[\w./:@-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
  const parts: string[] = [];
  if (path.resolve(c.home) !== path.join(homedir(), ".gix3")) parts.push(`GIX3_HOME=${q(c.home)}`);
  if (c.port !== 7331) parts.push(`GIX3_URL=http://127.0.0.1:${c.port}`);
  return parts.length ? parts.join(" ") : undefined;
}
