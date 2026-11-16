import type { ToolClient } from "../client.ts";

export interface CommandEnv {
  client: ToolClient;
  out(line: string): void;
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
