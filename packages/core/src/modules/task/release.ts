import type { PlannedNewBrief, PlannedUndescribedBrief } from "../evidence/arch-gate.ts";
import { grams, similarity } from "../lead/similar.ts";
import { fallbackOutcome, type AreaDecl, type DeviationDecl } from "../plan/brief.ts";
import { PART_LABEL, type ChecksDiff, type IntentStatement, type IntentView } from "../plan/start.ts";
import { pathHits } from "../rule/match.ts";
import type { Regression } from "./runs.ts";
import type { SketchDeviation, SketchFacts } from "../evidence/sketch.ts";

/**
 * 放行门四层（docs/决策.md RG-D*）：把 task_get 的原始数据换成人决定合不合要的四个答案——
 * 改完会怎样（outcome）、和开工时约定的一样吗（attention：实质偏离卡 + 措辞调整）、能信吗（trust）、动了哪里（areas，含难撤回）。
 * 纯函数，不读库；view.ts 取数后调 releaseBrief。
 */

/* ───────── 偏离归类 ───────── */

export type DevClass = "substantive" | "wording" | "unknown";
/** GIX 算出来的一处差异；key 用来和智能体说明里的 covers 对上 */
export interface DiffItem {
  key: string;
  cls: DevClass;
  /** 归类的理由（给人看）：换说法 / 补出处 / 加编号 / 加严 … */
  label: string;
  what: string;
  agreed: string | null;
  actual: string | null;
  /** 图解锚点（结构偏离带架构台给的 m: / r: 锚点，点卡定位到差异图上的模块） */
  anchor?: string | null;
  /** 结构偏离（草图核对）的出处：架构台原文、模块、严重度 */
  sketch?: StructureRef;
}

/** 结构偏离卡上的出处（融合 W2 G7）：给人看的是 title / 模块 name，原文与 ID 收在出处里 */
export interface StructureRef {
  code: string;
  severity: SketchDeviation["severity"];
  message: string | null;
  modules: SketchDeviation["modules"];
  relation: string | null;
  accepted: string | null;
  evidence_id: string | null;
  check: string | null;
}

const PART_SUBSTANTIVE = new Set(["goal", "out", "done"]);
/** 补出来的话里有这些字，说明可能加了限制 / 改了做法，不敢自动判措辞 */
const LIMIT_RE = /不|只|必须|禁止|改成|改为|除了|仅|至少|最多|不再/;

/** 新说法比旧说法多出来的限制词（旧说法里已有的不算）：多了就说明范围可能变了 */
const newLimits = (a: string, b: string) => {
  const had = new Set([...a.matchAll(new RegExp(LIMIT_RE.source, "g"))].map((m) => m[0]));
  return [...b.matchAll(new RegExp(LIMIT_RE.source, "g"))].map((m) => m[0]).filter((x) => !had.has(x));
};
/**
 * 第 16 条：「怎么算做到」里同一条验收标准只是写细了——新说法更长、旧说法的字二元组至少七成还在、没多出限制词（范围没变）→ 措辞（写细了）。
 * 判不准的（保留不到七成、或多了限制词）照旧按实质进「要你看」，界面标「GIX 自动判断」。
 */
export const REFINE_KEEP = 0.7;
function isRefined(part: string, a: string, b: string): boolean {
  if (part !== "done") return false;
  const x = stripCode(a);
  const y = stripCode(b);
  if (y.length <= x.length) return false;
  const ga = grams(x);
  if (!ga.size) return false;
  const gb = grams(y);
  let n = 0;
  for (const g of ga) if (gb.has(g)) n++;
  return n / ga.size >= REFINE_KEEP && newLimits(x, y).length === 0;
}

/** 去掉陈述前面的检查项编号（「C1：」「C4 / C6：」）——只加编号算措辞 */
const stripCode = (s: string) => s.replace(/^\s*C\d+(\s*[/、,，]\s*C\d+)*\s*[：:]\s*/, "").trim();

function textRel(a: string, b: string): { contained: boolean; dice: number; extra: string } {
  const x = stripCode(a);
  const y = stripCode(b);
  if (x === y) return { contained: true, dice: 1, extra: "" };
  const s = similarity(grams(x), grams(y));
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const extra = long.includes(short) ? long.replace(short, "") : "";
  return { contained: long.includes(short) || s.contain >= 0.9, dice: s.dice, extra: extra || (s.contain >= 0.9 ? long : "") };
}

/**
 * 两版任务模型的差异逐条归类（开工时约定的 = 第一版，现在 = 最新版）。
 * - 同一部分里新旧两条：去掉编号后一字不差 → 措辞（加编号）；旧说法完整保留、只补了话 → 措辞（补充说法），但补的话带限制词且在「做完 / 不做 / 怎么算做到」里 → 判不了；
 * - 只换来源 → 措辞（补出处 / 改来源）；判断（readiness）变了 → 措辞（过程）；
 * - 对不上的增删：「做完 / 不做 / 怎么算做到」→ 实质；「现在 / 大致怎么做」→ 判不了（要智能体说明，没说明归措辞桶并标出）。
 */
