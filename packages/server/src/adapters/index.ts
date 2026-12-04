import path from "node:path";
import type { Ports } from "@gix3/core";
import { expandHome, type ResolvedConfig } from "../config.ts";
import { GitLabHttp } from "./gitlab-http.ts";
import { GitHubHttp } from "./github-http.ts";
import { GitLocalCli } from "./git-local-cli.ts";
import { LocalSmokeFile } from "./local-smoke-file.ts";
import { LocalRunner } from "./local-runner.ts";
import { LocalReviewer } from "./local-reviewer.ts";
import { ArchExec } from "./arch-exec.ts";
import { RemoteMediactl } from "./remote-mediactl.ts";
import { unimplementedPorts } from "./unimplemented.ts";

/**
 * 生产用的外部依赖装配。真实现：
 * - gitlab-http.ts（W2）、remote-mediactl.ts（W2）、local-smoke-file.ts（W2）、git-local-cli.ts（W3）
 * 各自写好后在这里替换对应字段。
 */
const runnerEnv = (config: ResolvedConfig) => Object.fromEntries(Object.entries(config.runner.env).map(([k, v]) => [k, expandHome(v)]));

export function createPorts(config: ResolvedConfig): Ports {
  return {
    ...unimplementedPorts(),
    gitlab: new GitLabHttp({ host: config.gitlab.host, token: config.gitlab.token, baseUrl: config.gitlab.baseUrl }),
    // GH-D1：GitHub 托管；令牌文件的 ~ 展开
    github: new GitHubHttp({ host: config.github.host, token: config.github.token, tokenFile: config.github.tokenFile ? expandHome(config.github.tokenFile) : undefined, baseUrl: config.github.baseUrl }),
    remote: new RemoteMediactl({ exportRoot: path.join(config.home, "remote-export") }),
    localSmoke: new LocalSmokeFile(),
    gitLocal: new GitLocalCli(),
    // 融合 W1 收尾 G-7：执行机环境（如 ARCH_DESK）从 config.yaml 的 runner.env 来，路径里的 ~ 展开
    runner: new LocalRunner({ env: runnerEnv(config) }),
    // 融合 W4：执行机调架构台（说明书卡落盘、合入后过期检查），ARCH_DESK 同样从 runner.env 来
    arch: new ArchExec({ env: runnerEnv(config) }),
    reviewer: new LocalReviewer({
      mcpUrl: `http://127.0.0.1:${config.port}/mcp`,
      token: config.token,
      timeoutSec: config.review.timeoutMinutes * 60,
      codexBin: config.review.codexBin,
      claudeBin: config.review.claudeBin,
      codexModel: config.review.codexModel,
      claudeModel: config.review.claudeModel,
      models: config.review.models,
      glm: { ...config.review.glm, apiKeyFile: config.review.glm.apiKeyFile ? expandHome(config.review.glm.apiKeyFile) : null },
    }),
  };
}
