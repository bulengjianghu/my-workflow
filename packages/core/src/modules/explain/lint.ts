import { compileGlossary, type GlossaryEntry } from "./glossary.ts";

/**
 * 图解核对 explain_lint（X7；规则同图解模板第 4 版 TEMPLATE.md 第 2–6 节、check.js v4，改写成服务端版）。
 * 只认模板约定的标记，不猜正文：各部分 = 带 data-part 的元素，篇幅 = 数据块 #gix-explain 的 size，
 * 可点引用 = data-ref，没覆盖的 = data-gap。核对五类：结构、字数、技术名词、引用、篇幅下限（GIX 按改动规模核）。
 */

export type ExplainSize = "one_screen" | "standard" | "large";
export type LintProblemKind = "structure" | "words" | "term" | "ref" | "size_floor" | "template";

export interface LintProblem {
  kind: LintProblemKind;
  detail: string;
  /** term 命中时：命中的词与「改用」 */
  word?: string;
  use?: string;
}

export interface LintResult {
  ok: boolean;
  size: ExplainSize | null;
  size_label: string | null;
  words: number;
  limit: number | null;
  by_part: Record<string, number>;
  problems: LintProblem[];
  /** 下限是按什么改动规模核的（没给改动规模时 null） */
  changes: { files: number; lines: number | null } | null;
  tool: string;
}

export interface LintContext {
  /** 任务现有的检查项编号（C1..）；给了就要求引用的检查项都存在 */
  checks?: string[];
  /** 改动规模：文件数 / 行数（增 + 删）；给了才核篇幅下限 */
  changes?: { files: number; lines?: number | null } | null;
  glossary: readonly GlossaryEntry[];
}

export const LINT_TOOL = "gix explain_lint v1（模板第 4 版）";

const SIZE_OF: Record<string, ExplainSize> = { 一屏版: "one_screen", 标准版: "standard", 大版: "large", one_screen: "one_screen", standard: "standard", large: "large" };
export const SIZE_LABEL: Record<ExplainSize, string> = { one_screen: "一屏版", standard: "标准版", large: "大版" };
/** 拍板 3：一屏版 ≤150 / 标准版 ≤600；大版 = 标准部分 ≤600 + 关键流程 ≤150（模板 E1） */
export const LIMITS: Record<ExplainSize, number> = { one_screen: 150, standard: 600, large: 750 };
const FLOW_LIMIT = 150;
/** 篇幅下限（K3-D3）：超过任一项就不能交一屏版 */
export const ONE_SCREEN_MAX = { files: 3, lines: 80 };

const ORDER = ["summary", "attention", "problem", "cause", "goal", "plan", "impact", "proof", "flow"];
const PART_NAMES: Record<string, string> = { summary: "一句话", attention: "合入前请留意", problem: "问题", cause: "根因", goal: "目标", plan: "方案", dropped: "放弃的方案", impact: "影响范围", proof: "怎么证明的", flow: "关键流程", compare: "改前改后图" };
const PATH_RE = /[\w.-]+\/[\w./-]*\w\.(?:ts|tsx|js|jsx|json|md|css|html|py|go|swift|kt|java)\b|\b\w+\.(?:ts|tsx|js|jsx)\b/g;
export const CODE_REF_RE = /^code:[\w./-]+\.\w+:\d+(?:-\d+)?$/;
export const CHECK_REF_RE = /^check:C\d+$/;
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const FORBIDDEN = new Set(["button", "input", "form", "select", "textarea"]);

const hasClass = (a: Record<string, string>, c: string) => !!a.class && a.class.split(/\s+/).includes(c);

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (_m, e: string) => {
    e = e.toLowerCase();
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[e] ?? "";
  });
}
function attrs(s: string): Record<string, string> {
  const o: Record<string, string> = {};
  const re = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) o[m[1]!.toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return o;
}

