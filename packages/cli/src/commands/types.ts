import type { ClientConfig, ToolClient } from "../client.ts";

export interface CommandEnv {
  client: ToolClient;
  out(line: string): void;
  /** 过程性输出（补发进度等）：缺省 console.error；结果 JSON 走 out，两者分开便于脚本解析 */
  err?(line: string): void;
  /** 命令行配置（baseUrl / token / actor）：缺省由 call / queue 自己按环境加载；测试注入用 */
  config?: ClientConfig;
  /** 时钟（gix3 wait 用）：缺省真实时间；测试注入 */
  clock?: { now(): number; sleep(ms: number): Promise<void> };
}

export interface Command {
  name: string;
  summary: string;
  run(args: string[], env: CommandEnv): Promise<number>;
}

/** 尚未实现的命令（W1 / W4 填） */
export const todo = (name: string, summary: string, owner: string): Command => ({
  name,
  summary,
  async run(_args, { out }) {
    out(`${name} 尚未实现（${owner}）`);
    return 2;
  },
});