export function classifyIntent(a: IntentView, b: IntentView): DiffItem[] {
  const out: DiffItem[] = [];
  const key = (s: IntentStatement) => `${s.part}\u0000${s.text}`;
  const ka = new Map(a.statements.map((s) => [key(s), s]));
  const kb = new Map(b.statements.map((s) => [key(s), s]));
  for (const s of b.statements) {
    const o = ka.get(key(s));
    if (o && JSON.stringify(o.source ?? null) !== JSON.stringify(s.source ?? null))
      out.push({ key: `intent:${s.part}`, cls: "wording", label: o.source?.kind === "inferred" ? "补出处" : "改来源", what: `${PART_LABEL[s.part]}：${s.text}`, agreed: srcText(o.source), actual: srcText(s.source) });
  }
  const parts = [...new Set([...a.statements, ...b.statements].map((s) => s.part))];
  for (const part of parts) {
    const removed = a.statements.filter((s) => s.part === part && !kb.has(key(s)));
    const added = b.statements.filter((s) => s.part === part && !ka.has(key(s)));
    const usedR = new Set<number>();
    const usedA = new Set<number>();
    // 先配「旧说法被完整保留」的对
    const pairs: Array<{ r: number; d: number; rel: ReturnType<typeof textRel> }> = [];
    removed.forEach((r, i) => added.forEach((d, j) => pairs.push({ r: i, d: j, rel: textRel(r.text, d.text) })));
    pairs.sort((x, y) => Number(y.rel.contained) - Number(x.rel.contained) || y.rel.dice - x.rel.dice);
    for (const p of pairs) {
      if (usedR.has(p.r) || usedA.has(p.d)) continue;
      if (!p.rel.contained && p.rel.dice < 0.8) continue;
      usedR.add(p.r);
      usedA.add(p.d);
      const r = removed[p.r]!;
      const d = added[p.d]!;
      const onlyCode = stripCode(r.text) === stripCode(d.text);
      const risky = PART_SUBSTANTIVE.has(part) && !onlyCode && LIMIT_RE.test(p.rel.extra);
      out.push({ key: `intent:${part}`, cls: risky ? "unknown" : "wording", label: onlyCode ? "加编号" : risky ? "补的话里有限制" : part === "done" ? "写细了" : "补充说法", what: `${PART_LABEL[part]}：${d.text}`, agreed: r.text, actual: d.text });
    }
    // 剩下的：同部分里最像的一对当「改了」，其余是新增 / 去掉
    const restR = removed.filter((_, i) => !usedR.has(i));
    const restA = added.filter((_, j) => !usedA.has(j));
    const cls: DevClass = PART_SUBSTANTIVE.has(part) ? "substantive" : "unknown";
    const taken = new Set<number>();
    for (const r of restR) {
      let best = -1;
      let bs = 0.25;
      restA.forEach((d, j) => {
        if (taken.has(j)) return;
        const s = similarity(grams(stripCode(r.text)), grams(stripCode(d.text))).dice;
        if (s >= bs) {
          bs = s;
          best = j;
        }
      });
      if (best >= 0) taken.add(best);
      const d = best >= 0 ? restA[best]! : null;
      if (d && isRefined(part, r.text, d.text)) {
        out.push({ key: `intent:${part}`, cls: "wording", label: "写细了", what: `${PART_LABEL[part]}：${d.text}`, agreed: r.text, actual: d.text });
        continue;
      }
      out.push({ key: `intent:${part}`, cls, label: d ? "改了" : "去掉", what: `${PART_LABEL[part]}${d ? "改了" : "去掉一条"}`, agreed: r.text, actual: d ? d.text : null });
    }
    restA.forEach((d, j) => {
      if (!taken.has(j)) out.push({ key: `intent:${part}`, cls, label: "新增", what: `${PART_LABEL[part]}新增一条`, agreed: null, actual: d.text });
    });
  }
  if (a.readiness !== b.readiness)
    out.push({ key: "intent", cls: "wording", label: "判断", what: "开工判断变了", agreed: readyText(a.readiness), actual: readyText(b.readiness) });
  return out;
}

const readyText = (r: string) => (r === "ready" ? "信息齐备" : "需要对齐");
const srcText = (s: IntentStatement["source"] | undefined) => (s ? `${s.kind}${s.ref ? `：${s.ref}` : ""}` : "—");

const FIELD: Record<string, string> = { name: "名字", category: "类别", criteria: "判据", when: "什么时候验", required_level: "证据级别" };
const valText = (f: string, v: unknown) =>
  f === "when" ? (v === "post_merge" ? "合入后" : v === "pre_merge" ? "合入前" : String(v ?? "—")) : f === "criteria" ? critText(v) : String(v ?? "—");
