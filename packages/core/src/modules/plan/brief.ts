import { z } from "zod";

/**
 * 放行门给人看的三样结构化内容（迁移 1011；决策 RG-D*）：
 * - outcome：结果一句话——合入后人能感受到的变化。不写做法、代码标识、审核过程（审核轮数、修过什么由 GIX 从审核记录算，进可信度条）。
 * - deviations：智能体说明的偏离，四要素「约定 / 实际 / 为什么 / 影响」+ 图解锚点 anchor（图解元素上的 data-anchor）。
 * - areas：动了哪里，一区域一句人话 + 路径 glob；GIX 按合入请求实际改动归文件、算规模、判是否在约定范围 / 是否难撤回。
 * 核对只给提示（brief_lint），不拒收、不挡门，口径同 explain_lint。
 */

export const ANCHOR_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const COVER_RE = /^(intent(:(now|goal|out|done|how))?|check:C\d+|scope|file:.+)$/;

export const DeviationDecl = z.object({
  what: z.string().min(1).max(80).describe("一句话标题，如「不硬拦自建任务，改成标出来」"),
  agreed: z.string().min(1).max(400).describe("开工时约定的（人话）"),
  actual: z.string().min(1).max(400).describe("实际做成的（人话）"),
  why: z.string().min(1).max(400).describe("为什么变"),
  impact: z.string().min(1).max(400).describe("对人 / 用户有什么影响，能不能撤回"),
  anchor: z.string().regex(ANCHOR_RE).optional().describe("图解里对应元素的 data-anchor（字母数字 _ -）"),
  covers: z
    .array(z.string().regex(COVER_RE))
    .max(20)
    .optional()
    .describe("这条说明覆盖 GIX 算出的哪些差异：intent / intent:goal|out|done|now|how / check:C3 / scope / file:<路径>"),
  class: z.enum(["substantive", "wording"]).default("substantive").describe("substantive 实质（默认）；wording 只是换说法 / 补出处——只能把 GIX 判不了的差异归成措辞"),
});
export type DeviationDecl = z.infer<typeof DeviationDecl>;

export const AreaDecl = z.object({
  name: z.string().min(1).max(60).describe("这一块一句人话，如「记线索时先查重」"),
  paths: z.array(z.string().min(1)).min(1).max(30).describe("这一块的路径 glob"),
  anchor: z.string().regex(ANCHOR_RE).optional().describe("图解里对应元素的 data-anchor"),
  hard: z.string().max(60).optional().describe("难撤回的说明（GIX 也按路径判：迁移、对外接口、技能）"),
});
export type AreaDecl = z.infer<typeof AreaDecl>;

export interface BriefProblem {
  kind: "outcome" | "anchor" | "area";
  text: string;
}

