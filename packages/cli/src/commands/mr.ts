import type { Command } from "./types.ts";

/**
 * gix3 mr：本地托管项目的合入请求（决策 LF-D4）。
 *   gix3 mr list <项目> [--state opened|merged|closed]
 *   gix3 mr <项目> <iid>              看一个
 *   gix3 mr merge <项目> <iid>        人合入（门要绿、且门判的是分支现在的头提交；GIX 在本机仓库合入）
 */
const USAGE = "用法：gix3 mr list <项目> [--state opened|merged|closed] | gix3 mr <项目> <iid> | gix3 mr merge <项目> <iid>";

interface MrView {
  mr_iid: number;
  title: string;
  state: string;
  source_branch: string;
  target_branch: string;
  head_sha: string;
  task: string | null;
  web_url: string;
  merge_commit_sha: string | null;
  sync_state: string;
}

const STATE: Record<string, string> = { opened: "开着", merged: "已合入", closed: "已关闭" };
const line = (m: MrView) =>
  `!${m.mr_iid}\t${STATE[m.state] ?? m.state}\t${m.source_branch} → ${m.target_branch}\t${m.head_sha.slice(0, 8)}\t${m.task ?? "-"}\t${m.title}${m.merge_commit_sha ? `\t合入提交 ${m.merge_commit_sha.slice(0, 8)}` : ""}`;

export const mr: Command = {
  name: "mr",
  summary: "本地托管合入请求：gix3 mr list <项目> | gix3 mr <项目> <iid> | gix3 mr merge <项目> <iid>",
  async run(args, { client, out }) {
    const fail = (env: { code?: string; message?: string; hint?: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    const [a, b, c] = args.filter((x, i) => !x.startsWith("--") && args[i - 1] !== "--state");
    if (a === "merge") {
      const iid = Number(c);
      if (!b || !(iid > 0)) return out(USAGE), 1;
      const env = await client.call("mr_merge", { project: b, mr_iid: iid });
      if (!env.ok) return fail(env);
      const d = env.data as { mr: MrView; merge_sha: string; mode: string; worktree: string | null; commits: number; advanced: Array<{ task: string; moved: string[] }> };
      out(`已合入 !${d.mr.mr_iid}：${d.mr.source_branch} → ${d.mr.target_branch}，合入提交 ${d.merge_sha.slice(0, 8)}（${d.commits} 个提交，${d.mode === "worktree_ff" ? `在 ${d.worktree} 快进` : "改分支指针"}）`);
      for (const x of d.advanced) out(`${x.task}：${x.moved.join(" → ")}`);
      return 0;
    }
    if (a === "list") {
      if (!b) return out(USAGE), 1;
      const at = args.indexOf("--state");
      const env = await client.call("mr_list", { project: b, ...(at >= 0 ? { state: args[at + 1] } : {}) });
      if (!env.ok) return fail(env);
      const d = env.data as { mrs: MrView[] };
      if (!d.mrs.length) return out("还没有本地合入请求"), 0;
      for (const m of d.mrs) out(line(m));
      return 0;
    }
    const iid = Number(b);
    if (!a || !(iid > 0)) return out(USAGE), 1;
    const env = await client.call("mr_list", { project: a, mr_iid: iid });
    if (!env.ok) return fail(env);
    const m = (env.data as { mrs: MrView[] }).mrs[0]!;
    out(line(m));
    out(m.web_url);
    return 0;
  },
};