function critText(v: unknown): string {
  if (!v || typeof v !== "object") return String(v ?? "—");
  const c = v as { text?: string; tests?: string[] };
  return [c.text, ...(c.tests ?? [])].filter(Boolean).join("；") || "—";
}

/** 检查项相对基线：删掉、改判据 / 类别 / 证据级别、挪到合入后 → 实质（怎么算做到变了）；改名 → 措辞；新加、挪回合入前 → 措辞桶（加严） */
export function classifyChecks(d: ChecksDiff | null, names: Map<string, string> = new Map()): DiffItem[] {
  if (!d) return [];
  const out: DiffItem[] = [];
  for (const r of d.removed) out.push({ key: `check:${r.code}`, cls: "substantive", label: "删了", what: `检查项 ${r.code} 删了`, agreed: `${r.code}「${r.name}」`, actual: "不再验" });
  for (const c of d.changed) {
    const nm = names.get(c.code) ?? "";
    const base = { key: `check:${c.code}`, agreed: valText(c.field, c.from), actual: valText(c.field, c.to) };
    if (c.field === "name") out.push({ ...base, cls: "wording", label: "改名", what: `${c.code} 改了名字` });
    else if (c.field === "when" && c.to !== "post_merge") out.push({ ...base, cls: "wording", label: "加严", what: `${c.code}${nm ? `「${nm}」` : ""}挪到合入前验` });
    else out.push({ ...base, cls: "substantive", label: c.field === "when" ? "挪到合入后" : `${FIELD[c.field]}改了`, what: `${c.code}${nm ? `「${nm}」` : ""}的${FIELD[c.field]}改了` });
  }
  for (const code of d.added) out.push({ key: `check:${code}`, cls: "wording", label: "加严", what: `新加检查项 ${code}${names.get(code) ? `「${names.get(code)}」` : ""}`, agreed: null, actual: names.get(code) ?? code });
  // 第二轮裁决：GIX 自动拍进基线、人开工前没在卡上看到的，和「开工后加的」同一桶，换个说法
  for (const code of d.unseen ?? []) out.push({ key: `check:${code}`, cls: "wording", label: "开工前你没看到", what: `检查项 ${code}${names.get(code) ? `「${names.get(code)}」` : ""}开工前你没看到（GIX 替智能体拍进了约定的基线）`, agreed: null, actual: names.get(code) ?? code });
  return out;
}

/** 改到方案影响范围外（测试文件不算）→ 实质（范围变了） */
export function classifyScope(outside: string[], impact: string[]): DiffItem[] {
  const fs = outside.filter((f) => !isTestPath(f));
  if (!fs.length) return [];
  return [{ key: "scope", cls: "substantive", label: "范围变了", what: `改到了方案没提的地方（${fs.length} 个文件）`, agreed: `方案写的影响范围：${impact.join("、") || "—"}`, actual: `还改了：${fs.slice(0, 6).join("、")}${fs.length > 6 ? ` 等 ${fs.length} 个` : ""}` }];
}

/** 约定外（融合 W3 C-3，负责人 2026-11-24 定要提示）：架构台 sketch-check --sketch --base 多出的一类，code `sketch.unplanned`、键 `unplanned:<从>><到>` */
export const isUnplanned = (d: Pick<SketchDeviation, "code" | "key">) => d.code === "sketch.unplanned" || d.key.startsWith("unplanned:");

/**
 * 结构和约定对不上（融合 W2 G7；契约 X4）：从架构检查证据里的草图核对结果逐条出差异，key = `sketch:<稳定键>`。
 * error / warning → 实质（进「要你看」，只提示不拦）；info（已认可或只提示）→ 措辞桶。没核成（error 字段）不出差异，放行门另说一句。
 */
export function classifySketch(sc: (SketchFacts & { evidence_id?: string; check?: string }) | null | undefined): DiffItem[] {
  if (!sc || sc.error) return [];
  // 第二轮 R3（Q5）：约定新建、代码已落在父模块下的模块不算偏离——不进任何一桶，放行门另列「约定新建，合入后说明书补」
  return sc.deviations.filter((d) => !d.planned_new).map((d) => ({
    key: `sketch:${d.key}`,
    cls: d.severity === "info" ? ("wording" as const) : ("substantive" as const),
    // 融合 W3 C-3：约定外（代码里多了约定草图没写的模块连线）单独一种说法
    label: d.severity === "info" ? (d.accepted ? "结构偏差已认可" : "结构提示") : isUnplanned(d) ? "约定外的连线" : "结构和约定对不上",
    what: d.title,
    agreed: isUnplanned(d)
      ? `约定的草图里没有这条连线${d.modules.length >= 2 ? `（「${d.modules[0]!.name}」→「${d.modules[1]!.name}」）` : ""}`
      : d.modules.length ? `约定的结构涉及：${d.modules.map((m) => m.name).join("、")}` : null,
    // 联调 54 G-4：约定外的「改成」写代码实际做了什么（偏离的 message：「代码里新增了 A → B 的依赖（1 处）」），不照抄标题
    actual: d.accepted ? `已认可：${d.accepted}` : isUnplanned(d) ? (d.message ?? d.title) : d.title,
    anchor: d.anchor,
    sketch: { code: d.code, severity: d.severity, message: d.message, modules: d.modules, relation: d.relation, accepted: d.accepted, evidence_id: sc.evidence_id ?? null, check: sc.check ?? null },
  }));
}

