import type { Command } from "./types.ts";

/**
 * gix3 reject <项目> <任务> --reason direction|unclear|evidence|other <原话…> [--mr <iid>]：人在放行门打回（S7）。
 * 记打回，并在 MR 上另写一条打回备注（不动 GIX 门备注）；GitLab 写失败不影响记录。
 */
const REASONS: Record<string, string> = { direction: "方向不对", unclear: "看不懂", evidence: "证据不足", other: "其他" };
const USAGE = "用法：gix3 reject <项目> <任务> --reason direction|unclear|evidence|other <原话> [--mr <iid>]\n  direction 方向不对 / unclear 看不懂（追问了还不懂）/ evidence 证据不足 / other 其他";

export const reject: Command = {
  name: "reject",
  summary: "放行门打回：gix3 reject <项目> <任务> --reason direction|unclear|evidence|other <原话> [--mr iid]",
  async run(args, { client, out }) {
    let reason: string | undefined;
    let mr: number | undefined;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--reason" || a === "-r") reason = args[++i];
      else if (a === "--mr") {
        mr = Number(args[++i]);
        if (!Number.isInteger(mr) || mr <= 0) return out(`--mr 要写合入请求号（正整数）\n${USAGE}`), 1;
      } else pos.push(a);
    }
    const [project, task, ...words] = pos;
    const text = words.join(" ").trim();
    if (!project || !task || !text || !reason) return out(USAGE), 1;
    if (!(reason in REASONS)) return out(`--reason 取 ${Object.keys(REASONS).join(" / ")}（收到「${reason}」）\n${USAGE}`), 1;
    const env = await client.call("review_reject", { project, task, reason, text, ...(mr ? { mr_iid: mr } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const d = env.data as {
      task: string; reason_label: string; mr_iid: number | null; finding?: string;
      regate?: { result?: string; mr_iid: number; error?: string } | null; note: { ok: boolean; skipped?: boolean; error?: string };
    };
    out(`已打回 ${d.task}（${d.reason_label}）`);
    if (d.finding) out(`记为人工审核意见 ${d.finding.slice(0, 8)}：智能体下结论前挡合入门`);
    if (d.regate) out(d.regate.error ? `门重判出错：${d.regate.error}` : `!${d.regate.mr_iid} 门已重判：${d.regate.result}`);
    if (d.note.skipped) out("没写 MR 备注：本任务没登记合入请求");
    else if (d.note.ok) out(`已在 !${d.mr_iid} 上写打回备注`);
    else out(`MR 备注没写上：${d.note.error}（打回已记）`);
    return 0;
  },
};
