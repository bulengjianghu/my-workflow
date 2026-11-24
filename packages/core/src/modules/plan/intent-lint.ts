import type { ServiceDeps } from "../../context.ts";
import type { Project } from "../../domain/entities.ts";
import { GixError } from "../../tools/result.ts";
import { compileGlossary, glossaryOf, type GlossaryEntry } from "../explain/glossary.ts";
import { projectById } from "../task/repo.ts";
import { PART_LABEL, type Intent, type IntentStatement } from "./start.ts";

/**
 * 任务模型质量核对（IQ，决策 IQ-D1..D5）：开始门让人快速看懂任务、当场决定。
 * - 「智能体定的」（source.kind = agent）：有明显答案、可撤回的技术取舍，智能体定了、写理由（source.why），人可推翻；
 *   旧数据 kind = inferred 且 ref 以「智能体定」开头的，读的时候按 agent 显示（normalizeIntent）。
 * - 出处能定位：code 出处是仓库内完整相对路径 + 行号（path:line / path:a-b），多个用「；」分隔；定位不了的按推断算（待补到行）。
 * - 术语有人话：项目词表里的词出现在陈述里，要么放在人话后面的括号里，要么紧跟括号写人话解释。
 * agent 缺理由硬拒（结构问题，同范围题核对）；出处 / 术语只提示（hint + intent_lint），不拦。
 */

export type IntentProblemKind = "source" | "term";
export interface IntentProblem {
  /** 陈述序号（statements 下标，0 起） */
  i: number;
  /** 给人看的位置：「现在 第 3 条」 */
  at: string;
  kind: IntentProblemKind;
  /** source：出了问题的那一段出处；term：命中的词 */
  ref?: string;
  word?: string;
  /** 出处问题的类别：dir 只到目录 / noline 没有行号 / partial 路径不完整 / missing 主干上找不到（design：草图里找不到）/ ambiguous 对上多个 / range 行号超出 / format 写法不对 / nopath 没有文件路径 / nosketch 指约定草图却没交草图 */
  code?: string;
  detail: string;
}
export interface IntentLint {
  ok: boolean;
  problems: IntentProblem[];
  /** 代码出处有没有在主干上核过（项目没登记本机仓库 / 读不到时为 false，只核了写法） */
  repo_checked: boolean;
}

/* ───────── 「智能体定的」：新类别与旧数据兼容 ───────── */

const LEGACY_AGENT = /^\s*智能体定(?:的)?\s*[：:·]?\s*/;
/** 旧写法把理由塞在 text 里（「……。为什么这样定：……」），读的时候拆出来 */
const WHY_IN_TEXT = /[。；;]?\s*(?:为什么这样定|理由)[：:]\s*/;

export function normalizeSource(src: IntentStatement["source"] | undefined | null): IntentStatement["source"] {
  const s = src ?? { kind: "inferred" as const };
  if (s.kind === "inferred" && typeof s.ref === "string" && LEGACY_AGENT.test(s.ref)) {
    const rest = s.ref.replace(LEGACY_AGENT, "").trim();
    return { kind: "agent", ...(rest ? { ref: rest } : {}), ...(s.why ? { why: s.why } : {}) };
  }
  return s;
}

/** 旧数据兼容：kind=inferred + ref「智能体定…」→ agent；理由写在 text 里的拆到 why（只在读的时候做，库里不改） */
export function normalizeStatement(s: IntentStatement): IntentStatement {
  const src = normalizeSource(s.source);
  if (src.kind !== "agent" || src.why || s.source.kind === "agent") return src === s.source ? s : { ...s, source: src };
  const m = WHY_IN_TEXT.exec(s.text);
  if (!m || m.index < 4) return { ...s, source: src };
  const why = s.text.slice(m.index + m[0].length).trim();
  return { ...s, text: s.text.slice(0, m.index).trim().replace(/[。；;]$/, "") + "。", source: { ...src, ...(why ? { why } : {}) } };
}

