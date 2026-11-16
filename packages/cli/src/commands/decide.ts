import type { Command } from "./types.ts";

/** gix3 decide K-12 --answer q1=a ... [--text 回答] --confirm|--revise|--shelve|--reject [--reason ...] [--project key]：人在命令行拍板（via=cli）。 */
export const decide: Command = {
  name: "decide",
  summary: "拍板一张卡：gix3 decide K-12 --answer q1=a --confirm | --revise/--reject --reason ... | --shelve",
  async run(args, { client, out }) {
    const code = args.find((a) => /^K-\d+$/i.test(a));
    const answers: Record<string, string> = {};
    const decisions: string[] = [];
    let reason: string | undefined;
    let text: string | undefined;
    let project = process.env.GIX3_PROJECT;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--answer" || a === "-a") {
        const kv = args[++i] ?? "";
        const eq = kv.indexOf("=");
        if (eq <= 0) return out(`--answer 要写成 题号=选项，如 q1=a（收到「${kv}」）`), 1;
        answers[kv.slice(0, eq)] = kv.slice(eq + 1);
      } else if (a === "--reason" || a === "-r") reason = args[++i];
      else if (a === "--text" || a === "-t") text = args[++i];
      else if (a === "--project") project = args[++i];
      else if (["--confirm", "--revise", "--shelve", "--reject"].includes(a)) decisions.push(a.slice(2));
    }
    if (!code || decisions.length !== 1) return out("用法：gix3 decide K-12 [--answer q1=a ...] [--text 回答] --confirm|--revise|--shelve|--reject [--reason 理由] [--project key]"), 1;
    const env = await client.call("card_decide", { card: code.toUpperCase(), decision: decisions[0], answers, ...(reason ? { reason } : {}), ...(text ? { text } : {}), via: "cli", ...(project ? { project } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const d = env.data as { card: string; status: string; task: string | null };
    out(`${d.card} → ${d.status}${d.task ? ` · ${d.task}` : ""}`);
    if (env.next) out(`下一步：${env.next.text}${env.next.command ? `\n复制指令：${env.next.command}` : ""}`);
    return 0;
  },
};
