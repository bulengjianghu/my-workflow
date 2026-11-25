import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { SRC_DIR } from "../src/build.ts";

/** 第三轮 UI 测试共用：在 vm 里载入 12-start-gate.js，和一张按 K-48 画的开始门卡 */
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
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgCardHTML,sgSt,SG,sgGroups,sgSubmit,sgBtn};`, ctx);
  return (ctx as { __G: unknown }).__G;
}

export const Q = {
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
