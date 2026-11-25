import type { CardQuestion } from "../../domain/entities.ts";
import { GixError } from "../../tools/result.ts";

/**
 * 立项卡 v3 范围题核对（IC-D8）：每道范围题要让人一次读懂、当场决定。
 * 只核新提交的立项草稿（intake_draft 收到 questions 时）；存量卡不重核，界面照旧显示。
 * 缺什么都收齐了一次报（风格同 explain_lint：说缺什么、怎么补），由调用方抛 bad_input。
 */

export interface QuestionProblem {
  /** 题号 */
  q: string;
  /** 哪个字段：situation / text / options[<id>].effect|pros|cons / wrong_cost */
  field: string;
  detail: string;
}

/** 工具名 / 标识符：带下划线的小写英文词（gate_check、evidence_fetch） */
const TOOL_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
/** 中文字符（判断「有没有人话」） */
const CJK_RE = /[一-鿿]/g;
/** 情境至少要有这么多个汉字（去掉括号里的内容后），否则当成「只有工具名、没有人话」 */
export const SITUATION_MIN_CJK = 12;

/** 去掉全角 / 半角括号里的内容（括号里放工具名是允许的） */
export const stripParens = (s: string): string => {
  let out = s;
  for (let i = 0; i < 4; i++) out = out.replace(/（[^（）]*）|\([^()]*\)/g, "");
  return out;
};
const cjk = (s: string): number => (s.match(CJK_RE) ?? []).length;
const blank = (s: string | undefined): boolean => !s || !s.trim();

/** 括号外出现的工具名 */
export function bareTools(s: string): string[] {
  return [...new Set(stripParens(s).match(TOOL_RE) ?? [])];
}

export function lintQuestions(qs: readonly CardQuestion[]): QuestionProblem[] {
  const out: QuestionProblem[] = [];
  for (const q of qs) {
    const add = (field: string, detail: string) => out.push({ q: q.id, field, detail });
    // 情境
    if (blank(q.situation)) add("situation", "缺情境：一句人话说清现在发生什么、为什么要你选；题目依赖的前提写在这里，不要让人回左栏任务模型找");
    else if (cjk(stripParens(q.situation!)) < SITUATION_MIN_CJK) add("situation", "情境只有工具名 / 代码词，没有人话：先说发生了什么、谁会受影响，工具名放括号里，如「断线时判门（gate_check）……」");
    // 工具名只能在括号里（题干、情境、选项做法）
    for (const [field, s] of [["text", q.text], ["situation", q.situation ?? ""], ...q.options.map((o) => [`options[${o.id}].label`, o.label] as const)] as const) {
      const t = bareTools(s);
      if (t.length) add(field, `${t.join("、")} 是工具名，要放在括号里、前面先用人话说它做什么，如「判门（${t[0]}）」`);
    }
    if (cjk(stripParens(q.text)) < 4) add("text", "题干没有人话：用一句中文问要定什么");
    // 每个选项：会怎样 / 好处 / 代价 / 怎么验（第 17 版 S4）
    for (const o of q.options) {
      const miss = (["effect", "pros", "cons", "verify"] as const).filter((k) => blank(o[k]));
      if (miss.length)
        add(
          `options[${o.id}]`,
          `选项「${o.label}」缺 ${miss.map((k) => ({ effect: "effect（会怎样：选了以后谁会看到什么，带一个例子或时间线）", pros: "pros（好处）", cons: "cons（代价）", verify: "verify（怎么验：选了这个方向用哪条验收证明做到了，选定后进开工约定）" })[k]).join("、")}；每个选项都要写，不只建议项`,
        );
    }
    if (blank(q.wrong_cost)) add("wrong_cost", "缺选错的代价：选错有多严重、以后能不能改（如「不严重，随时能改设置」/「合入后才发现，要回退数据」）");
  }
  return out;
}

/** 有问题就抛 bad_input；hint 列出每题缺什么、怎么补 */
export function assertQuestions(qs: readonly CardQuestion[] | undefined): void {
  if (!qs?.length) return;
  const ps = lintQuestions(qs);
  if (!ps.length) return;
  throw new GixError(
    "bad_input",
    `范围题结构不全（${ps.length} 处）：人要一次读懂、当场决定`,
    `${ps.map((p) => `${p.q}.${p.field}：${p.detail}`).join("；")}。` +
      "先想清楚这道题该不该问人：有明显答案、可撤回的技术取舍由你定，写成任务模型里「智能体定的」陈述（source.kind = agent、source.why 写理由，text 写定了什么），不出范围题（见 gix-intake 2.3.1）",
  );
}

/**
 * 第三轮 S1-a：拍板题的长度上限（只提醒，不拒收）。人在卡上先看到的是：题干一句、每个选项「做法 —— 一行」、建议一行；
 * 情境、会怎样 / 好处 / 代价 / 怎么验、选错的代价都收进「为什么问」。超长或缺 short 时提醒智能体缩短，卡照出。
 */
export const QUESTION_TEXT_MAX = 40;
export const OPTION_LABEL_MAX = 24;
export const OPTION_SHORT_MAX = 40;
export const SUGGEST_REASON_MAX = 60;
/** 按字符数算（中文一个字算一个） */
const len = (s: string | undefined) => [...String(s ?? "").trim()].length;

export function questionLengthLint(qs: readonly CardQuestion[] | undefined): string[] {
  const out: string[] = [];
  for (const q of qs ?? []) {
    if (len(q.text) > QUESTION_TEXT_MAX) out.push(`${q.id} 题干 ${len(q.text)} 字（上限 ${QUESTION_TEXT_MAX}）：只问要定什么，前提挪进 situation`);
    for (const o of q.options) {
      if (len(o.label) > OPTION_LABEL_MAX) out.push(`${q.id}.${o.id} 做法 ${len(o.label)} 字（上限 ${OPTION_LABEL_MAX}）`);
      if (!o.short?.trim()) out.push(`${q.id}.${o.id} 缺 short（一行写选它会怎样，≤ ${OPTION_SHORT_MAX} 字；卡上只显示这一行）`);
      else if (len(o.short) > OPTION_SHORT_MAX) out.push(`${q.id}.${o.id} short ${len(o.short)} 字（上限 ${OPTION_SHORT_MAX}）`);
    }
    if (q.suggestion && len(q.suggestion.reason) > SUGGEST_REASON_MAX) out.push(`${q.id} 建议理由 ${len(q.suggestion.reason)} 字（上限 ${SUGGEST_REASON_MAX}）：一句话，细节放 situation`);
  }
  return out;
}
/** 给返回的提示一句话（没有问题为 null） */
export function questionLengthText(ws: string[]): string | null {
  return ws.length ? `拍板题超长 ${ws.length} 处（卡照出，人看着累）：${ws.join("；")}` : null;
}
