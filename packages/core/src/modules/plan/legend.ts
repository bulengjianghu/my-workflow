import type { ServiceDeps } from "../../context.ts";
import type { IntentStructure } from "./structure.ts";

/**
 * 第三轮 S2：落点图的图例（89 号 §2 S2）。GIX 收到立项草稿、开始档案、方案档案时调一次架构台 `arch summary`，
 * 把这次动到的每个模块的名字、一句话、层、父模块、深链存进卡 / 档案；看卡时不再现算，架构台没接上也照样能看（只显示名字，不给链接）。
 * 约定新建的模块架构台里还没有：一句话取智能体在草图里写的 summary，「放在 X 下面」取草图里的 parent / mount。
 * 链接都放在图解外面的图例里（G9：图解里禁外部链接不变）；地址在存的时候按配置拼好（架构台根 + 深链）。
 */

export interface LegendModule {
  id: string;
  name: string;
  /** touch 只是落点 / add 新建 / change 改 / remove 撤掉 */
  change: string;
  summary: string | null;
  stratum: string | null;
  parent: string | null;
  parent_name: string | null;
  /** 去架构台看这个模块（没接上为 null） */
  deep_link: string | null;
  /** 新建的模块：一句「放在 X 下面」（智能体在结构条文里写了理由就带上） */
  new_note: string | null;
}
export interface Legend {
  modules: LegendModule[];
  /** 架构台接上了吗（没接上：图例只显示名字） */
  connected: boolean;
  error: string | null;
  /** 「GIX 架构总览 ↗」：架构台项目首页（没接上为 null） */
  overview: string | null;
  at: string;
}

const enc = encodeURIComponent;
const loose = (v: string) => enc(v).replace(/%3A/gi, ":").replace(/%2C/gi, ",");

/** 架构台根：配置写成 `…/#` 也认 */
const rootOf = (url: string) => url.replace(/\/?#\/?$/, "").replace(/\/+$/, "");

/** 深链：绝对地址照用；`#/…`、`/#/…`、`/…` 拼上架构台根；没给就按 X5 前缀拼 `#/p/<项目>?sel=m:<模块>` */
export function deepLinkOf(root: string, archProject: string, id: string, link: string | null): string {
  if (link && /^https?:\/\//i.test(link)) return link;
  if (link && link.startsWith("#")) return `${root}/${link}`;
  if (link && link.startsWith("/#")) return `${root}${link}`;
  if (link && link.startsWith("/")) return `${root}/#${link}`;
  return `${root}/#/p/${enc(archProject)}?sel=${loose(`m:${id}`)}`;
}

/** 草图里某个模块的 summary / parent（只认简单的 YAML 写法：`- id: <模块>` 块里的 `summary:` `parent:`），顶层 mount 当默认父模块 */
export function sketchModuleInfo(sketch: string | null | undefined, id: string): { summary: string | null; parent: string | null } {
  if (!sketch) return { summary: null, parent: null };
  const lines = sketch.split("\n");
  const unq = (v: string) => v.trim().replace(/^["']|["']$/g, "").trim() || null;
  const mount = /^\s*mount:\s*(.+)$/m.exec(sketch)?.[1];
  const k = lines.findIndex((l) => new RegExp(`^(\\s*)-\\s*id:\\s*["']?${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*$`).test(l));
  if (k < 0) return { summary: null, parent: mount ? unq(mount) : null };
  const ind = /^(\s*)-/.exec(lines[k]!)![1]!.length;
  let summary: string | null = null;
  let parent: string | null = null;
  for (let j = k + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (!l.trim()) continue;
    const li = /^(\s*)/.exec(l)![1]!.length;
    if (li <= ind) break;
    const m = /^\s*(summary|parent):\s*(.+)$/.exec(l);
    if (m?.[1] === "summary") summary = unq(m[2]!);
    if (m?.[1] === "parent") parent = unq(m[2]!);
  }
  return { summary, parent: parent ?? (mount ? unq(mount) : null) };
}

/** 调架构台、拼图例；没有落点（不改结构、没写 structure.modules）为 null */
export async function buildLegend(deps: ServiceDeps, projectKey: string, st: IntentStructure | null | undefined): Promise<Legend | null> {
  const mods = (st?.modules ?? []).filter((m) => m.id);
  if (!mods.length) return null;
  const at = deps.now().toISOString();
  const cfg = deps.config.archDesk;
  const archProject = cfg?.projects?.[projectKey] ?? null;
  // 约定新建的模块：草图原文一起交给架构台（契约 S2.3，它按草图返回名字、一句话、父模块）；架构台没给的再从草图里简单读
  const fromSketch = new Map(mods.filter((m) => m.change === "add").map((m) => [m.id, sketchModuleInfo(st?.sketch, m.id)]));
  const ids = [...new Set(mods.map((m) => m.id))];
  let got: Awaited<ReturnType<ServiceDeps["ports"]["arch"]["summary"]>> = { modules: [], error: "没配架构台（config.yaml 的 archDesk）" };
  if (cfg?.url && archProject) {
    try {
      got = await deps.ports.arch.summary({ archProject, ids, sketch: st?.sketch ?? null });
    } catch (e) {
      got = { modules: [], error: `arch summary 没跑成：${(e as Error).message}` };
    }
  }
  const connected = !got.error && !!cfg?.url && !!archProject;
  const root = cfg?.url ? rootOf(cfg.url) : "";
  const byId = new Map(got.modules.map((m) => [m.id, m]));
  const nameOf = (id: string | null) => (id ? byId.get(id)?.name ?? mods.find((m) => m.id === id)?.name ?? id : null);
  const modules: LegendModule[] = mods.map((m) => {
    const s = byId.get(m.id);
    const sk = fromSketch.get(m.id);
    const parent = s?.parent ?? sk?.parent ?? null;
    const parentName = s?.parent_name ?? nameOf(parent);
    const isNew = m.change === "add";
    return {
      id: m.id,
      // 走查联调发现：智能体写的名字可能写错（写成了父模块的名字），接上架构台时以架构台的名字为准
      name: (connected ? s?.name : null) ?? m.name ?? s?.name ?? m.id,
      change: m.change ?? "touch",
      summary: connected ? (s?.summary ?? sk?.summary ?? null) : null,
      stratum: connected ? (s?.stratum ?? null) : null,
      parent: connected ? parent : null,
      parent_name: connected ? parentName : null,
      // 架构台给的深链照用（约定新建的模块选中它在描述里最近的祖先）；没查到这个模块的不给链接
      deep_link: connected && archProject && s ? deepLinkOf(root, archProject, m.id, s.deep_link) : null,
      new_note: connected && isNew && parent ? `放在「${parentName}」下面${m.text?.trim() ? `：${m.text.trim()}` : ""}` : null,
    };
  });
  const home = got.home ? deepLinkOf(root, archProject ?? "", "", got.home) : null;
  return { modules, connected, error: got.error, overview: connected && archProject ? (home ?? `${root}/#/p/${enc(archProject)}`) : null, at };
}
