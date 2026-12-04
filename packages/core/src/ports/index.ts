import type { GitLabPort } from "./gitlab.ts";
import type { GitLocalPort } from "./git-local.ts";
import type { LocalSmokePort } from "./local-smoke.ts";
import type { RemotePort } from "./remote.ts";
import type { RunnerPort } from "./runner.ts";
import type { ReviewerPort } from "./reviewer.ts";
import type { ArchPort } from "./arch.ts";

export type * from "./gitlab.ts";
export type * from "./remote.ts";
export type * from "./local-smoke.ts";
export type * from "./git-local.ts";
export type * from "./runner.ts";
export type * from "./reviewer.ts";
export type * from "./arch.ts";
export { DEFAULT_REVIEWER_OPTIONS, REVIEW_EFFORTS } from "./reviewer.ts";

/** 服务层用到的全部外部依赖。生产由 server 装真实现，测试装 fakes/。 */
export interface Ports {
  gitlab: GitLabPort;
  /** GitHub 托管（GH-D1）：和 gitlab 同一个接口，按 project.forge 在 forge/index.ts 的 forgeOf 里选 */
  github: GitLabPort;
  remote: RemotePort;
  localSmoke: LocalSmokePort;
  gitLocal: GitLocalPort;
  /** 本机 runner（决策 R-D2） */
  runner: RunnerPort;
  /** 交叉审核拉起（gix#10006 / L-25） */
  reviewer: ReviewerPort;
  /** 执行机调架构台：说明书决定卡落盘、合入后过期检查（融合 W4） */
  arch: ArchPort;
}

export class PortError extends Error {
  readonly port: string;
  constructor(port: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortError";
    this.port = port;
  }
}
