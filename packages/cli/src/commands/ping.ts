import type { Command } from "./types.ts";

export const ping: Command = {
  name: "ping",
  summary: "连通性自检（调 ping 工具）",
  async run(args, { client, out }) {
    const env = await client.call("ping", args[0] ? { echo: args[0] } : {});
    if (!env.ok) {
      out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`);
      return 1;
    }
    out(JSON.stringify(env.data));
    return 0;
  },
};
