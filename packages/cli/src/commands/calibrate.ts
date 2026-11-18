import type { Command } from "./types.ts";

/** gix3 calibrate <项目> [--since ISO时间] [--json]：开始判断校准（S8，D4 观察），判断 ready 却被以方向不对打回的比例。 */
const USAGE = "用法：gix3 calibrate <项目> [--since 2026-11-01T00:00:00Z] [--json]";

interface Bucket { tasks: number; rejected_direction: number; ratio: number | null }
interface Row {
  task: string;
  title: string | null;
  readiness: string | null;
  rejects: { total: number; direction: number; unclear: number; evidence: number; other: number };
}
const READY: Record<string, string> = { ready: "齐备直接开工", needs_alignment: "找人对齐" };
const pct = (b: Bucket) => (b.ratio === null ? "—" : `${Math.round(b.ratio * 1000) / 10}%`);

export const calibrate: Command = {
  name: "calibrate",
  summary: "开始判断校准：gix3 calibrate <项目> [--since ISO时间] [--json]",
  async run(args, { client, out }) {
    let since: string | undefined;
    let json = false;
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--since") since = args[++i];
      else if (args[i] === "--json") json = true;
      else pos.push(args[i]!);
    }
    const [project] = pos;
    if (!project || (since !== undefined && !since)) return out(USAGE), 1;
    const env = await client.call("start_calibration", { project, ...(since ? { since } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    if (json) return out(JSON.stringify(env.data, null, 2)), 0;
    const d = env.data as { tasks: Row[]; summary: { ready: Bucket; needs_alignment: Bucket; no_start: Bucket } };
    if (!d.tasks.length) return out("还没有开始档案或打回记录"), 0;
    for (const t of d.tasks) {
      const r = t.rejects;
      const parts = [r.direction && `方向不对 ${r.direction}`, r.unclear && `看不懂 ${r.unclear}`, r.evidence && `证据不足 ${r.evidence}`, r.other && `其他 ${r.other}`].filter(Boolean);
      out(`${t.task}\t${t.readiness ? READY[t.readiness] ?? t.readiness : "没有开始档案"}\t${parts.length ? `打回：${parts.join("、")}` : "没打回"}${t.title ? `\t${t.title}` : ""}`);
    }
    const s = d.summary;
    out("");
    out(`判断齐备直接开工 ${s.ready.tasks} 个，其中以方向不对打回 ${s.ready.rejected_direction} 个（${pct(s.ready)}）`);
    out(`判断要找人对齐 ${s.needs_alignment.tasks} 个，其中以方向不对打回 ${s.needs_alignment.rejected_direction} 个（${pct(s.needs_alignment)}）`);
    if (s.no_start.tasks) out(`没有开始档案 ${s.no_start.tasks} 个，其中以方向不对打回 ${s.no_start.rejected_direction} 个`);
    return 0;
  },
};
