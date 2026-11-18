import { compileGlossary, type GlossaryEntry } from "./glossary.ts";

/**
 * 图解核对 explain_lint（X7；S5 去模板化后只核「真不真、能不能看」）：
 * - ref：可点引用（data-ref）格式对、引用的检查项真实存在——防编造；
 * - template：技术完整性——页面有内容能渲染、没有外部资源、留着高度回报（审阅页靠它撑开图解）；
 * - term：技术名词 / 正文里的代码路径，只作建议（advice: true），不影响 ok。
 * 不再核字数、篇幅下限和固定结构（S5：只给原则，不限字数和格式）。字数照算，只作展示。
 * 数据块 #gix-explain 可选：有就拿它的 checks 核引用；没有就跳过依赖它的核对。
 */

export type ExplainSize = "one_screen" | "standard" | "large";
export type LintProblemKind = "ref" | "template" | "term";

export interface LintProblem {
  kind: LintProblemKind;
  detail: string;
  /** term 命中时：命中的词与「改用」 */
  word?: string;
  use?: string;
  /** 只是建议，不影响 ok（term 恒为 true） */
  advice?: boolean;
}

export interface LintResult {
  /** 只由 ref / template 决定；term 建议不影响 */
  ok: boolean;
  /** 数据块里自报的篇幅（只作展示；没有数据块或没写为 null） */
  size: ExplainSize | null;
  size_label: string | null;
  /** 正文字数（只作展示，不设上限） */
  words: number;
  /** S5 起不设字数上限，恒为 null（保留字段，向后兼容） */
  limit: null;
  by_part: Record<string, number>;
  problems: LintProblem[];
  /** 调用方给的改动规模（只回显，不再核篇幅下限） */
  changes: { files: number; lines: number | null } | null;
  tool: string;
}

export interface LintContext {
  /** 任务现有的检查项编号（C1..）；给了就要求引用的检查项都存在 */
  checks?: string[];
  /** 改动规模（只回显） */
  changes?: { files: number; lines?: number | null } | null;
  glossary: readonly GlossaryEntry[];
}

export const LINT_TOOL = "gix explain_lint v2（只核引用与技术完整性）";

const SIZE_OF: Record<string, ExplainSize> = { 一屏版: "one_screen", 标准版: "standard", 大版: "large", one_screen: "one_screen", standard: "standard", large: "large" };
export const SIZE_LABEL: Record<ExplainSize, string> = { one_screen: "一屏版", standard: "标准版", large: "大版" };