/** 字数（模板第 4 节 / E3）：每个汉字 1；连写的字母数字 1 串算 1；标点空格不算 */
export function countWords(s: string): number {
  const cjk = (s.match(/[㐀-䶿一-鿿豈-﫿]/g) || []).length;
  const lat = (s.match(/[A-Za-z0-9]+(?:[.\-+'%][A-Za-z0-9]+)*%?/g) || []).length;
  return cjk + lat;
}

interface Frame {
  tag: string;
  a: Record<string, string>;
  ref?: RefEl;
  gap?: GapEl;
}
interface RefEl {
  ref: string;
  tag: string;
  text: string;
  inSvg: boolean;
  part: string | null;
  focusable: boolean;
}
interface GapEl {
  id: string;
  text: string;
  dashed: boolean;
  inSvg: boolean;
  part: string | null;
}

interface Parsed {
  parts: string[];
  partText: Record<string, string>;
  counted: string;
  visible: Array<{ text: string; inSvg: boolean }>;
  refs: RefEl[];
  gapEls: GapEl[];
  forbidden: string[];
  external: string[];
  scripts: string[];
  dataBlock: string | null;
  attnItems: number;
  partSvg: Record<string, boolean>;
  partHasDropped: boolean;
  impactMatrix: boolean;
  hasWrap: boolean;
}

function parse(html: string): Parsed {
  const tokRe = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^>]*?)?)\s*(\/?)>|([^<]+)/g;
  const stack: Frame[] = [];
  const R: Parsed = { parts: [], partText: {}, counted: "", visible: [], refs: [], gapEls: [], forbidden: [], external: [], scripts: [], dataBlock: null, attnItems: 0, partSvg: {}, partHasDropped: false, impactMatrix: false, hasWrap: false };
  const has = (pred: (f: Frame) => boolean) => stack.some(pred);
  const isWrap = (f: Frame) => hasClass(f.a, "wrap");
  let m: RegExpExecArray | null;
  while ((m = tokRe.exec(html))) {
    if (m[0].startsWith("<!--") || m[0].startsWith("<style")) continue;
    if (m[0].startsWith("<script")) {
      const a = attrs(m[1] || "");
      if (a.id === "gix-explain") R.dataBlock = m[2] ?? null;
      else R.scripts.push(m[2] ?? "");
      if (a.src) R.external.push("script src=" + a.src);
      continue;
    }
    if (m[7] !== undefined) {
      const raw = decode(m[7]);
      if (!raw.trim()) continue;
      // 没有 .wrap 时（不是照模板写的）退回数 body 里全部文字
      const inBody = R.hasWrap ? has(isWrap) : true;
      if (!inBody) continue;
      const inSvg = has((f) => f.tag === "svg");
      // K3-D2：代码（<code> / <pre>）与可点引用（data-ref）的显示文字不计字数（仍查技术名词）
      const nocount = inSvg || has((f) => f.tag === "h2" || f.tag === "code" || f.tag === "pre" || "data-nocount" in f.a || "data-ref" in f.a || f.tag === "title" || f.tag === "head");
      const partF = stack.find((f) => f.a["data-part"]);
      const part = partF ? partF.a["data-part"]! : null;
      if (!has((f) => f.tag === "head" || f.tag === "title")) R.visible.push({ text: raw, inSvg });
      if (!nocount) {
        R.counted += raw + "\n";
        if (part) R.partText[part] = (R.partText[part] || "") + raw + "\n";
      }
      for (const f of stack) if (f.ref) f.ref.text += raw;
      for (const f of stack) if (f.gap) f.gap.text += raw;
      continue;
    }
    const close = m[3] === "/";
    const tag = m[4]!.toLowerCase();
    if (close) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i]!.tag !== tag) i--;
      if (i >= 0) stack.length = i;
      continue;
    }
    const a = attrs(m[5] || "");
    if (FORBIDDEN.has(tag)) R.forbidden.push(tag);
    for (const k of ["src", "href"]) if (a[k] && /^(https?:)?\/\//i.test(a[k]!)) R.external.push(`${tag} ${k}=${a[k]}`);
    if (tag === "link" && a.rel && /stylesheet/i.test(a.rel)) R.external.push("link stylesheet");
    const frame: Frame = { tag, a };
    if (isWrap(frame)) R.hasWrap = true;
    const partF = stack.find((f) => f.a["data-part"]);
    if (a["data-part"]) {
      R.parts.push(a["data-part"]);
      if (a["data-part"] === "dropped" && partF && partF.a["data-part"] === "plan") R.partHasDropped = true;
    }
    if (hasClass(a, "impact") && partF && partF.a["data-part"] === "impact") R.impactMatrix = true;
    if (tag === "svg" && partF) R.partSvg[partF.a["data-part"]!] = true;
    if (tag === "svg" && a["data-part"]) R.partSvg[a["data-part"]] = true;
    if (tag === "li" && has((f) => f.a["data-part"] === "attention")) R.attnItems++;
    if ("data-ref" in a) {
      frame.ref = { ref: a["data-ref"]!, tag, text: "", inSvg: has((f) => f.tag === "svg"), part: partF ? partF.a["data-part"]! : null, focusable: tag === "a" ? "href" in a : a.tabindex === "0" };
      R.refs.push(frame.ref);
    }
    if ("data-gap" in a) {
      frame.gap = { id: a["data-gap"]!, text: "", dashed: false, inSvg: has((f) => f.tag === "svg"), part: partF ? partF.a["data-part"]! : null };
      R.gapEls.push(frame.gap);
    }
    if (hasClass(a, "bx-dash")) {
      const g = [...stack].reverse().find((f) => f.gap);
      if (g) g.gap!.dashed = true;
    }
    if (!VOID.has(tag) && m[6] !== "/") stack.push(frame);
  }
  return R;
}

