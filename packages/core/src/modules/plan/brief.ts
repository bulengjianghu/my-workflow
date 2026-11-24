import { z } from "zod";

/**
 * 放行门给人看的三样结构化内容（迁移 1011；决策 RG-D*）：
 * - outcome：结果一句话——合入后人能感受到的变化。不写做法、代码标识、审核过程（审核轮数、修过什么由 GIX 从审核记录算，进可信度条）。
 * - deviations：智能体说明的偏离，四要素「约定 / 实际 / 为什么 / 影响」+ 图解锚点 anchor（图解元素上的 data-anchor）。
 * - areas：动了哪里，一区域一句人话 + 路径 glob；GIX 按合入请求实际改动归文件、算规模、判是否在约定范围 / 是否难撤回。
 * 核对只给提示（brief_lint），不拒收、不挡门，口径同 explain_lint。
 * gix#10019：缺什么只告诉智能体（这里和判门的 deviation_brief 提醒），放行门页面上不再摆「这一版方案没按新格式写」。
 */

/**
 * 锚点写法（融合契约 X1，裁决 P1）：旧写法（字母数字 _ -，64 字以内）的超集，另收 `.` `:` `>` `~`、长度到 200，
 * 让有架构描述的项目能写 `m:<模块 ID>`（模块）、`r:<关系 ID>`（关系）、`d:<从>-><到>`（依赖）。lintAnchors 照旧按字符串核图解里有没有。
 */
export const ANCHOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.:>~-]{0,199}$/;
/** covers 写法；`sketch:<键>` 是架构台草图核对的稳定键（契约 X4 §4.3，如 sketch:missing-relation:rel.gate.ui） */
export const COVER_RE = /^(intent(:(now|goal|out|done|how))?|check:C\d+|scope|file:.+|sketch:.+)$/;

/** 字段上限只作存储保护（第 17 版 X4：不限字数），不是写作要求 */
const TXT = z.string().min(1).max(4000);

/** 核实：验的是改后哪一句、哪一版、证据在哪（第 17 版 R2 / R4）。GIX 只按引用里的检查项核对这一版有没有通过记录，智能体说的版本只作参考 */
export const DeviationVerify = z.object({
  claim: TXT.describe("验的是改后的哪一句（照抄「实际」里那句话或它的要点）"),
  commit: z.string().max(64).optional().describe("智能体说验的是哪一版（提交号）；只作参考，GIX 按引用的检查项在当前头提交上的结果判"),
  refs: z
    .array(z.string().min(1).max(1000))
    .max(20)
    .optional()
    .describe("证据引用：check:C3（本任务检查项，GIX 据此核对这一版）/ 证据号 / 冒烟报告号 / 流水线作业号"),
});
export type DeviationVerify = z.infer<typeof DeviationVerify>;

export const DeviationDecl = z.object({
  what: z.string().min(1).max(400).describe("一句话标题，如「立项卡指向已有任务时也会并入」"),
  agreed: TXT.describe("开工时约定的（人话）"),
  actual: TXT.describe("实际做成的（人话）"),
  why: TXT.describe("为什么变"),
  impact: z.string().max(4000).optional().describe("（旧写法）影响总述；新写法拆成 reach / worst / fallback"),
  reach: TXT.optional().describe("会波及谁：哪些人 / 任务 / 数据会受影响，他们什么时候知道"),
  worst: TXT.optional().describe("最坏会怎样"),
  fallback: TXT.optional().describe("有没有兜底：出了事怎么发现、怎么撤；没有就直说没有"),
  back_cost: TXT.optional().describe("打回代价：打回这处要撤出什么、大概多久、其余改动受不受影响；不打回会怎样"),
  verify: DeviationVerify.optional().describe("核实：验的是改后哪一句、哪一版、证据引用"),
  asked: z
    .string()
    .max(64)
    .optional()
    .describe("回开始门问过人、人已授权的：填人答过的那张卡号（K-n）。没回来问就改的不填，放行门会标「没回开始门问你」"),
  anchor: z.string().regex(ANCHOR_RE).optional().describe("图解里对应元素的 data-anchor（字母数字开头，可含 _ - . : > ~，200 字以内；有架构描述的项目指向模块写 m:<模块 ID>）：偏离要标在方案图解上"),
  covers: z
    .array(z.string().regex(COVER_RE))
    .max(20)
    .optional()
    .describe("这条说明覆盖 GIX 算出的哪些差异：intent / intent:goal|out|done|now|how / check:C3 / scope / file:<路径> / sketch:<草图核对的键>（结构和约定对不上，键取架构检查证据里的 deviations[].key）"),
  class: z
    .enum(["substantive", "wording", "decided"])
    .default("substantive")
    .describe("substantive 和约定不一样（默认）；decided 约定没说、智能体自己定的（知会，人可推翻）；wording 只是换说法 / 补出处——只能把 GIX 判不了的差异归成措辞"),
});
export type DeviationDecl = z.infer<typeof DeviationDecl>;

