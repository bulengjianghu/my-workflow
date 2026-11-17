import type { Command } from "./types.ts";

/**
 * gix3 review：门前交叉审核（gix#10006 / L-25）。GIX 拉起和执行者不同的模型做只读审核，最多两轮。
 *   gix3 review run <项目> <任务> [--reviewer codex|claude|glm] [--mr <iid>] [--no-wait]
 *   gix3 review status <项目> <任务> [RV-…]
 *   gix3 review allow <项目> <任务> --reason "…"   人放行本任务再审一轮（gix#10010 / L-35）
 * 默认等结果（每 60 秒问一次）。
 */
const USAGE =
  "用法：gix3 review run <项目> <任务> [--reviewer codex|claude|glm] [--mr <iid>] [--no-wait]\n      gix3 review status <项目> <任务> [RV-…]\n      gix3 review allow <项目> <任务> --reason \"…\"（放行再审一轮）";

interface View {
  run: string;
  n: number | null;
  reviewer: string;
  executor_family: string | null;
  status: string;
  commit: string;
  findings: number | null;
  open: number;
  card: string | null;
  error: string | null;
}

const line = (v: View) =>
  `${v.run}\t第 ${v.n ?? "?"} 轮\t${v.reviewer}${v.executor_family ? `（执行者 ${v.executor_family}）` : ""}\t${v.status}\t提交 ${v.commit.slice(0, 8)}` +
  (v.status === "done" ? `\t意见 ${v.findings ?? 0} 条，没结论 ${v.open}` : "") +
  (v.card ? `\t等你 ${v.card}` : "") +
  (v.error ? `\t${v.error}` : "");

const opt = (args: string[], k: string) => (args.indexOf(k) >= 0 ? args[args.indexOf(k) + 1] : undefined);

export const review: Command = {
  name: "review",
  summary: "交叉审核：gix3 review run <项目> <任务> [--reviewer codex|claude|glm] [--mr n] [--no-wait] | status <项目> <任务> [RV-…] | allow <项目> <任务> --reason \"…\"",
  async run(args, { client, out }) {
    const pos = args.filter((x, i) => !x.startsWith("--") && !["--reviewer", "--mr", "--reason"].includes(args[i - 1] ?? ""));
    const [sub, project, task, fourth] = pos;
    const reviewer = opt(args, "--reviewer");
    const mr = opt(args, "--mr") ? Number(opt(args, "--mr")) : undefined;
    if (!project || !task || !["run", "status", "allow"].includes(sub ?? "") || (mr !== undefined && !(mr > 0))) return out(USAGE), 1;
    const fail = (env: { code?: string; message?: string; hint?: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    if (sub === "allow") {
      const reason = opt(args, "--reason");
      if (!reason) return out(USAGE), 1;
      const env = await client.call("review_allow", { project, task, reason });
      if (!env.ok) return fail(env);
      const d = env.data as { task: string; limit: number; rounds_done: number };
      out(`已放行：${d.task} 交叉审核上限 ${d.limit} 轮（已审完 ${d.rounds_done} 轮），执行者可再调 review_run`);
      return 0;
    }
    if (sub === "status") {
      const env = await client.call("review_run_status", { project, task, ...(fourth ? { run: fourth } : {}) });
      if (!env.ok) return fail(env);
      const runs = (env.data as { runs: View[] }).runs;
      if (!runs.length) return out("还没有交叉审核"), 0;
      for (const v of runs) out(line(v));
      return 0;
    }
    const env = await client.call("review_run", { project, task, ...(reviewer ? { reviewer } : {}), ...(mr ? { mr_iid: mr } : {}) });
    if (!env.ok) return fail(env);
    let v = env.data as View;
    out(`${v.run}：GIX 已拉起 ${v.reviewer} 审第 ${v.n} 轮（提交 ${v.commit.slice(0, 8)}）`);
    if (v.status === "running" && !args.includes("--no-wait")) {
      out("在审，等结果…");
      for (;;) {
        const s = await client.call("review_run_status", { project, task, run: v.run, wait_seconds: 60 });
        if (!s.ok) return fail(s);
        v = (s.data as { runs: View[] }).runs[0]!;
        if (v.status !== "running") break;
      }
    }
    out(line(v));
    return v.status === "done" || v.status === "running" ? 0 : 3;
  },
};