const covers = (cv: string[], key: string, item?: DiffItem) =>
  cv.some((c) => c === key || (c === "intent" && key.startsWith("intent")) || (key === "scope" && c.startsWith("file:") && !!item?.actual?.includes(c.slice(5))));

/**
 * 对照里的分组（第 17 版 R2、M5、S7）：
 * - dev：和约定不一样，而且没回开始门问你（智能体说明的，或 GIX 自动看出来的）——首层逐处摆出；
 * - authorized：回开始门问过、你已授权的改动——一句话带过；
 * - decided：约定没说、智能体自己定的——知会，可推翻；
 * - ask：智能体先按建议做、等你拍板的旧发问卡（P2 之后不再出现）。
 */
export type AttnGroup = "dev" | "authorized" | "decided" | "ask";
export interface AttnCard {
  id: string;
  type: "agent" | "gix" | "ask" | "back";
  group: AttnGroup;
  what: string;
  agreed: string | null;
  actual: string | null;
  why: string | null;
  impact: string | null;
  /** 会波及谁 / 最坏怎样 / 有没有兜底 / 打回代价（智能体写的；旧写法只有 impact） */
  reach: string | null;
  worst: string | null;
  fallback: string | null;
  back_cost: string | null;
  /** 智能体写的核实（验的是改后哪一句、哪一版、证据引用）；这一版有没有验证由放行状态按检查项结果算 */
  verify: DeviationDecl["verify"] | null;
  /** 回开始门授权的卡号（智能体说的；group=authorized 表示 GIX 核到你答过） */
  asked: string | null;
  anchor: string | null;
  /** GIX 算出来、被这张卡覆盖的差异 */
  gix: Array<{ key: string; label: string; what: string }>;
  /** 智能体有没有说明（GIX 卡 = 没说明） */
  explained: boolean;
  /** GIX 从数据里自动判出来的（第 16 条：界面标「GIX 自动判断」） */
  auto?: boolean;
  /** 结构偏离（融合 W2 G7）：架构台草图核对的出处；有它的卡界面标「结构」，只提示不拦 */
  structure?: StructureRef[];
  ref?: string;
}
export interface WordingItem {
  key: string;
  label: string;
  what: string;
  agreed: string | null;
  actual: string | null;
  by: "gix" | "agent";
  /** GIX 判不了、智能体也没说明 */
  unexplained?: boolean;
}

/**
 * 「要你看」：智能体说明的实质偏离各成一卡（吸收它 covers 的 GIX 差异）；GIX 判成实质却没人说明的另成卡（「智能体没说明」）；
 * GIX 判不了的：智能体说明里 covers 到的跟着那条说明的 class 走，没 covers 的归措辞桶并标「没说明」。
 * 智能体只能把「判不了」归成措辞；GIX 判成实质的，智能体标 wording 也照样进「要你看」（附上它的说明）。
 */
