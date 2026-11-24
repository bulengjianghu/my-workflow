/**
 * 去架构台的深链（融合 W2 G9；契约 X5）：
 * `<架构台根>/#/p/<项目>/t/<任务号>?head=<提交>&base=<提交>&m=<模块ID,…>&sel=<锚点>&sketch=<草图引用>&from=gix&back=<放行门地址>`
 * 架构台用 hash 路由，参数都在 `#` 之后（W2 裁决 D1）；`back` 是本任务放行门页面的绝对地址（D2）；
 * 不带 `v`，任务视角默认停在「主张」（D4）；`base` 尽量给，取不到就省略，架构台用 head 的父提交（g2 第 4 条）。
 * 由服务端拼（架构台根地址从配置读，智能体不拼）；只放在页面外框，图解里照旧禁外部链接。
 * X7 接通前另带过渡参数 sketchYaml（见 SKETCH_YAML_MAX_URL）。
 */

import type { ArchDeskConfig } from "../../context.ts";

export type { ArchDeskConfig };

/**
 * 过渡参数 sketchYaml（W2 联调 C-1，49 号裁决选 (a)）：X7 接通前，深链额外带上编码后的约定草图原文，架构台任务视角才看得到约定和偏离。
 * 拼上之后整条地址超过这个长度就不拼（只带 sketch 引用）：常见的聊天工具、浏览器地址栏和日志在 8K 左右开始截断。X7 接通后去掉。
 */
export const SKETCH_YAML_MAX_URL = 8000;

/** m / sel 里的 `:` `,` 原样保留（与契约示例一致），其余按 encodeURIComponent */
const encLoose = (v: string) => encodeURIComponent(v).replace(/%3A/gi, ":").replace(/%2C/gi, ",");

export function archLinkOf(
  cfg: ArchDeskConfig | null | undefined,
  o: { projectKey: string; taskRef: string; head: string | null; base?: string | null; modules?: string[]; sel?: string | null; sketchRef?: string | null; sketchYaml?: string | null; back?: string | null },
): string | null {
  if (!cfg?.url || !o.head) return null;
  const project = cfg.projects[o.projectKey];
  if (!project) return null;
  // 配置里写成 `…/#` 或 `…/#/` 也认
  const root = cfg.url.replace(/\/?#\/?$/, "").replace(/\/+$/, "");
  const q: string[] = [`head=${encodeURIComponent(o.head)}`];
  if (o.base) q.push(`base=${encodeURIComponent(o.base)}`);
  const mods = [...new Set((o.modules ?? []).filter(Boolean))].slice(0, 12);
  if (mods.length) q.push(`m=${mods.map(encLoose).join(",")}`);
  if (o.sel) q.push(`sel=${encLoose(o.sel)}`);
  if (o.sketchRef) q.push(`sketch=${encodeURIComponent(o.sketchRef)}`);
  const tail = ["from=gix", ...(o.back && /^https?:\/\//i.test(o.back) ? [`back=${encodeURIComponent(o.back)}`] : [])];
  const url = (xs: string[]) => `${root}/#/p/${encodeURIComponent(project)}/t/${encodeURIComponent(o.taskRef)}?${xs.join("&")}`;
  if (o.sketchYaml) {
    const withYaml = url([...q, `sketchYaml=${encodeURIComponent(o.sketchYaml)}`, ...tail]);
    if (withYaml.length <= SKETCH_YAML_MAX_URL) return withYaml;
  }
  return url([...q, ...tail]);
}