const OUTCOME_MAX = 80;
/** 代码标识：反引号、snake_case、camelCase、路径、带后缀的文件名、调用 */
const CODE_RES: Array<[RegExp, string]> = [
  [/`[^`]+`/, "反引号代码"],
  [/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/, "下划线标识"],
  [/\b[a-z]+[A-Z][A-Za-z0-9]*\b/, "驼峰标识"],
  [/[\w.-]+\/[\w./-]+/, "路径"],
  [/\b[\w-]+\.(ts|tsx|js|mjs|sql|md|json|ya?ml|py|go|java|kt|swift|html|css)\b/, "文件名"],
  [/\b\w+\(\)/, "函数调用"],
];
/** 内部编号：线索 / 卡 / 追问 / 检查项编号、合入请求号 */
const CODE_NO = /(^|[^\w])(L-\d+|K-\d+|Q-\d+|C\d+|![0-9]+|RV-[0-9a-f]+)(?![\w])/;
/** 过程信息：审核轮数、修了几条、方案版本、提交号、门 */
const PROCESS_RE = /交叉审核|审核\s*\d+\s*轮|\d+\s*轮|修了\s*\d+\s*条|方案\s*v\d|\bv\d+\b|提交\s*[0-9a-f]{6,}|门(变)?绿|合入门/;

export function codeHits(s: string): string[] {
  const out = CODE_RES.filter(([re]) => re.test(s)).map(([, k]) => k);
  if (CODE_NO.test(s)) out.push("内部编号");
  return out;
}
export const isProcessText = (s: string) => PROCESS_RE.test(s);
const visibleLen = (s: string) => [...s.replace(/\s+/g, "")].length;

/** 结果句核对：有没有、多长、有没有代码标识 / 过程信息、一句塞了几件事 */
export function lintOutcome(outcome: string | null | undefined): BriefProblem[] {
  const s = (outcome ?? "").trim();
  if (!s) return [{ kind: "outcome", text: "没给 outcome（结果一句话）：审阅页会退回用 summary，可能混着做法和审核过程" }];
  const out: BriefProblem[] = [];
  const n = visibleLen(s);
  if (n > OUTCOME_MAX) out.push({ kind: "outcome", text: `结果句 ${n} 字，超过 ${OUTCOME_MAX}：只写合入后人能感受到的一两件事` });
  const code = codeHits(s);
  if (code.length) out.push({ kind: "outcome", text: `结果句里有代码标识（${code.join("、")}）：换成人话，代码位置放进图解的可点引用` });
  if (isProcessText(s)) out.push({ kind: "outcome", text: "结果句里写了过程（审核轮数 / 方案版本 / 提交）：这些审阅页从审核记录算，进可信度条；审核修过的有分量的问题在 round_report 的 review_risk 写一句" });
  const things = s.split(/[；;、，,]/).filter((x) => x.trim()).length;
  if (things >= 5 || (s.match(/[；;]/g) ?? []).length >= 2) out.push({ kind: "outcome", text: `一句里塞了 ${things} 件事：挑人最能感受到的一两件，其余放图解` });
  return out;
}

/** 图解里的 data-anchor 值 */
export function explainAnchors(html: string | null | undefined): Set<string> {
  const s = new Set<string>();
  for (const m of (html ?? "").matchAll(/data-anchor\s*=\s*["']([^"']+)["']/g)) s.add(m[1]!);
  return s;
}

/** 偏离 / 区域的锚点要在同一版图解里找得到 */
export function lintAnchors(o: { deviations: DeviationDecl[]; areas: AreaDecl[]; explainHtml: string | null | undefined }): BriefProblem[] {
  const want = [...o.deviations.map((d) => ({ a: d.anchor, w: `偏离「${d.what}」` })), ...o.areas.map((a) => ({ a: a.anchor, w: `区域「${a.name}」` }))].filter((x) => x.a);
  if (!want.length) return [];
  if (!o.explainHtml) return [{ kind: "anchor", text: "给了锚点但这一版没交图解：锚点要指向同一版图解里的 data-anchor" }];
  const have = explainAnchors(o.explainHtml);
  return want.filter((x) => !have.has(x.a!)).map((x) => ({ kind: "anchor" as const, text: `${x.w} 的锚点 ${x.a} 在图解里找不到（给对应元素加 data-anchor="${x.a}"）` }));
}

export function lintBrief(o: { outcome?: string | null; deviations?: DeviationDecl[]; areas?: AreaDecl[]; explainHtml?: string | null }): { ok: boolean; problems: BriefProblem[] } {
  const problems = [
    ...lintOutcome(o.outcome),
    ...lintAnchors({ deviations: o.deviations ?? [], areas: o.areas ?? [], explainHtml: o.explainHtml }),
    ...(o.areas ?? []).filter((a) => codeHits(a.name).length).map((a) => ({ kind: "area" as const, text: `区域名「${a.name}」里有代码标识：写成人话（路径放 paths）` })),
  ];
  return { ok: problems.length === 0, problems };
}

/**
 * 旧方案档案没有 outcome：从 summary 退化——按句号 / 分号切开，去掉写过程的分句（审核轮数、版本），最多留两段。
 * 去不掉代码标识（拆了可能读不通），原样留着；source = "summary" 让界面标一句「取自旧一句话」。
 */
export function fallbackOutcome(summary: string | null | undefined): { text: string; source: "summary"; trimmed: boolean } | null {
  const s = (summary ?? "").trim();
  if (!s) return null;
  const parts = s.split(/(?<=[。；;])/).map((x) => x.trim()).filter(Boolean);
  const keep = parts.filter((x) => !isProcessText(x));
  const pick = (keep.length ? keep : parts).slice(0, 2).join("").replace(/[；;，,]$/, "");
  return { text: pick, source: "summary", trimmed: pick.length < s.length };
}