export function normalizeIntent<T extends { statements: IntentStatement[] }>(i: T): T {
  return { ...i, statements: i.statements.map(normalizeStatement) };
}

/** 提交时的硬性要求：agent 必须带理由（缺了抛 bad_input，一次列全） */
export function assertIntent(i: Intent | undefined | null): void {
  if (!i) return;
  const bad = i.statements.map((s, k) => ({ s, k })).filter(({ s }) => s.source.kind === "agent" && !s.source.why?.trim());
  if (!bad.length) return;
  throw new GixError(
    "bad_input",
    `「智能体定的」陈述缺理由（${bad.length} 条）`,
    `${bad.map(({ s, k }) => `${at(i.statements, k)}「${cut(s.text, 30)}」`).join("；")}：source.why 写一句为什么这样定（为什么答案明显、以后怎么改回），text 只写定了什么。` +
      "人看到的是「智能体定的 · 你可推翻」，没有理由就没法判断要不要推翻",
  );
}

/* ───────── 出处定位 ───────── */

/** 一段代码出处：path:line / path:a-b，后面可带括号说明（「（ping）」） */
const PC = "[^\\s:：；;、，,（）()]";
const SEG_RE = new RegExp(`^(${PC}+?):(\\d+)(?:\\s*[-–]\\s*(\\d+))?\\s*(?:[（(][^（）()]*[)）])?$`);
const PATHISH_RE = new RegExp(`${PC}*\\/${PC}*|${PC}+\\.[A-Za-z0-9]{1,6}(?![A-Za-z0-9])`, "g");

export interface CodeSeg {
  raw: string;
  path: string | null;
  a: number | null;
  b: number | null;
  /** 写法层面的问题（不看仓库） */
  problem: { code: "dir" | "noline" | "partial" | "missing" | "ambiguous" | "range" | "format" | "nopath"; detail: string } | null;
}