const NO_DETAIL = { reach: null, worst: null, fallback: null, back_cost: null, verify: null, asked: null };
export function attentionOf(
  items: DiffItem[],
  decls: DeviationDecl[],
  asks: Array<{ code: string; question: string }> = [],
  answered: Set<string> = new Set(),
): { cards: AttnCard[]; wording: WordingItem[] } {
  const cards: AttnCard[] = [];
  const wording: WordingItem[] = [];
  const used = new Set<DiffItem>();
  decls.forEach((d, i) => {
    const cv = d.covers ?? [];
    // 实质说明只吸收实质 / 判不了的差异；只是措辞的差异留在措辞桶，不撑大卡片
    const mine = items.filter((x) => !used.has(x) && covers(cv, x.key, x) && (d.class === "wording" || x.cls !== "wording"));
    const forced = mine.filter((x) => x.cls === "substantive");
    if (d.class === "wording" && !forced.length) {
      mine.forEach((x) => used.add(x));
      wording.push({ key: cv.join(" ") || `agent:${i + 1}`, label: "智能体说明", what: d.what, agreed: d.agreed, actual: d.actual, by: "agent" });
      return;
    }
    mine.forEach((x) => used.add(x));
    const asked = d.asked ? d.asked.trim().toUpperCase() : null;
    // 智能体自己定的只在没吸收到 GIX 判成实质的差异时成立；吸收到了就是改了约定
    const group: AttnGroup = asked && answered.has(asked) ? "authorized" : d.class === "decided" && !forced.length ? "decided" : "dev";
    cards.push({
      id: `d${i + 1}`, type: "agent", group, what: d.what, agreed: d.agreed, actual: d.actual, why: d.why, impact: d.impact ?? null,
      reach: d.reach ?? null, worst: d.worst ?? null, fallback: d.fallback ?? null, back_cost: d.back_cost ?? null, verify: d.verify ?? null, asked,
      anchor: d.anchor ?? mine.find((x) => x.anchor)?.anchor ?? null, gix: mine.map((x) => ({ key: x.key, label: x.label, what: x.what })), explained: true,
      ...(mine.some((x) => x.sketch) ? { structure: mine.flatMap((x) => (x.sketch ? [x.sketch] : [])) } : {}),
    });
  });
  let g = 0;
  for (const x of items) {
    if (used.has(x)) continue;
    if (x.cls === "substantive")
      cards.push({
        id: `g${++g}`, type: "gix", group: "dev", what: x.what, agreed: x.agreed, actual: x.actual, why: null, impact: null, ...NO_DETAIL, anchor: x.anchor ?? null,
        gix: [{ key: x.key, label: x.label, what: x.what }], explained: false, auto: true, ...(x.sketch ? { structure: [x.sketch] } : {}),
      });
    else wording.push({ key: x.key, label: x.label, what: x.what, agreed: x.agreed, actual: x.actual, by: "gix", ...(x.cls === "unknown" ? { unexplained: true } : {}) });
  }
  asks.forEach((a, i) =>
    cards.push({ id: `a${i + 1}`, type: "ask", group: "ask", what: "智能体先按建议做了，等你拍板", agreed: null, actual: a.question, why: null, impact: null, ...NO_DETAIL, anchor: null, gix: [], explained: true, ref: a.code }),
  );
  return { cards, wording };
}

/* ───────── 动了哪里 ───────── */

