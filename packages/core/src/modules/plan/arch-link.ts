/**
 * 去架构台的深链（融合 W2 G9；契约 X5）：
 * `<架构台根>/p/<项目>/t/<任务号>?head=<提交>&base=<提交>&m=<模块ID,…>&sel=<锚点>&v=c&sketch=<草图引用>&from=gix`
 * 由服务端拼（架构台根地址从配置读，智能体不拼）；只放在页面外框，图解里照旧禁外部链接。
 */

export interface ArchDeskConfig {
  /** 架构台页面根地址，如 http://localhost:5720 */
  url: string;
  /** GIX 项目 key → 架构台项目 ID；没列的项目没有架构描述，不出深链 */
  projects: Record<string, string>;
}

/** m / sel 里的 `:` `,` 原样保留（与契约示例一致），其余按 encodeURIComponent */
const encLoose = (v: string) => encodeURIComponent(v).replace(/%3A/gi, ":").replace(/%2C/gi, ",");

export function archLinkOf(
  cfg: ArchDeskConfig | null | undefined,
  o: { projectKey: string; taskRef: string; head: string | null; base?: string | null; modules?: string[]; sel?: string | null; sketchRef?: string | null },
): string | null {
  if (!cfg?.url || !o.head) return null;
  const project = cfg.projects[o.projectKey];
  if (!project) return null;
  const root = cfg.url.replace(/\/+$/, "");
  const q: string[] = [`head=${encodeURIComponent(o.head)}`];
  if (o.base) q.push(`base=${encodeURIComponent(o.base)}`);
  const mods = [...new Set((o.modules ?? []).filter(Boolean))].slice(0, 12);
  if (mods.length) q.push(`m=${mods.map(encLoose).join(",")}`);
  if (o.sel) q.push(`sel=${encLoose(o.sel)}`);
  q.push("v=c");
  if (o.sketchRef) q.push(`sketch=${encodeURIComponent(o.sketchRef)}`);
  q.push("from=gix");
  return `${root}/p/${encodeURIComponent(project)}/t/${encodeURIComponent(o.taskRef)}?${q.join("&")}`;
}
