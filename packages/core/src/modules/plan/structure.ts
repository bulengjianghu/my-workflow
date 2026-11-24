import { z } from "zod";
import type { IntentStatement } from "./start.ts";

/**
 * 结构约定（融合 W3 G1 / G3；底稿 §14、实施 T3.1）：开始档案 intent.structure。
 * - modules：落点（这次动到哪些模块；change=touch 只是落点，不成条文；add / change / remove 各成一条结构条文）；
 * - links：约定要加 / 撤的模块连线（每条成一条结构条文；图里画成目标态样式，不用虚线）；
 * - sketch：架构台草图原文（YAML，`sketch:` 顶层键），执行机交给 `arch sketch-check --sketch` 核对；
 * - revisions：人在开始门上对结构条文的改写 / 删除（GIX 写，智能体不写）。GIX 不改草图原文：人改写过、草图没跟上时 sketch_stale 为真，
 *   智能体按改写更新草图后走回开始门（start_back）重交。
 *
 * 不新增条文类型（不碰 6 处写死的 part 列表）：结构条文用已有的 part（缺省 how「大致怎么做」），id 是 a1..an，出处 kind = design，ref = `sketch#<实体 ID>`。
 * 结构条文进开始门卡 payload.items，可逐条标错、改写（复用 Revision）；确认 / 授权时不写进 statements，而是回写到 structure 里对应那一项。
 */

const PARTS = ["now", "goal", "out", "done", "how"] as const;
type Part = (typeof PARTS)[number];

/** 人改写过的标记（GIX 写）：谁在哪张卡上改的、原来是什么 */
const HumanMark = z.object({ card: z.string(), was: z.string() });

export const StructureModule = z.object({
  id: z.string().min(1).max(200).describe("架构台模块 ID（如 core.plan）；新增的模块写草图里给它的 ID"),
  name: z.string().max(200).optional().describe("模块的人话名称（卡上只显示它；不给就显示 ID）"),
  change: z.enum(["touch", "add", "change", "remove"]).default("touch").describe("touch 只是落点（动到、结构不变，不成条文）/ add 新增模块 / change 改模块的职责或对外接口 / remove 撤掉模块"),
  text: z.string().max(1000).optional().describe("这一条结构条文的人话（change≠touch 时显示在开始门上；不写由 GIX 按 change 生成）"),
  part: z.enum(PARTS).optional().describe("这条结构条文放在哪一类（缺省 how 大致怎么做）"),
  human: HumanMark.optional().describe("GIX 写：人在开始门上改写过（智能体不写）"),
});
export type StructureModule = z.infer<typeof StructureModule>;

export const StructureLink = z.object({
  id: z.string().max(200).optional().describe("草图里这条关系的 ID（有就写，出处 ref 用它）"),
  from: z.string().min(1).max(200).describe("从哪个模块（模块 ID）"),
  to: z.string().min(1).max(200).describe("到哪个模块（模块 ID）"),
  change: z.enum(["add", "remove"]).default("add").describe("add 约定要加的连线 / remove 约定要撤的连线"),
  kind: z.string().max(60).optional().describe("关系种类（calls / queries / implements…，可省）"),
  text: z.string().max(1000).optional().describe("这一条结构条文的人话（不写由 GIX 生成）"),
  part: z.enum(PARTS).optional().describe("这条结构条文放在哪一类（缺省 how 大致怎么做）"),
  human: HumanMark.optional().describe("GIX 写：人在开始门上改写过（智能体不写）"),
});
export type StructureLink = z.infer<typeof StructureLink>;

export const StructureRevision = z.object({
  card: z.string(),
  id: z.string().describe("结构条文 id（a1..）"),
  ref: z.string().describe("对应的实体：sketch#<实体 ID>"),
  mode: z.enum(["del", "rep"]),
  was: z.string(),
  text: z.string().nullable(),
});
export type StructureRevision = z.infer<typeof StructureRevision>;

export const IntentStructure = z.object({
  modules: z.array(StructureModule).max(60).optional().describe("落点：这次动到的模块（touch 只是落点；add / change / remove 成结构条文）"),
  links: z.array(StructureLink).max(60).optional().describe("约定要加 / 撤的模块连线，每条成一条结构条文"),
  sketch: z
    .string()
    .min(1)
    .max(200_000)
    .optional()
    .describe("架构台草图原文（YAML，`sketch:` 顶层键，写法见架构台 docs/04 §3.10）：约定这次在结构上要加 / 改 / 删什么"),
  revisions: z.array(StructureRevision).max(200).optional().describe("GIX 写：人在开始门 / 回开始门上对结构条文的改写和删除（智能体不写）"),
});
export type IntentStructure = z.infer<typeof IntentStructure>;

/** 结构条文 id：a1..an（和任务模型条文 s1..、方向验收 dir:q、授权新加 b:K-n:k 分开） */
export const isStructId = (id: string) => /^a\d+$/.test(id);

type Entry = { kind: "module"; k: number; m: StructureModule } | { kind: "link"; k: number; l: StructureLink };

/** 成条文的那些项，按顺序：先模块（change≠touch），后连线 */
export function structureEntries(st: IntentStructure | null | undefined): Entry[] {
  if (!st) return [];
  return [
    ...(st.modules ?? []).flatMap((m, k): Entry[] => ((m.change ?? "touch") === "touch" ? [] : [{ kind: "module", k, m }])),
    ...(st.links ?? []).map((l, k): Entry => ({ kind: "link", k, l })),
  ];
}

