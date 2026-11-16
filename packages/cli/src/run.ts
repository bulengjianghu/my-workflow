import { COMMANDS } from "./commands/index.ts";
import type { CommandEnv } from "./commands/types.ts";

export function usage(): string {
  return ["用法：gix3 <命令> [参数]", "", ...COMMANDS.map((c) => `  ${c.name.padEnd(8)} ${c.summary}`)].join("\n");
}

/** 分派子命令，返回退出码。 */
export async function run(argv: string[], env: CommandEnv): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "-h" || name === "--help") {
    env.out(usage());
    return name ? 0 : 1;
  }
  const cmd = COMMANDS.find((c) => c.name === name);
  if (!cmd) {
    env.out(`没有这个命令：${name}\n\n${usage()}`);
    return 1;
  }
  return cmd.run(rest, env);
}