const PATH_RE = /[\w.-]+\/[\w./-]*\w\.(?:ts|tsx|js|jsx|json|md|css|html|py|go|swift|kt|java)\b|\b\w+\.(?:ts|tsx|js|jsx)\b/g;
export const CODE_REF_RE = /^code:[\w./-]+\.\w+:\d+(?:-\d+)?$/;
export const CHECK_REF_RE = /^check:C\d+$/;
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const EXTERNAL_URL = /^(https?:)?\/\//i;
/** 样式里引外部资源：url(http…) / url(//…) / @import */
const CSS_EXTERNAL = /url\(\s*['"]?\s*((?:https?:)?\/\/[^'")\s]+)|@import\s+(?:url\()?\s*['"]?([^'")\s;]+)/gi;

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

/** 字数（只作展示）：每个汉字 1；连写的字母数字 1 串算 1；标点空格不算 */
export function countWords(s: string): number {
  const cjk = (s.match(/[㐀-䶿一-鿿豈-﫿]/g) || []).length;
  const lat = (s.match(/[A-Za-z0-9]+(?:[.\-+'%][A-Za-z0-9]+)*%?/g) || []).length;
  return cjk + lat;
}

interface Frame {
  tag: string;
  a: Record<string, string>;
  ref?: RefEl;
}
interface RefEl {
  ref: string;
  text: string;
}

interface Parsed {
  partText: Record<string, string>;
  counted: string;
  visible: Array<{ text: string; inSvg: boolean }>;
  refs: RefEl[];
  external: string[];
  scripts: string[];
  dataBlock: string | null;
  hasWrap: boolean;
  /** 有没有能看的东西（正文文字、图或图片） */
  hasContent: boolean;
}

function cssExternal(css: string, out: string[]): void {
  CSS_EXTERNAL.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CSS_EXTERNAL.exec(css))) {
    if (m[1]) out.push("样式 url(" + m[1] + ")");
    else if (m[2]) out.push("样式 @import " + m[2]);
  }
}

function parse(html: string): Parsed {
  const tokRe = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<style\b[^>]*>([\s\S]*?)<\/style\s*>|<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^>]*?)?)\s*(\/?)>|([^<]+)/g;
  const stack: Frame[] = [];
  const R: Parsed = { partText: {}, counted: "", visible: [], refs: [], external: [], scripts: [], dataBlock: null, hasWrap: false, hasContent: false };
  const has = (pred: (f: Frame) => boolean) => stack.some(pred);
  const isWrap = (f: Frame) => hasClass(f.a, "wrap");
  let m: RegExpExecArray | null;
  while ((m = tokRe.exec(html))) {
    if (m[0].startsWith("<!--")) continue;
    if (m[0].startsWith("<style")) {
      cssExternal(m[3] ?? "", R.external);
      continue;
    }
    if (m[0].startsWith("<script")) {
      const a = attrs(m[1] || "");
      if (a.id === "gix-explain") R.dataBlock = m[2] ?? null;
      else R.scripts.push(m[2] ?? "");
      if (a.src) R.external.push("script src=" + a.src);
      continue;
    }
    if (m[8] !== undefined) {
      const raw = decode(m[8]);
      if (!raw.trim()) continue;
      const inHead = has((f) => f.tag === "head" || f.tag === "title");
      if (!inHead) {
        R.hasContent = true;
        R.visible.push({ text: raw, inSvg: has((f) => f.tag === "svg") });
      }
      for (const f of stack) if (f.ref) f.ref.text += raw;
      // 字数只作展示：有 .wrap 时只数 .wrap 里的；图里的字、标题、代码、可点引用不计
      const inBody = R.hasWrap ? has(isWrap) : !inHead;
      const nocount = has((f) => f.tag === "svg" || f.tag === "h2" || f.tag === "code" || f.tag === "pre" || "data-nocount" in f.a || "data-ref" in f.a);
      if (inBody && !nocount) {
        R.counted += raw + "\n";
        const partF = stack.find((f) => f.a["data-part"]);
        if (partF) R.partText[partF.a["data-part"]!] = (R.partText[partF.a["data-part"]!] || "") + raw + "\n";
      }
      continue;
    }
    const close = m[4] === "/";
    const tag = m[5]!.toLowerCase();
    if (close) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i]!.tag !== tag) i--;
      if (i >= 0) stack.length = i;
      continue;
    }
    const a = attrs(m[6] || "");
    for (const k of ["src", "href", "srcset", "poster", "data", "action", "xlink:href"]) if (a[k] && EXTERNAL_URL.test(a[k]!.trim())) R.external.push(`${tag} ${k}=${a[k]}`);
    if (tag === "link" && a.rel && /stylesheet/i.test(a.rel) && !R.external.some((x) => x.startsWith("link "))) R.external.push("link stylesheet");
    if (a.style) cssExternal(a.style, R.external);
    if (tag === "svg" || tag === "img" || tag === "canvas") R.hasContent = true;
    const frame: Frame = { tag, a };
    if (isWrap(frame)) R.hasWrap = true;
    if ("data-ref" in a) {
      frame.ref = { ref: a["data-ref"]!, text: "" };
      R.refs.push(frame.ref);
    }
    if (!VOID.has(tag) && m[7] !== "/") stack.push(frame);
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

/** 数据块（没有或解析不了返回 null） */
/**
 * 「列宽塌掉」（gix#10011 plan-v5 的「动了哪里」）：ul.checks 的每行按三列排（编号 44px / 类别 104px / 说明），
 * 一行不以检查项编号（data-ref="check:" 或 class="no"）开头，内容就落进窄列。返回这样的行数。
 */
export function squeezedChecks(html: string): number {
  let n = 0;
  for (const ul of html.matchAll(/<ul\b[^>]*class\s*=\s*["'][^"']*\bchecks\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi))
    for (const li of ul[1]!.matchAll(/<li\b[^>]*>\s*(<[^>]+>)?/gi)) {
      const first = li[1] ?? "";
      if (!/data-ref\s*=\s*["']check:/i.test(first) && !/class\s*=\s*["'][^"']*\bno\b/i.test(first)) n++;
    }
  return n;
}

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

  /* 数据块可选：有就用来核引用；写坏了（不是 JSON）算模板问题，免得引用核对悄悄失效 */
  let D: DataBlock | null = null;
  if (R.dataBlock !== null && R.dataBlock.trim())
    try {
      const v = JSON.parse(R.dataBlock) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) D = v as DataBlock;
      else P("template", "数据块 #gix-explain 不是 JSON 对象（数据块可以不写；写了就要是合法 JSON 对象）");
    } catch {
      P("template", "数据块 #gix-explain 不是合法 JSON（数据块可以不写；写了就要能解析）");
    }
  const size: ExplainSize | null = D && typeof D.size === "string" ? (SIZE_OF[D.size] ?? null) : null;

  /* 1 引用（真不真）：格式对、检查项在任务里存在（没有任务上下文时对数据块 checks） */
  const taskChecks = ctx.checks ? new Set(ctx.checks) : null;
  const declared = D && Array.isArray(D.checks) ? new Set(D.checks.map((c) => c?.id).filter((x): x is string => typeof x === "string")) : null;
  const reported = new Set<string>();
  for (const ref of R.refs) {
    if (!CODE_REF_RE.test(ref.ref) && !CHECK_REF_RE.test(ref.ref)) {
      P("ref", `引用格式不对：data-ref="${ref.ref}"（只认 code:路径:行 / code:路径:起-止 / check:C1）`);
      continue;
    }
    if (!ref.ref.startsWith("check:")) continue;
    const id = ref.ref.slice(6);
    if (reported.has(id)) continue;
    if (taskChecks && !taskChecks.has(id)) {
      reported.add(id);
      P("ref", `引用了任务里不存在的检查项 ${id}（先 checks_upsert 加上，或改引用）`);
    } else if (!taskChecks && declared && !declared.has(id)) {
      reported.add(id);
      P("ref", `引用了数据块 checks 里没有的检查项 ${id}`);
    }
  }
  if (taskChecks && declared) for (const id of declared) if (!taskChecks.has(id) && !reported.has(id)) P("ref", `数据块 checks 里的 ${id} 在任务里不存在`);

  /* 2 技术完整性（能不能看）：图解托管在 GIX 上给人看，要有内容、不引外部资源、留高度回报 */
  if (!R.hasContent) P("template", "页面上没有能看的内容（没有文字、图或图片）");
  if (R.external.length) P("template", "引了外部资源（审阅页离线也要能看，样式、图、脚本都内联）：" + [...new Set(R.external)].join("；"));
  if (!/gix-height/.test(R.scripts.join("\n"))) P("template", "没有高度回报脚本（postMessage gix-height）：审阅页靠它把图解撑开，从参考示例拷头脚本");
  const squeezed = squeezedChecks(html);
  if (squeezed) P("template", `${squeezed} 行套用了「怎么证明」的检查项列表（ul.checks：编号 / 类别 / 说明三列，第一列只有 44px），却不以检查项编号开头，文字会挤进窄列（每行五六个字）：「动了哪里」改用 ul.areas（见 TEMPLATE.md）`);

  /* 3 技术名词（只作建议）：正文和图里的字都查；长词优先，同一处只报一次 */
  const terms = compileGlossary(ctx.glossary);
  const seen = new Set<string>();
  for (const v of R.visible) {
    let s = v.text;
    for (const t of terms) {
      t.re.lastIndex = 0;
      s = s.replace(t.re, (hit) => {
        const key = hit + (v.inSvg ? "@svg" : "");
        if (!seen.has(key)) {
          seen.add(key);
          P("term", `用了技术名词「${hit}」${v.inSvg ? "（图里）" : ""}${t.use ? `，可以改用：${t.use}` : ""}`, { word: t.word, ...(t.use ? { use: t.use } : {}), advice: true });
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
        P("term", `正文里出现代码路径「${pm[0]}」：路径可以放进 data-ref，正文写大白话名称`, { advice: true });
      }
    }
  }

  const words = countWords(R.counted);
  const byPart: Record<string, number> = {};
  for (const k of Object.keys(R.partText)) byPart[k] = countWords(R.partText[k]!);
  const ch = ctx.changes ? { files: ctx.changes.files, lines: ctx.changes.lines ?? null } : null;
  return { ok: !problems.some(blocking), size, size_label: size ? SIZE_LABEL[size] : null, words, limit: null, by_part: byPart, problems, changes: ch, tool: LINT_TOOL };
}

/** 影响 ok 的问题（ref / template）；term 建议不算 */
export const blocking = (p: { kind: string; advice?: boolean }): boolean => !p.advice && p.kind !== "term";

/** 一行摘要（给 next.text / attention） */
export function lintSummary(r: Pick<LintResult, "ok" | "size_label" | "words" | "problems">): string {
  const head = `${r.size_label ? `${r.size_label} · ` : ""}${r.words} 字`;
  const advice = r.problems.filter((p) => !blocking(p)).length;
  const tip = advice ? `，${advice} 条用词建议` : "";
  if (r.ok) return `${head} · 核对通过${tip}`;
  const bad = r.problems.filter(blocking);
  const kinds = [...new Set(bad.map((p) => KIND_LABEL[p.kind] ?? p.kind))].join("、");
  return `${head} · 核对没过（${bad.length} 处：${kinds}${tip}）`;
}

/** 问题类别名；旧结果里可能还有 structure / words / size_floor，查不到时调用方退回 kind 本身 */
export const KIND_LABEL: Record<string, string> = { ref: "引用", template: "页面", term: "用词建议", structure: "结构", words: "字数", size_floor: "篇幅太小" };