export const isTestPath = (p: string) => /(^|\/)(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[a-z]+$/.test(p);

/** 难撤回（按路径判）：合进去以后不是改回代码就能撤的 */
export { HARD_RULES, hardOf } from "./hard.ts";
import { HARD_RULES, hardOf } from "./hard.ts";
const HARD_KINDS = HARD_RULES.map(([, l]) => l);

export interface FileStat {
  path: string;
  added: number | null;
  removed: number | null;
  in_scope: boolean | null;
}
export interface Area {
  name: string;
  /** 智能体写了一句人话（false = GIX 按影响范围 / 目录退化出来的名字） */
  named: boolean;
  anchor: string | null;
  paths: string[];
  files: Array<FileStat & { hard: string[] }>;
  n: number;
  added: number | null;
  removed: number | null;
  /** 在约定范围里：in 全在 / out 全不在 / partial 部分 / null 没有方案可比 */
  scope: "in" | "out" | "partial" | null;
  /** 这一块里不在方案影响范围里的文件数（测试文件不算；和「改到了方案没提的地方」那处同一种数法） */
  out_n: number;
  /** 难撤回的种类（数据库表 / 对外接口 / 技能，或智能体写的、对不上种类的说明），一种一条 */
  hard: string[];
  /** 给人看的：一种一条，智能体的说明跟在括号里（gix#10019：不再「数据库表、数据库表：只加列……」） */
  hard_text: string[];
  /** 智能体在这一块写的难撤回说明原文 */
  hard_notes: string[];
  test: boolean;
}

/**
 * 难撤回按种类去重（gix#10019）：按路径判出的种类，和智能体写的说明（「数据库表：只加列，开工约定里写过」）并成一条——
 * 说明以种类名开头或提到种类名的挂到那个种类后面；对不上任何种类的说明自成一条。
 */
export function hardItems(kinds: string[], notes: string[]): Array<{ kind: string; notes: string[] }> {
  const out = new Map<string, string[]>();
  const KIND = HARD_KINDS;
  for (const k of kinds) if (!out.has(k)) out.set(k, []);
  for (const raw of notes) {
    const n = raw.trim();
    if (!n) continue;
    const k = KIND.find((x) => n.startsWith(x)) ?? KIND.find((x) => n.includes(x)) ?? null;
    if (!k) {
      if (!out.has(n)) out.set(n, []);
      continue;
    }
    const rest = n.startsWith(k) ? n.slice(k.length).replace(/^\s*[：:，,、]\s*/, "").trim() : n;
    if (!out.has(k)) out.set(k, []);
    if (rest && !out.get(k)!.includes(rest)) out.get(k)!.push(rest);
  }
  return [...out.entries()].map(([kind, ns]) => ({ kind, notes: ns }));
}
export const hardLabel = (h: { kind: string; notes: string[] }) => (h.notes.length ? `${h.kind}（${h.notes.join("；")}）` : h.kind);

/**
 * 按智能体的 areas 把改动文件归区域（第一个命中的区域）；没写 areas 或没归上的，按方案影响范围的 glob 归，
 * 都不命中的：测试文件进「测试」，其余进「方案没提的地方」（没有方案时按前三级目录）。
 */
export function areasOf(files: FileStat[] | null, decls: AreaDecl[], impact: string[]): Area[] | null {
  if (!files) return null;
  const groups = new Map<string, { name: string; named: boolean; anchor: string | null; paths: string[]; hardNote: string | null; test: boolean; files: FileStat[] }>();
  const put = (k: string, init: () => { name: string; named: boolean; anchor: string | null; paths: string[]; hardNote: string | null; test: boolean }, f: FileStat) => {
    if (!groups.has(k)) groups.set(k, { ...init(), files: [] });
    groups.get(k)!.files.push(f);
  };
  decls.forEach((d, i) => groups.set(`a${i}`, { name: d.name, named: true, anchor: d.anchor ?? null, paths: d.paths, hardNote: d.hard ?? null, test: false, files: [] }));
  for (const f of files) {
    const i = decls.findIndex((d) => d.paths.some((g) => pathHits(g, f.path)));
    if (i >= 0) {
      groups.get(`a${i}`)!.files.push(f);
      continue;
    }
    if (isTestPath(f.path)) {
      put("test", () => ({ name: "测试", named: true, anchor: null, paths: [], hardNote: null, test: true }), f);
      continue;
    }
    const g = impact.find((x) => pathHits(x, f.path));
    if (g) put(`g:${g}`, () => ({ name: g, named: false, anchor: null, paths: [g], hardNote: null, test: false }), f);
    else if (impact.length) put("out", () => ({ name: "方案没提的地方", named: true, anchor: null, paths: [], hardNote: null, test: false }), f);
    else {
      const dir = f.path.split("/").slice(0, 3).join("/");
      put(`d:${dir}`, () => ({ name: dir, named: false, anchor: null, paths: [`${dir}/**`], hardNote: null, test: false }), f);
    }
  }
  const sum = (xs: Array<number | null>) => (xs.some((x) => x === null) ? null : xs.reduce<number>((a, b) => a + (b ?? 0), 0));
  return [...groups.values()]
    .filter((g) => g.files.length)
    .map((g) => {
      const fs = g.files.map((f) => ({ ...f, hard: hardOf(f.path) }));
      // gix#10019：测试文件不算超出范围（和「改到了方案没提的地方」那处同一种数法，见 classifyScope），一块里只剩测试文件超出时仍算在范围里
      const judged = fs.filter((f) => !isTestPath(f.path));
      const sc = g.test ? null : !judged.length ? (fs.every((f) => f.in_scope === null) ? null : "in") : judged.every((f) => f.in_scope === null) ? null : judged.every((f) => f.in_scope !== false) ? "in" : judged.every((f) => f.in_scope === false) ? "out" : "partial";
      const items = hardItems(fs.flatMap((f) => f.hard), g.hardNote ? [g.hardNote] : []);
      return {
        name: g.name, named: g.named, anchor: g.anchor, paths: g.paths, files: fs, n: fs.length, added: sum(fs.map((f) => f.added)), removed: sum(fs.map((f) => f.removed)), scope: sc,
        out_n: judged.filter((f) => f.in_scope === false).length, hard: items.map((h) => h.kind), hard_text: items.map(hardLabel), hard_notes: g.hardNote ? [g.hardNote] : [], test: g.test,
      } as Area;
    });
}

/* ───────── 能信吗 ───────── */

export interface ReviewRoundLite {
  n: number;
  findings: Array<{ conclusion?: unknown }>;
}
export function trustOf(o: {
  gate: { state: string; head_sha?: string | null; judged_head_sha?: string | null; target_moved?: unknown; checks: { passed: number; total: number } };
  rounds: ReviewRoundLite[];
  reviewRisk: string | null;
  selfReported: string[];
  testChanged: string[];
  questionsOpen: number;
}) {
  const fs = o.rounds.flatMap((r) => r.findings);
  const by = (c: string) => fs.filter((f) => String(f.conclusion) === c).length;
  // 门判判的就是现在的头提交 → 检查是对最新提交判的，不管门红绿（L-40：冲突挡门、目标分支前进时，过期的是「能不能干净合入」，不是检查）
  const onHead = o.gate.state !== "merged" && !!o.gate.head_sha && o.gate.judged_head_sha === o.gate.head_sha;
  // 第 17 条：已合入 → 合入前最后一次门绿验的是哪个提交（不和合入后的头提交比）
  const merged = o.gate.state === "merged";
  return {
    checks: {
      // 已合入且有门绿记录：门绿 = 当时合入前检查项全过（合入后再按新头提交现算会因证据绑在门绿那个提交上而显示没过）
      passed: merged && o.gate.judged_head_sha ? o.gate.checks.total : o.gate.checks.passed, total: o.gate.checks.total, on_head: onHead, head: o.gate.head_sha ? o.gate.head_sha.slice(0, 8) : null,
      merged, verified: (onHead || merged) && o.gate.judged_head_sha ? o.gate.judged_head_sha.slice(0, 8) : null,
    },
    review: { rounds: o.rounds.length, findings: fs.length, open: by("open"), fixed: by("fixed"), wont_fix: by("wont_fix"), out_of_scope: by("out_of_scope"), risk: o.reviewRisk },
    self_reported: o.selfReported,
    test_changed: o.testChanged,
    questions_open: o.questionsOpen,
  };
}

/* ───────── 方案缺了什么：只告诉智能体，不摆给人（gix#10019 s12） ───────── */

/**
 * 偏离说明缺了什么——给智能体的提醒（plan_submit / gate_check 的返回里），放行门页面上不再出现（以前的灰框「这一版方案没按新格式写」）。
 * 人在放行门上看到的是：智能体没解释的那处写「智能体没说为什么，建议追问」；写了的按「改成 → 为什么 → 最坏 → 建议」。
 * 只提示、不挡门。没交方案、没有要补的时为 null。
 */
export function deviationNudge(plan: { outcome: string | null; deviations: DeviationDecl[] } | null, cards: AttnCard[]): string | null {
  if (!plan) return null;
  const out: string[] = [];
  const gix = cards.filter((c) => c.type === "gix" && c.group === "dev");
  if (gix.length)
    out.push(
      `GIX 对照出 ${gix.length} 处和开工约定不一样、你没解释：${gix.map((c) => `「${c.what}」（covers: ${c.gix.map((x) => x.key).join(" ")}）`).join("、")}——放行门上会写「智能体没说为什么，建议追问」；在方案档案 deviations 里补一条（covers 写上这些键），写清为什么（why）、最坏怎样（worst）、核实（verify.refs 写 check:Cn，GIX 据此给人写建议）`,
    );
  // 只写了旧的「影响」（impact）也算没写最坏：卡上的建议要按最坏怎样给
  const thin = plan.deviations.filter((d) => d.class !== "wording" && !d.worst);
  if (thin.length) out.push(`偏离 ${thin.map((d) => `「${d.what}」`).join("、")} 没写最坏怎样（worst${thin.some((d) => d.impact) ? "；只写影响 impact 不算" : ""}）：放行门上人看不到风险，建议只能是「拿不准就追问」`);
  const nov = plan.deviations.filter((d) => d.class !== "wording" && d.class !== "decided" && !(d.verify?.refs ?? []).some((r) => /^check:C\d+$/i.test(r)));
  if (nov.length) out.push(`偏离 ${nov.map((d) => `「${d.what}」`).join("、")} 的核实没引用检查项（verify.refs 写 check:Cn）：GIX 核不了这一版验没验，给人的建议只能是「追问怎么证明没问题」`);
  if (!plan.outcome) out.push("没写结果一句话（outcome）：放行门退回用旧的一句话结论");
  return out.length ? `放行门偏离说明（只提示，不挡门）：${out.join("；")}。补完再 plan_submit 一版` : null;
}

/** 偏离卡分组（releaseBrief 和判门的提醒共用）：任务模型 / 检查项 / 范围三类差异 + 智能体的说明 → 卡片和措辞桶 */
export function attentionFor(o: {
  plan: { deviations: DeviationDecl[]; impact_paths: string[] } | null;
  intentHistory: IntentView[];
  checksDiff: ChecksDiff | null;
  checkNames?: Map<string, string>;
  outside: string[];
  asks?: Array<{ code: string; question: string }>;
  answered?: Set<string>;
  /** 融合 W2 G7：头提交上架构检查证据里的草图核对结果（没有为 null） */
  sketch?: (SketchFacts & { evidence_id?: string; check?: string }) | null;
}) {
  const h = o.intentHistory;
  const intentItems = h.length >= 2 ? classifyIntent(h[0]!, h[h.length - 1]!) : [];
  const items = [...intentItems, ...classifyChecks(o.checksDiff, o.checkNames), ...classifyScope(o.outside, o.plan?.impact_paths ?? []), ...classifySketch(o.sketch)];
  return attentionOf(items, o.plan?.deviations ?? [], o.asks ?? [], o.answered ?? new Set());
}

/* ───────── 汇总 ───────── */

export function releaseBrief(o: {
  plan: { version: number; outcome: string | null; summary: string | null; deviations: DeviationDecl[]; areas: AreaDecl[]; impact_paths: string[] } | null;
  intentHistory: IntentView[];
  checksDiff: ChecksDiff | null;
  checkNames?: Map<string, string>;
  files: FileStat[] | null;
  outside: string[];
  asks: Array<{ code: string; question: string }>;
  /** 人答过的卡号（智能体在偏离说明里写 asked=K-n；P2 起认已授权的回开始门提案，旧数据也认答过的发问卡） */
  answered?: Set<string>;
  /** P2：已授权的回开始门提案——没被智能体的偏离说明引用的，各成一张 authorized 卡（一句话带过） */
  backs?: Array<{ code: string; title: string; case_label: string; before: string | null; after: string | null; label: string | null; at: string | null }>;
  /** 当前头提交上回归的检查项（runs.ts） */
  regressions?: Regression[];
  trust: ReturnType<typeof trustOf>;
  /** 融合 W2 G7：头提交上的草图核对结果 */
  sketch?: (SketchFacts & { evidence_id?: string; check?: string; at?: string }) | null;
  /** 融合 W2 G9：去架构台看这次改动的深链（服务端拼好；没配架构台为 null） */
  archLink?: string | null;
  /** 融合 W4 补丁 C-1(a)：头提交上架构检查证据里约定内、描述待跟上的新依赖（调用方用 plannedUndescribedBrief 算好；只用类型，不依赖证据模块） */
  plannedUndescribed?: PlannedUndescribedBrief | null;
  /** 第二轮 R3：约定新建、代码已落、描述待补的模块（调用方用 plannedNewBrief 算好）；没有不出这个键 */
  plannedNew?: PlannedNewBrief | null;
}) {
  const h = o.intentHistory;
  const att = attentionFor(o);
  // P2：授权过的提案（智能体没在偏离说明里引用的）也进对照的「你已授权」一句话
  (o.backs ?? []).forEach((b, k) => {
    if (att.cards.some((c) => c.asked === b.code.toUpperCase())) return;
    att.cards.push({
      id: `b${k + 1}`, type: "back", group: "authorized", what: `${b.title}`, agreed: b.before, actual: b.after, why: b.case_label, impact: null,
      ...NO_DETAIL, asked: b.code, anchor: null, gix: [], explained: true, auto: true, ref: b.code,
    });
  });
  const outcome = o.plan?.outcome ? { text: o.plan.outcome, source: "outcome" as const, trimmed: false } : fallbackOutcome(o.plan?.summary);
  const areas = areasOf(o.files, o.plan?.areas ?? [], o.plan?.impact_paths ?? []);
  // gix#10019：难撤回按种类去重，一种一条，智能体的说明跟在括号里
  const hard = areas ? hardItems(areas.flatMap((a) => a.hard), areas.flatMap((a) => (a.hard_notes ?? []))).map(hardLabel) : [];
  return {
    outcome,
    regressions: o.regressions ?? [],
    plan_version: o.plan?.version ?? null,
    trust: o.trust,
    attention: {
      cards: att.cards,
      wording: att.wording,
      base: { intent_from: h[0]?.version ?? null, intent_to: h[h.length - 1]?.version ?? null, checks_baseline: o.checksDiff?.baseline_version ?? null },
    },
    areas,
    hard,
    /** gix#10019：不在方案影响范围里的文件数（测试不算）——「动了哪里」和那张偏离卡同一种数法 */
    scope_files: areas ? areas.reduce((x, a) => x + a.out_n, 0) : 0,
    /** 融合 W2 G7：结构和约定对照的总述（有草图核对证据才有）；偏离只提示，不进门的缺项 */
    structure: o.sketch ? structureSummary(o.sketch) : null,
    /** 融合 W2 G9：去架构台的深链（放在页面外框；图解里禁外部链接） */
    arch_link: o.archLink ?? null,
    /** 融合 W4 补丁 C-1(a)：「约定内的新连线，描述待跟上 N 条」（只提示，不拦；没有为 null） */
    planned_undescribed: o.plannedUndescribed ?? null,
    /** 第二轮 R3：「约定新建的模块 N 个，合入后说明书补」（只提示，不出偏离卡；没有时不出这个键，旧页面一字不差） */
    ...(o.plannedNew ? { planned_new_modules: o.plannedNew } : {}),
  };
}
export type ReleaseBrief = ReturnType<typeof releaseBrief>;

/** 结构对照一句话：核成了几处对不上 / 一致 / 没核成 */
export function structureSummary(sc: SketchFacts & { evidence_id?: string; check?: string; at?: string }) {
  // 第二轮 R3：约定新建的模块（planned_new）不算对不上——旧架构台没降级时也不计
  const open = sc.deviations.filter((d) => d.severity !== "info" && !d.planned_new).length;
  const text = sc.error
    ? `草图核对没出结果：${sc.error}（结构偏离这次看不到，不影响合不合）`
    : open
      ? `结构有 ${open} 处和约定的草图对不上（只提示，不拦合入）`
      : "结构和约定的草图一致";
  return { ok: !sc.error && open === 0, open, error: sc.error, text, check: sc.check ?? null, evidence_id: sc.evidence_id ?? null, at: sc.at ?? null, parse_issues: sc.parse_issues.length };
}
