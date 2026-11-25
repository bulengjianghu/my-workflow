import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 第三轮 S1（89 号原型 ① 立项卡、② 重写卡）：
 * - S1-a 拍板题：题干一句、每个选项一行（做法 —— short）、建议一行；情境 / 对照表 / 选错的代价收进「为什么问」；
 * - S1-b 拍板区三组：要你定的 / 怎么验收（整组认可）/ 智能体替你定了 N 件（收成一行）；
 * - S1-c 标题下一行：卡号 · 要你定 N 件 · 代价；右栏不重复难撤回清单（收进「代价与依据」）；
 * - S1-d 重写：旧卡没看过不露差异（标题下一句「取代 K-n（你没打开过，已作废）」）；看过的在拍板区之后一行，点开按条文配对。
 */
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const sgStub = (extra: Record<string, unknown> = {}) => ({
  document: { head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, querySelector: () => null },
  esc,
  waitTxt: (m: number) => `${m} 分钟`,
  lvMd: (x: string) => String(x).slice(5, 16).replace("T", " "),
  lvExplainPath: (u: string | null) => (u ? (/\/explain\/(.+?)(?:[?#].*)?$/.exec(u) || [])[1] ?? null : null),
  xslot: (file: string, view: string) => `<div class="xslot" data-src="/explain/${file}?view=${view}"></div>`,
  qBtn: () => "",
  qThread: () => "",
  isMobile: () => false,
  ICON: { back: "←" },
  tyTag: () => "",
  S: { offline: false, polDone: {}, startCards: [], pol: {} },
  CUR: { page: "waiting", parts: ["waiting"] },
  T: () => null,
  renderWaiting: () => "",
  intakeCard: () => "",
  pageHTML: () => "",
  crumbHTML: () => "",
  CSS: { escape: (s: string) => s },
  setTimeout,
  ...extra,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function loadSG(extra: Record<string, unknown> = {}): any {
  const ctx = vm.createContext(sgStub(extra));
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgCardHTML,sgSt,SG,sgGroups};`, ctx);
  return (ctx as { __G: unknown }).__G;
}
const G = loadSG();

const Q = {
  id: "q1",
  text: "一条检查的「输入」包含哪些文件？",
  situation: "复用的前提是这条检查相关的文件没变",
  options: [
    { id: "A", label: "建检查项时写明范围", short: "能省下大部分重跑；范围写窄了可能误开绿灯", effect: "审核后只改一处不再重跑", pros: "省", cons: "可能漏", verify: "单测：改范围外文件 → 复用" },
    { id: "B", label: "整个仓库除文档", effect: "只有纯文档提交能复用", pros: "稳", cons: "省不下", verify: "单测：只改文档 → 复用" },
  ],
  suggestion: { option: "A", reason: "重跑主要发生在审核后修一处代码，B 省不下来" },
  wrong_cost: "都能改回",
};
export const card48 = (o: Record<string, unknown> = {}, start: Record<string, unknown> = {}) => ({
  code: "K-48",
  status: "pending",
  title: "立项 · 检查证据按输入指纹跨提交复用",
  questions: [Q],
  start: {
    line: "检查证据按输入指纹跨提交复用",
    plain: { problem: "每推一个新提交，本机检查全部作废", impact: "一个任务要跑 30~51 次", change: "每条检查先比相关文件", refs: { problem: ["s1"] } },
    cost: { size: "约 2~3 天", hard: ["数据库表", "技能"], hard_auto: [], hard_arch: [] },
    items: [
      { id: "s1", part: "now", text: "推新提交就全部作废", source: { kind: "lead", ref: "L-73" } },
      { id: "s2", part: "done", text: "只改范围外文件再推新提交：判通过、标复用", source: { kind: "inferred" } },
      { id: "s3", part: "done", text: "改了范围内任一文件要重跑", source: { kind: "inferred" } },
      { id: "s4", part: "goal", text: "只沿用通过的结果", source: { kind: "agent", why: "失败的本来就要重跑" } },
      { id: "s5", part: "out", text: "只管本机执行的检查", source: { kind: "agent", why: "远端的另算" } },
    ],
    accept: { checks: [{ code: "C1", name: "全量类型检查和测试", category: "unit", category_label: "单测", when: "pre_merge", criteria: null, run: ["pnpm typecheck && pnpm test"] }], note: "开工后还能改" },
    ...start,
  },
  ...o,
});
const html = (c: unknown) => G.sgCardHTML({ t: null }, c, "start");

describe("S1-a 拍板题变短", () => {
  it("首屏：题干一句、选项各一行（做法 —— short，没写 short 用会怎样）、建议一行；情境 / 对照表 / 选错的代价在「为什么问」里", () => {
    const h = html(card48());
    expect(h).toContain('<p class="sg-qt1">一条检查的「输入」包含哪些文件？</p>');
    expect(h).toContain("<b>A 建检查项时写明范围</b> <span class=\"sg-qs\">—— 能省下大部分重跑；范围写窄了可能误开绿灯</span>");
    expect(h).toContain("<b>B 整个仓库除文档</b> <span class=\"sg-qs\">—— 只有纯文档提交能复用</span>");
    expect(h).toContain("<b>建议 A</b>：重跑主要发生在审核后修一处代码，B 省不下来");
    const why = h.slice(h.indexOf('<details class="sg-why"'), h.indexOf("</details>", h.indexOf('<details class="sg-why"')));
    for (const x of ["为什么问", "<b>情境：</b>复用的前提", "会怎样", "好处", "代价", "选 A 时验：单测：改范围外文件 → 复用", "<b>选错的代价和能否撤回：</b>都能改回"]) expect(why).toContain(x);
    expect(h).not.toContain("方向取舍 · 请你拍板");
  });
});

describe("S1-b 拍板区三组", () => {
  it("要你定的（方向题）/ 怎么验收（检查项草案 + 推断的验收，整组认可）/ 智能体替你定了 2 件（收成一行）", () => {
    const h = html(card48());
    const dec = h.slice(h.indexOf('<section class="card sg-blk sg-dec"'), h.indexOf("</section>", h.indexOf('<section class="card sg-blk sg-dec"')));
    expect(dec).toContain("要你定的 · 1 件");
    expect(dec).toContain("怎么验收 · 3 项");
    expect(dec).toContain('data-sg="acc-all"');
    expect(dec).toMatch(/C1<\/span><div class="grow">全量类型检查和测试/);
    expect(dec).toContain("智能体替你定了 2 件</span> <span class=\"sm faint\">（只沿用通过的结果、只管本机执行的检查）· 看理由 ›");
    expect(dec).toMatch(/<details class="sg-grp sg-agent"\s+data-sg-ag="K-48">/); // 默认收起
    expect(h).not.toContain("sg-accept"); // 「怎么验收」不再单独成块
  });
});

describe("S1-c 重复的只出现一次", () => {
  it("标题下一行写卡号、要你定几件、代价和难撤回；右栏只留要不要做 / 怎么审 / 代价与依据（收起）/ 决定", () => {
    const h = html(card48());
    expect(h).toContain("K-48 · 要你定 1 件 · 约 2~3 天 · 会动难撤回的：数据库表、技能 · 已等 0 分钟");
    const rail = h.slice(h.indexOf('<div class="sg-rail"'), h.indexOf("</aside>"));
    expect(rail).toContain("<summary>代价与依据 ›</summary>");
    expect(rail).not.toContain("条文 5 条");
    expect(rail).not.toContain("方向题");
    expect(h).toContain('<sup class="sg-refs"><button class="sg-ref" data-sg="ref" data-t="sg-K-48-s1" title="跳到 条文 1">1</button></sup>');
  });
});

describe("S1-d 重写卡的差异", () => {
  const rw = (o: Record<string, unknown>) => ({ of: "K-56", of_status: "revise", reason: "验收写清楚", same: 3, removed: [], added: [{ id: "a2", part: "how", text: "新增一条" }], changed: [{ id: "s4", was_id: "s4", part: "done", from: "tsc 全量通过", to: "不新增类型错误" }], seen: true, ...o });
  it("旧卡你没打开过：不显示差异，标题下一句「取代 K-n（你没打开过，已作废）」", () => {
    const h = html(card48({}, { rewrite: rw({ of: "K-54", of_status: "pending", seen: false }) }));
    expect(h).toContain("取代 K-54（你没打开过，已作废）");
    expect(h).not.toContain("sg-rw");
    expect(h).not.toContain("tsc 全量通过");
  });
  it("看过 / 退回过：拍板区之后一行「相对你退回的 K-n 改了 2 条：s4、新增 a2 · 看对照 ›」，点开按条文配对", () => {
    const h = html(card48({}, { rewrite: rw({}) }));
    expect(h).toContain("<summary><b>相对你退回的 K-56 改了 2 条</b>：s4、新增 a2 <span class=\"faint sm\">· 看对照 ›</span></summary>");
    expect(h).toContain('<span class="sg-part">s4</span><div class="grow"><s class="muted">tsc 全量通过</s> → <b>不新增类型错误</b>');
    expect(h.indexOf("sg-dec")).toBeLessThan(h.indexOf("sg-rw"));
    expect(h).not.toContain("你没打开过");
  });
  it("旧数据（没有 seen 字段）照旧显示差异", () => {
    const h = html(card48({}, { rewrite: { of: "K-32", of_status: "revise", same: 1, removed: [{ id: "s2", part: "out", text: "旧的" }], added: [] } }));
    expect(h).toContain("相对你退回的 K-32 改了 1 条");
  });
});