/** 模块的人话名：结构里写了 name 就用，否则用 ID */
export function moduleName(st: IntentStructure | null | undefined, id: string): string {
  return st?.modules?.find((m) => m.id === id)?.name?.trim() || id;
}

const MOD_VERB = { add: "新增模块", change: "改模块", remove: "撤掉模块" } as const;

/** 一项的出处 ref：`sketch#<实体 ID>`（连线没写 ID 时用 `<从>><到>`，和架构台 unplanned 的键同一写法） */
export function entryRef(e: Entry): string {
  return e.kind === "module" ? `sketch#${e.m.id}` : `sketch#${e.l.id?.trim() || `${e.l.from}>${e.l.to}`}`;
}

/** 一项的条文文字：智能体写了就用它，否则按 change 生成一句人话（只用模块名） */
export function entryText(st: IntentStructure, e: Entry): string {
  if (e.kind === "module") return e.m.text?.trim() || `${MOD_VERB[e.m.change as keyof typeof MOD_VERB]}「${moduleName(st, e.m.id)}」`;
  const a = moduleName(st, e.l.from), b = moduleName(st, e.l.to);
  return e.l.text?.trim() || (e.l.change === "remove" ? `撤掉「${a}」到「${b}」的连线` : `「${a}」要连到「${b}」${e.l.kind ? `（${e.l.kind}）` : ""}`);
}

/** 结构 → 卡上的结构条文（id a1..；出处 design，人改写过的是 human） */
export function structureItems(st: IntentStructure | null | undefined): Array<{ id: string; part: Part; text: string; source: IntentStatement["source"] }> {
  if (!st) return [];
  return structureEntries(st).map((e, k) => {
    const x = e.kind === "module" ? e.m : e.l;
    return {
      id: `a${k + 1}`,
      part: (x.part ?? "how") as Part,
      text: entryText(st, e),
      source: x.human ? { kind: "human" as const, ref: `${x.human.card} 改写` } : { kind: "design" as const, ref: entryRef(e) },
    };
  });
}

/**
 * 确认 / 授权后把结构条文回写进结构：items 是定下来的结构条文（按卡上顺序，删掉的不在；id 仍是卡上的 a{k}）。
 * 卡上的 a{k} 对应 base 结构里第 k 个成条文的项；改写过的项记 human 与 revisions，删掉的项从 modules / links 去掉（touch 落点留着）。
 * 草图原文不动；有改写或删除时 GIX 只记下，智能体按改写更新草图（sketch_stale）。
 */
export function structureAfter(
  base: IntentStructure | null | undefined,
  items: ReadonlyArray<{ id: string; part: string; text: string; was?: string | null }>,
  o: { card: string; ids: readonly string[] },
): IntentStructure | undefined {
  if (!base) return undefined;
  const entries = structureEntries(base);
  if (!entries.length) return base;
  const byId = new Map(items.map((x) => [x.id, x]));
  const mods = (base.modules ?? []).map((m) => ({ ...m })) as Array<StructureModule | null>;
  const links = (base.links ?? []).map((l) => ({ ...l })) as Array<StructureLink | null>;
  const revisions: StructureRevision[] = [...(base.revisions ?? [])];
  o.ids.forEach((id, n) => {
    const e = entries[n];
    if (!e) return;
    const was = entryText(base, e);
    const it = byId.get(id);
    if (!it) {
      if (e.kind === "module") mods[e.k] = null;
      else links[e.k] = null;
      revisions.push({ card: o.card, id, ref: entryRef(e), mode: "del", was, text: null });
      return;
    }
    if (it.text === was && it.part === ((e.kind === "module" ? e.m.part : e.l.part) ?? "how")) return;
    const patch = { text: it.text, part: it.part as Part, human: { card: o.card, was } };
    if (e.kind === "module") mods[e.k] = { ...e.m, ...patch };
    else links[e.k] = { ...e.l, ...patch };
    revisions.push({ card: o.card, id, ref: entryRef(e), mode: "rep", was, text: it.text });
  });
  return {
    ...base,
    ...(base.modules ? { modules: mods.filter((x): x is StructureModule => !!x) } : {}),
    ...(base.links ? { links: links.filter((x): x is StructureLink => !!x) } : {}),
    ...(revisions.length ? { revisions } : {}),
  };
}

/** 草图没跟上人的改写：有改写 / 删除记录，而草图原文是改写之前交的（智能体重交过开始档案会清掉 revisions） */
export const sketchStale = (st: IntentStructure | null | undefined): boolean => !!st?.sketch && !!st.revisions?.length;

/** 卡上的落点摘要（界面「架构落点」一块用；没有结构为 null） */
export function landingOf(st: IntentStructure | null | undefined) {
  if (!st || (!st.modules?.length && !st.links?.length && !st.sketch)) return null;
  return {
    modules: (st.modules ?? []).map((m) => ({ id: m.id, name: moduleName(st, m.id), change: m.change ?? "touch" })),
    links: (st.links ?? []).map((l) => ({ from: moduleName(st, l.from), to: moduleName(st, l.to), change: l.change ?? "add" })),
    sketch: !!st.sketch,
    sketch_stale: sketchStale(st),
    revisions: st.revisions ?? [],
  };
}