export const AreaDecl = z.object({
  name: z.string().min(1).max(400).describe("这一块一句人话，如「记线索时先查重」"),
  paths: z.array(z.string().min(1)).min(1).max(30).describe("这一块的路径 glob"),
  anchor: z.string().regex(ANCHOR_RE).optional().describe("图解里对应元素的 data-anchor（写法同偏离的 anchor，可写 m:<模块 ID>）"),
  hard: z.string().max(1000).optional().describe("难撤回的说明（GIX 也按路径判：迁移、对外接口、技能）"),
});
export type AreaDecl = z.infer<typeof AreaDecl>;

export interface BriefProblem {
  kind: "outcome" | "anchor" | "area" | "deviation";
  text: string;
}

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

/** 结果句核对：有没有、有没有代码标识 / 过程信息、一句塞了几件事（第 17 版不限字数：不再按长度提示） */
export function lintOutcome(outcome: string | null | undefined): BriefProblem[] {
  const s = (outcome ?? "").trim();
  if (!s) return [{ kind: "outcome", text: "没给 outcome（结果一句话）：审阅页会退回用 summary，可能混着做法和审核过程" }];
  const out: BriefProblem[] = [];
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

/** 偏离写到能决定（第 17 版 R2）：缺哪项只提示，不拒收、不挡门 */
export function lintDeviations(ds: DeviationDecl[]): BriefProblem[] {
  const out: BriefProblem[] = [];
  for (const d of ds) {
    if (d.class === "wording") continue;
    const miss: string[] = [];
    if (!d.reach && !d.impact) miss.push("会波及谁（reach）");
    if (!d.worst) miss.push(d.impact ? "最坏怎样（worst；只写影响 impact 不算，放行门的建议按最坏给）" : "最坏怎样（worst）");
    if (!d.fallback && !d.impact) miss.push("有没有兜底（fallback）");
    if (d.class !== "decided" && !d.back_cost) miss.push("打回代价（back_cost）");
    if (!d.verify) miss.push("核实（verify：验的是改后哪一句、哪一版、证据引用）");
    else if (!(d.verify.refs ?? []).some((r) => /^check:C\d+$/i.test(r))) miss.push("核实没引用检查项（verify.refs 里写 check:Cn，GIX 才能核对这一版有没有验过）");
    if (miss.length) out.push({ kind: "deviation", text: `偏离「${d.what}」缺：${miss.join("、")}（只提示；放行门上人看到的是「改成 → 为什么 → 最坏 → 建议」，GIX 按核实给建议，缺最坏或核实时建议会是「追问」）` });
  }
  return out;
}

export function lintBrief(o: { outcome?: string | null; deviations?: DeviationDecl[]; areas?: AreaDecl[]; explainHtml?: string | null }): { ok: boolean; problems: BriefProblem[] } {
  const problems = [
    ...lintOutcome(o.outcome),
    ...lintAnchors({ deviations: o.deviations ?? [], areas: o.areas ?? [], explainHtml: o.explainHtml }),
    ...lintDeviations(o.deviations ?? []),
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
