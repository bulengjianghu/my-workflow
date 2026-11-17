import type { Command } from "./types.ts";

/**
 * gix3 run：人让 GIX 用本机 runner 跑某检查项登记的命令（决策 R-D2 / R-D7）。
 *   gix3 run <项目> <任务> <检查项> [--mr <iid>] [--no-wait]
 *   gix3 run <项目> <任务> status [检查项 | RUN-…]
 * 人自己调 = 同意（标了副作用的命令也直接跑）。默认等结果（每 60 秒问一次，不受单次 HTTP 时限影响）。
 */
const USAGE = "用法：gix3 run <项目> <任务> <检查项> [--mr <iid>] [--no-wait]\n      gix3 run <项目> <任务> status [检查项 | RUN-…]";

interface RunView {
  run: string;
  check: string;
  status: string;
  commit: string;
  mr_iid: number | null;
  commands: string[];
  side_effects: string[];
  card: string | null;
  outcome: string | null;
  summary: string | null;
  evidence_id: string | null;
  verdict?: { state: string; reason: string } | null;
}

const line = (v: RunView) =>
  `${v.run}\t${v.check}\t${v.status}${v.outcome ? `：${v.outcome}` : ""}\t提交 ${v.commit.slice(0, 8)}${v.mr_iid ? ` (!${v.mr_iid})` : ""}${v.summary ? `\t${v.summary}` : ""}${v.verdict ? `\t判定 ${v.verdict.state}` : ""}`;

export const run: Command = {
  name: "run",
  summary: "本机 runner：gix3 run <项目> <任务> <检查项> [--mr n] [--no-wait] | gix3 run <项目> <任务> status [检查项|RUN-…]",
  async run(args, { client, out }) {
    const pos = args.filter((x, i) => !x.startsWith("--") && args[i - 1] !== "--mr");
    const mrAt = args.indexOf("--mr");
    const mr = mrAt >= 0 ? Number(args[mrAt + 1]) : undefined;
    const [project, task, third, fourth] = pos;
    if (!project || !task || !third || (mr !== undefined && !(mr > 0))) return out(USAGE), 1;
    const fail = (env: { code?: string; message?: string; hint?: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    if (third === "status") {
      const env = await client.call("check_run_status", { project, task, ...(fourth ? (/^RUN-/i.test(fourth) ? { run: fourth } : { check: fourth }) : {}) });
      if (!env.ok) return fail(env);
      const runs = (env.data as { runs: RunView[] }).runs;
      if (!runs.length) return out("还没有执行记录"), 0;
      for (const v of runs) out(line(v));
      return 0;
    }
    const env = await client.call("check_run", { project, task, check: third, ...(mr ? { mr_iid: mr } : {}) });
    if (!env.ok) return fail(env);
    let v = env.data as RunView;
    out(`${v.run} ${v.check}：${v.commands.join(" && ")}（提交 ${v.commit.slice(0, 8)}）`);
    if (v.status === "running" && !args.includes("--no-wait")) {
      out("在跑，等结果…");
      for (;;) {
        const s = await client.call("check_run_status", { project, task, run: v.run, wait_seconds: 60 });
        if (!s.ok) return fail(s);
        v = (s.data as { runs: RunView[] }).runs[0]!;
        if (v.status !== "running") break;
      }
    }
    out(line(v));
    if (v.status === "done") return v.verdict?.state === "pass" ? 0 : 3;
    return v.status === "running" ? 0 : 3;
  },
};