interface DataBlock {
  size?: string;
  type?: string;
  attention?: unknown[];
  checks?: Array<{ id: string }>;
  gaps?: Array<{ id: string; name: string }>;
  refs?: Array<{ ref: string; label: string }>;
  scope_files?: string[];
}

/** 数据块（解析不了返回 null） */
export function explainDataBlock(html: string): DataBlock | null {
  const d = parse(html).dataBlock;
  if (!d) return null;
  try {
    return JSON.parse(d) as DataBlock;
  } catch {
    return null;
  }
}

/** 核对一份图解 */
export function lintExplain(html: string, ctx: LintContext): LintResult {
  const R = parse(html);
  const problems: LintProblem[] = [];
  const P = (kind: LintProblemKind, detail: string, extra: Partial<LintProblem> = {}) => problems.push({ kind, detail, ...extra });

  let D: DataBlock | null = null;
  if (R.dataBlock === null) P("structure", "没有数据块 <script type=\"application/json\" id=\"gix-explain\">：从模板同篇幅的样例复制后再改");
  else
    try {
      D = JSON.parse(R.dataBlock) as DataBlock;
    } catch {
      P("structure", "数据块 #gix-explain 不是合法 JSON");
    }
  const top = R.parts.filter((x) => x !== "dropped");
  const size: ExplainSize | null = D?.size ? (SIZE_OF[D.size] ?? null) : null;
  if (D && !size) P("structure", `数据块 size「${D.size ?? ""}」不是 一屏版 / 标准版 / 大版`);
  if (!R.parts.length) P("structure", "没有任何 data-part 标记：图解要按模板的固定结构写（一屏版 summary / compare / proof；标准版 summary / problem / cause|goal / plan / impact / proof）");

  /* 1 结构要素 */
  if (size) {
    const isReq = D?.type === "需求" || D?.type === "requirement";
    let need: string[];
    if (size === "one_screen") need = ["summary", "compare", "proof"];
    else {
      need = ["summary", "problem", isReq ? "goal" : "cause", "plan", "impact", "proof"];
      if (size === "large") need.push("flow");
    }
    for (const k of need) if (!top.includes(k)) P("structure", `缺「${PART_NAMES[k]}」（data-part="${k}"）`);
    const allowed = new Set(size === "one_screen" ? need : [...need, "attention"]);
    for (const k of top) if (!allowed.has(k)) P("structure", `${SIZE_LABEL[size]}不该有「${PART_NAMES[k] ?? k}」`);
    const dup = top.filter((k, i) => top.indexOf(k) !== i);
    if (dup.length) P("structure", "重复的部分：" + [...new Set(dup)].join("、"));
    const ord = size === "one_screen" ? need : ORDER;
    const idx = top.map((k) => ord.indexOf(k)).filter((i) => i >= 0);
    if (idx.some((v, i) => i > 0 && v < idx[i - 1]!)) P("structure", "各部分顺序不对（应为 " + ord.filter((k) => top.includes(k)).map((k) => PART_NAMES[k]).join(" → ") + "）");
    if (size === "one_screen") {
      if (top.includes("compare") && !R.partSvg.compare) P("structure", "「改前改后图」里没有图（svg）");
    } else {
      if (top.includes("plan") && !R.partSvg.plan) P("structure", "「方案」里没有改前改后图（svg）");
      if (top.includes("impact") && !R.impactMatrix) P("structure", "「影响范围」没有矩阵（.impact：哪些情况走新做法、哪些不变）");
      if (top.includes("plan") && !R.partHasDropped) P("structure", "「方案」里没有「放弃的方案」（data-part=\"dropped\"；真没有别的做法也要写一行说明）");
      if ((D?.checks ?? []).length && top.includes("proof") && !R.partSvg.proof) P("structure", "「怎么证明的」没有覆盖图（svg）");
      if (size === "large" && top.includes("flow") && !R.partSvg.flow) P("structure", "「关键流程」没有时序图（svg）");
      if (R.attnItems > 2) P("structure", `「合入前请留意」${R.attnItems} 条，最多 2 条`);
    }
    if (D && R.attnItems !== (D.attention ?? []).length) P("structure", `「合入前请留意」页面 ${R.attnItems} 条，数据块 ${(D.attention ?? []).length} 条`);
    const gapIds = new Set((D?.gaps ?? []).map((g) => g.id));
    for (const g of D?.gaps ?? []) {
      const el = R.gapEls.find((e) => e.id === g.id);
      if (!el) P("structure", `没覆盖「${g.name}」在图上没有虚线段（data-gap="${g.id}"）`);
      else {
        if (!el.inSvg || el.part !== "proof") P("structure", `没覆盖「${g.name}」不在「怎么证明的」的图里`);
        if (!el.dashed) P("structure", `没覆盖「${g.name}」没画成虚线（class="bx-dash"）`);
        if (!/没覆盖/.test(el.text)) P("structure", `没覆盖「${g.name}」图上没标「没覆盖」`);
      }
    }
    for (const e of R.gapEls) if (!gapIds.has(e.id)) P("structure", `图上的虚线段 data-gap="${e.id}" 在数据块 gaps 里没有`);
  }

  /* 2 字数 */
  const words = countWords(R.counted);
  const byPart: Record<string, number> = {};
  for (const k of Object.keys(R.partText)) byPart[k] = countWords(R.partText[k]!);
  const limit = size ? LIMITS[size] : null;
  if (size && limit !== null && words > limit) P("words", `正文 ${words} 字，超过${SIZE_LABEL[size]}上限 ${limit}`);
  if (size === "large") {
    const flow = byPart.flow ?? 0;
    if (flow > FLOW_LIMIT) P("words", `「关键流程」${flow} 字，超过 ${FLOW_LIMIT}`);
    if (words - flow > LIMITS.standard) P("words", `除「关键流程」外 ${words - flow} 字，超过 ${LIMITS.standard}`);
  }

  /* 3 技术名词（正文和图里的字都查；长词优先，同一处只报一次） */
  const terms = compileGlossary(ctx.glossary);
  const seen = new Set<string>();
  for (const v of R.visible) {
    const masked = { s: v.text };
    for (const t of terms) {
      t.re.lastIndex = 0;
      masked.s = masked.s.replace(t.re, (hit) => {
        const key = hit + (v.inSvg ? "@svg" : "");
        if (!seen.has(key)) {
          seen.add(key);
          P("term", `用了技术名词「${hit}」${v.inSvg ? "（图里）" : ""}${t.use ? `，改用：${t.use}` : ""}`, { word: t.word, ...(t.use ? { use: t.use } : {}) });
        }
        return "\u0000".repeat(hit.length);
      });
    }
    PATH_RE.lastIndex = 0;
    let pm: RegExpExecArray | null;
    while ((pm = PATH_RE.exec(v.text))) {
      const key = "path:" + pm[0];
      if (!seen.has(key)) {
        seen.add(key);
        P("term", `正文里出现代码路径「${pm[0]}」：路径只放进 data-ref，正文写大白话名称`);
      }
    }
  }

  /* 4 引用：格式、检查项存在、与数据块一致 */
  const listed = new Map((D?.refs ?? []).map((x) => [x.ref, x]));
  const declared = new Set((D?.checks ?? []).map((c) => c.id));
  const taskChecks = ctx.checks ? new Set(ctx.checks) : null;
  const used = new Set<string>();
  const proofRefs = new Set<string>();
  for (const ref of R.refs) {
    used.add(ref.ref);
    const text = ref.text.replace(/\s+/g, " ").trim();
    if (!CODE_REF_RE.test(ref.ref) && !CHECK_REF_RE.test(ref.ref)) {
      P("ref", `引用格式不对：data-ref="${ref.ref}"（只认 code:路径:行 / code:路径:起-止 / check:C1）`);
      continue;
    }
    if (D && !listed.has(ref.ref)) P("ref", `data-ref="${ref.ref}" 在数据块 refs 里没有`);
    else if (D && listed.get(ref.ref)!.label !== text) P("ref", `data-ref="${ref.ref}" 显示「${text}」，数据块写的是「${listed.get(ref.ref)!.label}」`);
    if (!ref.focusable) P("ref", `data-ref="${ref.ref}" 不能用键盘点（<a> 要有 href="#"，图里的 <g> 要 tabindex="0"）`);
    if (ref.ref.startsWith("code:")) {
      if (ref.inSvg || ref.tag !== "a") P("ref", `代码引用 ${ref.ref} 只能写成正文里的 <a>`);
      if (!text) P("ref", `代码引用 ${ref.ref} 没有显示名称`);
    } else {
      const id = ref.ref.slice(6);
      if (taskChecks && !taskChecks.has(id)) P("ref", `引用了任务里不存在的检查项 ${id}（先 checks_upsert 加上，或改引用）`);
      else if (!taskChecks && D && !declared.has(id)) P("ref", `引用了数据块 checks 里没有的检查项 ${id}`);
      if (text !== id) P("ref", `检查项引用 ${ref.ref} 应只显示编号「${id}」，现在是「${text}」`);
      if (ref.part === "proof") proofRefs.add(id);
    }
  }
  for (const x of D?.refs ?? []) if (!used.has(x.ref)) P("ref", `数据块 refs 里的 ${x.ref} 页面上没有`);
  for (const id of declared) {
    if (taskChecks && !taskChecks.has(id)) P("ref", `数据块 checks 里的 ${id} 在任务里不存在`);
    if (!proofRefs.has(id)) P("ref", `检查项 ${id} 没在「怎么证明的」里写成可点引用`);
    if (size && size !== "one_screen" && !R.refs.some((x) => x.ref === "check:" + id && x.inSvg && x.part === "proof")) P("ref", `检查项 ${id} 没标在覆盖图上`);
  }

  /* 5 篇幅下限（改动大却交一屏版） */
  const ch = ctx.changes ? { files: ctx.changes.files, lines: ctx.changes.lines ?? null } : null;
  if (ch && size === "one_screen" && (ch.files > ONE_SCREEN_MAX.files || (ch.lines !== null && ch.lines > ONE_SCREEN_MAX.lines)))
    P("size_floor", `改动 ${ch.files} 个文件${ch.lines !== null ? ` / ${ch.lines} 行` : ""}，超过一屏版的范围（≤${ONE_SCREEN_MAX.files} 个文件且 ≤${ONE_SCREEN_MAX.lines} 行）：至少写标准版`);

  /* 模板硬规则：图解托管在 GIX 上给人看，不能带按钮表单和外部资源；要能回报高度 */
  if (R.forbidden.length) P("template", "图解里不能有按钮或表单：" + [...new Set(R.forbidden)].join("、"));
  if (R.external.length) P("template", "引了外部资源：" + R.external.join("；"));
  if (!/gix-height/.test(R.scripts.join("\n"))) P("template", "头脚本里没有高度回报（postMessage gix-height）：从模板样例复制头脚本，不要删");

  return { ok: problems.length === 0, size, size_label: size ? SIZE_LABEL[size] : null, words, limit, by_part: byPart, problems, changes: ch, tool: LINT_TOOL };
}

/** 一行摘要（给 next.text / 缺项 reason） */
export function lintSummary(r: LintResult): string {
  const head = `${r.size_label ?? "篇幅不明"} · ${r.words}${r.limit ? ` / ${r.limit}` : ""} 字`;
  if (r.ok) return `${head} · 核对通过`;
  const kinds = [...new Set(r.problems.map((p) => KIND_LABEL[p.kind]))].join("、");
  return `${head} · 核对没过（${r.problems.length} 处：${kinds}）`;
}

export const KIND_LABEL: Record<LintProblemKind, string> = { structure: "结构", words: "字数", term: "技术名词", ref: "引用", size_floor: "篇幅太小", template: "模板" };
