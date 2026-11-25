import type { Command } from "./types.ts";

/** gix3 cards：列待确认卡（调 card_list）；gix3 card K-12：看详情 + 图解链接（调 card_get）。 */

type CardRow = { code: string; type_label: string; task: string | null; title: string; mode: string | null; waited_minutes: number };
type Opt = { id: string; label: string };
type Q = { id: string; text: string; options: Opt[]; suggestion?: { option: string; reason: string } };
const MODE: Record<string, string> = { blocking: "智能体停着等你", proceeding: "智能体先按建议做" };

const waited = (m: number) => (m < 60 ? `${m} 分钟` : m < 1440 ? `${Math.round(m / 60)} 小时` : `${Math.round(m / 1440)} 天`);
const projectArg = (args: string[]) => {
  const i = args.indexOf("--project");
  return i >= 0 ? args[i + 1] : process.env.GIX3_PROJECT;
};

export const cards: Command = {
  name: "cards",
  summary: "列出等你的卡（发问 / 立项 / 审批 / 绕过；--project <key> 可选）",
  async run(args, { client, out }) {
    const project = projectArg(args);
    const env = await client.call("card_list", project ? { project } : {});
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const data = env.data as { cards: CardRow[] };
    if (!data.cards.length) return out("没有要你决定的卡"), 0;
    out(`等你 ${data.cards.length} 件：`);
    for (const c of data.cards)
      out(`  ${c.code.padEnd(6)} ${c.type_label.padEnd(4)} ${c.task ?? ""} ${c.title} · 已等 ${waited(c.waited_minutes)}${c.mode ? ` · ${MODE[c.mode] ?? c.mode}` : ""}`);
    out("看详情：gix3 card <K-n>；回答发问：gix3 decide <K-n> --answer q=a --text 补充 --confirm");
    return 0;
  },
};

export const card: Command = {
  name: "card",
  summary: "看一张卡：gix3 card K-12（问题、背景、建议、图解链接、回答）",
  async run(args, { client, out }) {
    const code = args.find((a) => /^K-\d+$/i.test(a));
    if (!code) return out("用法：gix3 card K-12 [--project <key>]"), 1;
    const project = projectArg(args);
    const env = await client.call("card_get", { card: code, ...(project ? { project } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const c = env.data as {
      code: string; type_label: string; status: string; title: string; reason_text: string | null; mode: string | null; task: { ref: string; title: string } | null;
      explain_url: string | null; questions: Q[]; payload: Record<string, unknown>;
      ask: {
        context: string | null; why_human: string | null; suggestion: { option: string; reason: string } | null;
        options?: Array<Opt & { effect?: string | null; change_cost?: string | null }>;
        reversible?: { can: boolean; done_so_far?: string; rework_if_switch?: string } | null;
      } | null;
      decided: { quote: string | null; text: string | null; answer_label: string | null } | null;
    };
    out(`${c.code} ${c.type_label}（${c.status}）${c.task ? ` · ${c.task.ref} ${c.task.title}` : ""}${c.mode ? ` · ${MODE[c.mode] ?? c.mode}` : ""}`);
    out(`  ${c.title}${c.reason_text ? ` · ${c.reason_text}` : ""}`);
    if (c.explain_url) out(`  图解：${c.explain_url}`);
    if (c.ask?.context) out(`  背景：${c.ask.context}`);
    if (c.ask?.why_human) out(`  为什么要你：${c.ask.why_human}`);
    // 发问卡模板（gix#10008）：选项对比 + 能否回退；旧卡没有这些字段就不显示
    const opts = c.ask?.options ?? [];
    if (opts.some((o) => o.effect || o.change_cost)) {
      out("  选项对比（选项 / 业务上会看到什么 / 以后改的代价）：");
      for (const o of opts)
        out(`    ${o.id}) ${o.label}${c.ask!.suggestion?.option === o.id ? "〔建议〕" : ""} / ${o.effect ?? "—"} / ${o.change_cost ?? "—"}`);
    }
    const rev = c.ask?.reversible;
    if (rev)
      out(`  能否回退：${rev.can ? "能" : "不能"}${rev.done_so_far ? ` · 已做到：${rev.done_so_far}` : ""}${rev.rework_if_switch ? ` · 换选项要返工：${rev.rework_if_switch}` : ""}`);
    if (c.type_label === "立项卡") {
      const p = c.payload as { summary?: string; scope?: { do?: string[]; not?: string[] }; leads?: Array<{ code: string; text: string }>; draft?: { depends_on?: string[] } };
      out(`  整合：${p.summary ?? ""}`);
      for (const l of p.leads ?? []) out(`    ${l.code} ${l.text}`);
      out(`  做：${(p.scope?.do ?? []).join("；")}  不做：${(p.scope?.not ?? []).join("；") || "—"}`);
      out(`  确认后：新建 issue 并建任务  依赖：${(p.draft?.depends_on ?? []).join("、") || "无"}`);
      // 第二轮 R1：立项卡就是开始门——结构条文和「怎么验收」也在卡上
      const st = (c as { start?: { items?: Array<{ id: string; text: string }>; accept?: { checks: Array<{ code: string; name: string; category_label: string; run: string[] | null }>; note?: string } | null } }).start;
      const arch = (st?.items ?? []).filter((x) => /^a\d+$/.test(x.id));
      if (arch.length) {
        out("  结构条文：");
        for (const x of arch) out(`    ${x.id} ${x.text}`);
      }
      if (st?.accept?.checks.length) {
        out("  怎么验收：");
        for (const k of st.accept.checks) out(`    ${k.code} ${k.name}（${k.category_label}）${k.run?.length ? `：${k.run.join(" && ")}` : "：没登记命令"}`);
        if (st.accept.note) out(`    ${st.accept.note}`);
      }
    }
    for (const q of c.questions) {
      out(`  [${q.id}] ${q.text}`);
      for (const o of q.options) out(`      ${o.id}) ${o.label}${q.suggestion?.option === o.id ? `  ← 建议：${q.suggestion.reason}` : ""}`);
    }
    if (c.decided) out(`  已回答：${c.decided.answer_label ?? ""}${c.decided.text ? ` · ${c.decided.text}` : ""}${c.decided.quote ? ` · 原话「${c.decided.quote}」` : ""}`);
    if (c.status === "pending")
      out(c.type_label === "发问" ? `回答：gix3 decide ${c.code} [--answer q=<选项>] [--text 你的回答] --confirm` : `拍板：gix3 decide ${c.code} ${c.questions.map((q) => `--answer ${q.id}=<选项>`).join(" ")} --confirm | --revise --reason ... | --shelve | --reject --reason ...`);
    return 0;
  },
};
