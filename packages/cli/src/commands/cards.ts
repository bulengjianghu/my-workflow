import type { Command } from "./types.ts";

/** gix3 cards：列待确认卡（调 card_list）；gix3 card K-12：看详情 + 图解链接（调 card_get）。 */

type CardRow = { code: string; type_label: string; task: string | null; title: string; tier: string | null; questions: number; missing_by_rule: number; waited_minutes: number; reason_text: string | null; blocking: boolean };
type Opt = { id: string; label: string };
type Q = { id: string; text: string; options: Opt[]; suggestion?: { option: string; reason: string }; preselected?: string };

const waited = (m: number) => (m < 60 ? `${m} 分钟` : m < 1440 ? `${Math.round(m / 60)} 小时` : `${Math.round(m / 1440)} 天`);
const projectArg = (args: string[]) => {
  const i = args.indexOf("--project");
  return i >= 0 ? args[i + 1] : process.env.GIX3_PROJECT;
};

export const cards: Command = {
  name: "cards",
  summary: "列出待确认卡（--project <key> 可选）",
  async run(args, { client, out }) {
    const project = projectArg(args);
    const env = await client.call("card_list", project ? { project } : {});
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const data = env.data as { cards: CardRow[] };
    if (!data.cards.length) return out("没有要你决定的卡"), 0;
    out(`待确认 ${data.cards.length} 张：`);
    for (const c of data.cards)
      out(
        `  ${c.code.padEnd(6)} ${c.type_label.padEnd(6)} ${c.task ?? ""} ${c.title}` +
          `${c.reason_text ? ` · ${c.reason_text}` : ""} · ${c.questions} 题${c.missing_by_rule ? ` · 规则缺 ${c.missing_by_rule} 项` : ""} · 已等 ${waited(c.waited_minutes)}${c.blocking ? " · 阻塞推进" : ""}`,
      );
    out("看详情：gix3 card <K-n>；拍板：gix3 decide <K-n> --answer q1=a --confirm");
    return 0;
  },
};

export const card: Command = {
  name: "card",
  summary: "看一张卡：gix3 card K-12（问题、建议、验证清单、规则缺项、图解链接）",
  async run(args, { client, out }) {
    const code = args.find((a) => /^K-\d+$/i.test(a));
    if (!code) return out("用法：gix3 card K-12 [--project <key>]"), 1;
    const project = projectArg(args);
    const env = await client.call("card_get", { card: code, ...(project ? { project } : {}) });
    if (!env.ok) return out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1;
    const c = env.data as {
      code: string; type_label: string; status: string; title: string; reason_text: string | null; task: { code: string; tier_label: string } | null;
      explain_urls: { plan: string | null; verify: string | null }; explain_url: string | null; questions: Q[]; lock_preview: string | null;
      missing_by_rule: Array<{ text: string }>; checks?: Array<{ code: string; name: string; category_label: string; required_level: string; test_draft_lines: number; from_rule: boolean }>;
      payload: Record<string, unknown>;
    };
    out(`${c.code} ${c.type_label}（${c.status}）${c.task ? ` · ${c.task.code} ${c.task.tier_label}` : ""}`);
    out(`  ${c.title}${c.reason_text ? ` · ${c.reason_text}` : ""}`);
    if (c.explain_urls.plan) out(`  方案图解：${c.explain_urls.plan}`);
    if (c.explain_urls.verify) out(`  验证图解：${c.explain_urls.verify}`);
    if (!c.explain_urls.plan && !c.explain_urls.verify && c.explain_url) out(`  图解：${c.explain_url}`);
    if (c.type_label === "立项卡") {
      const p = c.payload as { summary?: string; scope?: { do?: string[]; not?: string[] }; leads?: Array<{ code: string; text: string }>; tier?: { rule: string; suggested: string; reason: string | null }; issue?: { mode: string; main?: number }; depends_on?: Array<{ code: string; merged: boolean }> };
      out(`  整合：${p.summary ?? ""}`);
      for (const l of p.leads ?? []) out(`    ${l.code} ${l.text}`);
      out(`  做：${(p.scope?.do ?? []).join("；")}  不做：${(p.scope?.not ?? []).join("；") || "—"}`);
      out(`  档位：规则 ${p.tier?.rule} → 建议 ${p.tier?.suggested}${p.tier?.reason ? `（${p.tier.reason}）` : ""}`);
      out(`  issue：${p.issue?.mode === "create" ? "确认后新建" : `关联已有 #${p.issue?.main}`}  依赖：${(p.depends_on ?? []).map((d) => `${d.code}${d.merged ? "" : "（未合入）"}`).join("、") || "无"}`);
    }
    for (const q of c.questions) {
      out(`  [${q.id}] ${q.text}`);
      for (const o of q.options)
        out(`      ${o.id}) ${o.label}${q.suggestion?.option === o.id ? `  ← 建议：${q.suggestion.reason}` : ""}${q.preselected === o.id ? "  （默认）" : ""}`);
    }
    if (c.checks?.length) {
      out("  验证清单：");
      for (const k of c.checks) out(`    ${k.code} ${k.name} · ${k.category_label} · ${k.required_level}${k.from_rule ? " · 规则" : ""}${k.test_draft_lines ? ` · 测试草稿 ${k.test_draft_lines} 行` : ""}`);
    }
    for (const m of c.missing_by_rule) out(`  ✕ ${m.text}`);
    if (c.lock_preview) out(`  ${c.lock_preview}`);
    if (c.status === "pending") out(`拍板：gix3 decide ${c.code} ${c.questions.map((q) => `--answer ${q.id}=<选项>`).join(" ")} --confirm | --revise --reason ... | --shelve | --reject --reason ...`);
    return 0;
  },
};
