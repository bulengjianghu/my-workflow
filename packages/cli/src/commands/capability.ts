import type { Command } from "./types.ts";

/**
 * 能力目录（K2，X10）：
 *   gix3 capability add <项目> <ci|remote|local_smoke|human> <名称> --summary "一句话" --guide <本机 md 绝对路径 | URL>
 *   gix3 capability list <项目> [--full]
 *   gix3 capability refresh <项目> [名称]
 *   gix3 capability remove <项目> <名称>
 */
const USAGE =
  "用法：gix3 capability add <项目> <ci|remote|local_smoke|human> <名称> --summary \"一句话\" --guide <本机 md 绝对路径|URL>\n" +
  "      gix3 capability list <项目> [--full] | refresh <项目> [名称] | remove <项目> <名称>";

interface CapView {
  kind: string;
  kind_label: string;
  name: string;
  summary: string;
  guide: { source: string; sha256: string | null; fetched_at: string | null; error: string | null; body?: string | null };
}

const line = (c: CapView) =>
  `${c.name}\t${c.kind_label}\t${c.summary}\t${c.guide.source}\t${c.guide.error ? `读取失败：${c.guide.error}` : c.guide.sha256 ? `${c.guide.sha256.slice(0, 8)} @ ${c.guide.fetched_at}` : "未读取"}`;

export const capability: Command = {
  name: "capability",
  summary: "能力目录：gix3 capability add|list|refresh|remove（项目可用的 CI / Remote / 本机冒烟 / 人工验证与指南来源）",
  async run(args, { client, out }) {
    const [sub, ...rest] = args;
    const flag = (n: string) => {
      const i = rest.indexOf(`--${n}`);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    const pos = rest.filter((x, i) => !x.startsWith("--") && !(i > 0 && rest[i - 1]!.startsWith("--") && rest[i - 1] !== "--full"));
    const fail = (env: { code: string; message: string; hint: string }) => (out(`失败：${env.code} ${env.message}\n怎么办：${env.hint}`), 1);
    if (sub === "add") {
      const [project, kind, name] = pos;
      const summary = flag("summary");
      const guide = flag("guide");
      if (!project || !kind || !name || !summary || !guide) return out(USAGE), 1;
      const env = await client.call("capability_upsert", { project, kind, name, summary, guide_source: guide });
      if (!env.ok) return fail(env);
      const d = env.data as CapView & { created: boolean };
      out(`${d.created ? "已登记" : "已更新"} ${project} 能力 ${d.name}（${d.kind_label}）`);
      out(d.guide.error ? `指南没读到：${d.guide.error}（登记已保存，修好来源后 gix3 capability refresh ${project} ${d.name}）` : `指南已缓存：${d.guide.sha256?.slice(0, 8)}`);
      return 0;
    }
    if (sub === "list") {
      const [project] = pos;
      if (!project) return out(USAGE), 1;
      const env = await client.call("capabilities", { project });
      if (!env.ok) return fail(env);
      const d = env.data as { capabilities: CapView[] };
      if (!d.capabilities.length) return out(`项目 ${project} 还没登记能力`), 0;
      for (const c of d.capabilities) {
        out(line(c));
        if (rest.includes("--full") && c.guide.body) out(`${c.guide.body}\n`);
      }
      return 0;
    }
    if (sub === "refresh") {
      const [project, name] = pos;
      if (!project) return out(USAGE), 1;
      const env = await client.call("capability_refresh", { project, ...(name ? { name } : {}) });
      if (!env.ok) return fail(env);
      const d = env.data as { capabilities: CapView[] };
      for (const c of d.capabilities) out(line(c));
      if (!d.capabilities.length) out("没有要刷新的能力");
      return 0;
    }
    if (sub === "remove") {
      const [project, name] = pos;
      if (!project || !name) return out(USAGE), 1;
      const env = await client.call("capability_remove", { project, name });
      if (!env.ok) return fail(env);
      out(`已删除 ${project} 能力 ${name}`);
      return 0;
    }
    return out(USAGE), 1;
  },
};
