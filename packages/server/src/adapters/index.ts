import type { Ports } from "@gix3/core";
import type { ResolvedConfig } from "../config.ts";
import { unimplementedPorts } from "./unimplemented.ts";

/**
 * 生产用的外部依赖装配。真实现：
 * - gitlab-http.ts（W2）、remote-mediactl.ts（W2）、local-smoke-file.ts（W2）、git-local-cli.ts（W3）
 * 各自写好后在这里替换对应字段。
 */
export function createPorts(_config: ResolvedConfig): Ports {
  return { ...unimplementedPorts() };
}
