import type { Command } from "./types.ts";

/**
 * gix3 question <项目> <任务> <文字…> [--anchor kind:ref]：人在放行门追问（S7），生成 Q-n，推给领任务的智能体。
 * kind = check | plan | intent | deviation | file，如 --anchor check:C2、--anchor plan:3、--anchor file:src/a.ts。
 */
const USAGE = "用法：gix3 question <项目> <任务> <问题> [--anchor check:C2|plan:3|intent:…|deviation:…|file:路径]";
const KINDS = ["check", "plan", "intent", "deviation", "file"];

export const question: Command = {
  name: "question",
  summary: "放行门追问：gix3 question <项目> <任务> <问题> [--anchor kind:ref]",
  async run(args, { client, out }) {
    let anchorRaw: string | undefined;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--anchor") anchorRaw = args[++i];
      else pos.push(args[i]!);
    }
    const [project, task, ...words] = pos;
    const text = words.join(" ").trim();
    if (!project || !task || !text) return out(USAGE), 1;
    let anchor: { kind: string; ref: string } | undefined;
    if (anchorRaw !== undefined) {
      const k = anchorRaw.indexOf(":");
      const kind = k > 0 ? anchorRaw.slice(0, k) : "";
      const ref = k > 0 ? anchorRaw.slice(k + 1).trim() : "";
      if (!KINDS.includes(kind) || !ref) return out(`--anchor 要写成 kind:ref，kind 取 ${KINDS.join(" / ")}（收到「${anchorRaw}」）\n${USAGE}`), 1;
      anchor = { kind, ref };
    }
    const env = await client.call("review_question", { project, task, text, ...(anchor ? { anchor } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const d = env.data as { question: string; task: string };
    out(`已追问 ${d.question} · ${d.task}`);
    if (env.next) out(`下一步：${env.next.text}`);
    return 0;
  },
};