/** 按「；」拆段（「、」也拆，宽容旧写法），逐段看写法 */
export function parseCodeRef(ref: string | undefined): CodeSeg[] {
  const parts = String(ref ?? "")
    .split(/[；;、]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return [{ raw: "", path: null, a: null, b: null, problem: { code: "nopath", detail: "代码出处没写位置：写仓库内完整相对路径加行号，如 packages/cli/src/queue.ts:40-58" } }];
  return parts.map((raw) => {
    const m = SEG_RE.exec(raw);
    if (m) {
      const p = m[1]!.replace(/^\.\//, "");
      const a = +m[2]!;
      const b = m[3] ? +m[3] : a;
      if (p.endsWith("/") || !/\.[A-Za-z0-9]+$/.test(p.split("/").pop()!))
        return { raw, path: p, a, b, problem: { code: "dir", detail: `「${raw}」只到目录：写到具体文件和行号` } };
      if (b < a) return { raw, path: p, a, b, problem: { code: "format", detail: `「${raw}」行号区间倒了：写成 ${p}:${b}-${a}` } };
      return { raw, path: p, a, b, problem: null };
    }
    if (/^[:：]\s*\d/.test(raw))
      return { raw, path: null, a: null, b: null, problem: { code: "format", detail: `「${raw}」只有行号：同一文件的第二处也写全路径（path:行号），几处之间用「；」分隔` } };
    const paths = raw.match(PATHISH_RE) ?? [];
    if (!paths.length) return { raw, path: null, a: null, b: null, problem: { code: "nopath", detail: `「${raw}」不是文件位置：代码出处写仓库内完整相对路径加行号；说明文字放进陈述本身` } };
    const p = paths[0]!;
    if (p.endsWith("/") || !/\.[A-Za-z0-9]+$/.test(p.split("/").pop()!))
      return { raw, path: p, a: null, b: null, problem: { code: "dir", detail: `「${raw}」只到目录：写到具体文件和行号，如 ${p.replace(/\/?$/, "/")}index.ts:12-30` } };
    return { raw, path: p, a: null, b: null, problem: { code: "noline", detail: `「${raw}」没有行号：写成 ${p}:起-止（看主干上的实际行）` } };
  });
}

/** 写法层面能不能定位（界面同一套规则，见 10-v5.js iqLocatable） */
export const codeRefWellFormed = (ref: string | undefined): boolean => parseCodeRef(ref).every((s) => !s.problem);

/** 主干上的文件表（只读）：核对路径完整、存在、行号在文件里 */
export interface RepoView {
  ref: string;
  files: Set<string>;
  lines(path: string): Promise<number | null>;
}

export async function loadRepoView(deps: ServiceDeps, project: Pick<Project, "local_repo_path" | "default_branch">): Promise<RepoView | null> {
  const repo = project.local_repo_path;
  if (!repo) return null;
  const git = deps.ports.gitLocal;
  try {
    const branch = project.default_branch || "main";
    const commit = (await git.revParse(repo, branch)) ?? (await git.revParse(repo, "HEAD"));
    if (!commit) return null;
    const files = new Set(await git.listFiles(repo, commit));
    const cache = new Map<string, number | null>();
    return {
      ref: `${branch}（${commit.slice(0, 8)}）`,
      files,
      async lines(p) {
        if (!cache.has(p)) {
          const buf = await git.fileAt(repo, commit, p);
          if (!buf) cache.set(p, null);
          else {
            const t = new TextDecoder().decode(buf);
            cache.set(p, t.split("\n").length - (t.endsWith("\n") ? 1 : 0));
          }
        }
        return cache.get(p)!;
      },
    };
  } catch {
    return null;
  }
}

async function repoProblem(seg: CodeSeg, repo: RepoView): Promise<CodeSeg["problem"]> {
  const p = seg.path!;
  if (!repo.files.has(p)) {
    const hits = [...repo.files].filter((f) => f.endsWith(`/${p}`));
    if (hits.length === 1) return { code: "partial", detail: `「${seg.raw}」路径不完整：主干上是 ${hits[0]}，写成 ${hits[0]}${seg.a ? `:${seg.a}${seg.b !== seg.a ? `-${seg.b}` : ""}` : ":行号"}` };
    if (hits.length > 1) return { code: "ambiguous", detail: `「${seg.raw}」能对上 ${hits.length} 个文件（${hits.slice(0, 3).join("、")}${hits.length > 3 ? " 等" : ""}）：写仓库内完整相对路径` };
    return { code: "missing", detail: `「${seg.raw}」在主干 ${repo.ref}上找不到：文件可能改名或删了，核对路径；还没合入主干的新文件按推断写（source.kind = inferred）` };
  }
  if (seg.a) {
    const n = await repo.lines(p);
    if (n !== null && seg.a > n) return { code: "range", detail: `「${seg.raw}」超出文件（主干上 ${p} 只有 ${n} 行）：行号可能过时了，按主干重新对一下` };
  }
  return null;
}

/* ───────── 架构设计出处（融合 W3 G4） ───────── */

/**
 * design 出处写 `<设计>#<部分>`：约定草图写 `sketch#<模块或关系 ID>`，架构台描述写 `<项目>#<模块 ID>`。
 * 只核写法；出处指约定草图时再核这次交的草图里有没有这个 ID（按原文找，不解析 YAML）。定位不了的和代码出处一样按推断算。
 */
export function designProblem(ref: string | undefined, sketch: string | null): { code: "format" | "nosketch" | "missing"; detail: string } | null {
  const r = String(ref ?? "").trim();
  const m = /^([^\s#]+)#(\S.*)$/.exec(r);
  if (!m) return { code: "format", detail: `架构设计出处「${r || "（没写）"}」写法不对：写 <设计>#<部分>，约定草图写 sketch#<模块或关系 ID>，架构台描述写 <项目>#<模块 ID>` };
  if (m[1] !== "sketch") return null;
  if (!sketch) return { code: "nosketch", detail: `出处「${r}」指约定草图，但这版开始档案没交草图（intent.structure.sketch）：补上草图，或改写出处` };
  const id = m[2]!.trim();
  // 连线写 <从>><到> 时两端都要在草图里
  const ids = id.includes(">") ? id.split(">").map((x) => x.trim()).filter(Boolean) : [id];
  const gone = ids.filter((x) => !sketch.includes(x));
  return gone.length ? { code: "missing", detail: `出处「${r}」里的 ${gone.join("、")} 在这次交的草图里找不到：核对 ID，或先把它写进草图` } : null;
}

/* ───────── 术语 ───────── */

const OPEN = /[（(]/;
const CLOSE = /[)）]/;
const CJK = /[一-鿿]/g;

/** 某个位置所在的最内层括号里的内容；不在括号里返回 null */
function parenAround(s: string, idx: number): string | null {
  const stack: number[] = [];
  for (let k = 0; k < idx; k++) {
    if (OPEN.test(s[k]!)) stack.push(k);
    else if (CLOSE.test(s[k]!)) stack.pop();
  }
  if (!stack.length) return null;
  const from = stack[stack.length - 1]! + 1;
  let d = 0;
  for (let k = from; k < s.length; k++) {
    if (OPEN.test(s[k]!)) d++;
    else if (CLOSE.test(s[k]!)) {
      if (!d) return s.slice(from, k);
      d--;
    }
  }
  return s.slice(from);
}
/**
 * 「人话（术语）」：术语在括号里、括号里只有术语（几个术语 / 工具名用顿号隔开也行）才算前面的人话在解释它；
 * 括号里是一句旁白（「（它们会写记录，不能简单标只读）」）不算。
 */
function termOnlyParen(content: string, terms: ReadonlyArray<{ re: RegExp }>): boolean {
  let rest = content;
  for (const t of terms) {
    t.re.lastIndex = 0;
    rest = rest.replace(t.re, "");
  }
  rest = rest.replace(/[A-Za-z0-9_.\-/]+/g, "").replace(/[、，,；;\s]/g, "");
  return (rest.match(CJK) ?? []).length < 3;
}
/** 词后面紧跟括号、括号里有人话（至少 2 个汉字）：「离线队列（断线时先存在本机的调用）」 */
function followedByGloss(s: string, end: number): boolean {
  const m = /^\s*[（(]([^（）()]*)[)）]/.exec(s.slice(end));
  return !!m && (m[1]!.match(CJK) ?? []).length >= 2;
}

export interface TermHit {
  i: number;
  word: string;
  hit: string;
  use?: string;
  explained: boolean;
}

/** 陈述里命中的词表词（长词优先，同一处只算一次） */
export function termHits(statements: readonly IntentStatement[], glossary: readonly GlossaryEntry[]): TermHit[] {
  const terms = compileGlossary(glossary);
  const out: TermHit[] = [];
  statements.forEach((st, i) => {
    let s = st.text;
    for (const t of terms) {
      t.re.lastIndex = 0;
      s = s.replace(t.re, (hit, off: number) => {
        const par = parenAround(st.text, off);
        const explained = (par !== null && termOnlyParen(par, terms)) || followedByGloss(st.text, off + hit.length) || (!!t.use && st.text.includes(t.use));
        out.push({ i, word: t.word, hit, ...(t.use ? { use: t.use } : {}), explained });
        return "\u0000".repeat(hit.length);
      });
    }
  });
  return out;
}

/* ───────── 合起来 ───────── */

const at = (ss: readonly IntentStatement[], k: number) => {
  const part = ss[k]!.part;
  const n = ss.slice(0, k + 1).filter((s) => s.part === part).length;
  return `${PART_LABEL[part]} 第 ${n} 条`;
};
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * 核一份任务模型：代码出处（写法 + 有仓库时核主干）和术语（项目词表）。
 * 同一个词在整份任务模型里有一处解释过就算解释过；没解释的只在第一次出现处报一次。
 */
export async function lintIntent(i: Intent, o: { glossary: readonly GlossaryEntry[]; repo?: RepoView | null }): Promise<IntentLint> {
  const ss = i.statements;
  const problems: IntentProblem[] = [];
  for (let k = 0; k < ss.length; k++) {
    const s = ss[k]!;
    if (s.source.kind === "design") {
      const p = designProblem(s.source.ref, i.structure?.sketch ?? null);
      if (p) problems.push({ i: k, at: at(ss, k), kind: "source", ref: s.source.ref ?? "", code: p.code, detail: p.detail });
      continue;
    }
    if (s.source.kind !== "code") continue;
    for (const seg of parseCodeRef(s.source.ref)) {
      let p = seg.problem ?? (o.repo && seg.path ? await repoProblem(seg, o.repo) : null);
      // 没行号的缩写路径：有仓库时顺带给出主干上的完整路径
      if (p?.code === "noline" && o.repo && seg.path && !o.repo.files.has(seg.path)) {
        const hits = [...o.repo.files].filter((f) => f.endsWith(`/${seg.path}`));
        if (hits.length === 1) p = { ...p, detail: `「${seg.raw}」没有行号、路径也不完整：写成 ${hits[0]}:起-止（看主干上的实际行）` };
      }
      if (p) problems.push({ i: k, at: at(ss, k), kind: "source", ref: seg.raw, code: p.code, detail: p.detail });
    }
  }
  const hits = termHits(ss, o.glossary);
  const explained = new Set(hits.filter((h) => h.explained).map((h) => h.word));
  const told = new Set<string>();
  for (const h of hits) {
    if (h.explained || explained.has(h.word) || told.has(h.word)) continue;
    told.add(h.word);
    problems.push({
      i: h.i,
      at: at(ss, h.i),
      kind: "term",
      word: h.hit,
      detail: `「${h.hit}」是术语，没有人话解释：先用人话说，术语放括号里，如「${h.use ? cut(h.use, 24) : "……"}（${h.hit}）」`,
    });
  }
  problems.sort((a, b) => a.i - b.i);
  return { ok: !problems.length, problems, repo_checked: !!o.repo };
}

/** 定位不了的代码出处所在的陈述（下标）：按推断算 */
export const unlocatedIdx = (lint: Pick<IntentLint, "problems"> | null | undefined): Set<number> =>
  new Set((lint?.problems ?? []).filter((p) => p.kind === "source").map((p) => p.i));

/** 提示文字：一句总述 + 逐条（风格同 explain_lint / 范围题核对：说哪条、缺什么、怎么补） */
export function lintText(l: IntentLint): string | null {
  if (l.ok) return null;
  const src = l.problems.filter((p) => p.kind === "source");
  const term = l.problems.filter((p) => p.kind === "term");
  const head = [src.length ? `${src.length} 处代码出处定位不了（界面标「待补到行」，按推断算）` : "", term.length ? `${term.length} 个术语没有人话解释` : ""].filter(Boolean).join("，");
  return `任务模型核对：${head}${!l.repo_checked && src.length ? "（项目没登记本机仓库，只核了写法）" : ""}。${l.problems.map((p) => `${p.at}：${p.detail}`).join("；")}`;
}

/**
 * 提交入口共用（intake_draft、plan_submit phase=start；在写事务外调，读本机仓库不占锁）：
 * 旧写法归一 → agent 缺理由硬拒 → 按项目词表 + 主干核对，返回归一后的任务模型和核对结果。
 */
export async function checkIntent(deps: ServiceDeps, projectId: string, intent: Intent): Promise<{ intent: Intent; lint: IntentLint }> {
  const n = normalizeIntent(intent);
  assertIntent(n);
  const p = await projectById(deps.db, projectId);
  const { entries } = await glossaryOf(deps.db, projectId);
  const lint = await lintIntent(n, { glossary: entries, repo: await loadRepoView(deps, p) });
  return { intent: n, lint };
}
