import type { GitLabPort } from "./gitlab.ts";
import type { GitLocalPort } from "./git-local.ts";
import type { LocalSmokePort } from "./local-smoke.ts";
import type { RemotePort } from "./remote.ts";
import type { RunnerPort } from "./runner.ts";

export type * from "./gitlab.ts";
export type * from "./remote.ts";
export type * from "./local-smoke.ts";
export type * from "./git-local.ts";
export type * from "./runner.ts";

/** 服务层用到的全部外部依赖。生产由 server 装真实现，测试装 fakes/。 */
export interface Ports {
  gitlab: GitLabPort;
  remote: RemotePort;
  localSmoke: LocalSmokePort;
  gitLocal: GitLocalPort;
  /** 本机 runner（决策 R-D2） */
  runner: RunnerPort;
}

export class PortError extends Error {
  readonly port: string;
  constructor(port: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortError";
    this.port = port;
  }
}
