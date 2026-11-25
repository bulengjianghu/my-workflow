import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * （第二轮 R1 复用这份桩）融合 W3 T3.1（G1 / G2）开始门的架构落点：
 * - 改结构的任务：「这件事」下面多一块「架构落点」——落点模块、结构条文（a1..，逐条 ✓ ✕ 就地改写）、草图在不在；
 *   结构条文不再出现在「有出处的」折叠里；结构上难撤回的标「架构台判」；
 * - 不改结构的任务：没有这一块，其余一字不差；
 * - 开工约定页同样有只读的「架构落点」，人改写过、草图没跟上时说清楚。
 */

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const stub = () => ({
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
  CUR: { page: "waiting", parts: ["waiting", "st-K-9"] },
  T: () => null,
  renderWaiting: () => "",
  intakeCard: () => "",
  pageHTML: () => "",
  crumbHTML: () => "",
  CSS: { escape: (s: string) => s },
  setTimeout,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = (() => {
  const ctx = vm.createContext(stub());
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgSideHTML,sgMainHTML,sgSt,sgContractHTML,SG};`, ctx);
  return (ctx as { __G: unknown }).__G;
})();

const base = [
  { id: "s1", part: "now", text: "门每次都现查证据", source: { kind: "issue", ref: "#61" } },
  { id: "s2", part: "goal", text: "门先查缓存", source: { kind: "inferred" } },
];
const arch = [
  { id: "a1", part: "how", text: "新增模块「证据缓存」", source: { kind: "design", ref: "sketch#core.cache" } },
  { id: "a2", part: "how", text: "「门的判定」要连到「证据缓存」（queries）", source: { kind: "design", ref: "sketch#rel.gate.cache" } },
];
const landing = { modules: [{ id: "core.gate", name: "门的判定", change: "touch" }, { id: "core.cache", name: "证据缓存", change: "add" }], links: [{ from: "门的判定", to: "证据缓存", change: "add" }], sketch: true, sketch_stale: false, revisions: [] };
const card = (code: string, k: Record<string, unknown> = {}) => ({
  code, title: "卡标题", project: "gix3", waited_minutes: 1, questions: [],
  start: { line: "一句话", items: base, cost: { size: "约 1 天", hard: [], hard_auto: [] }, worth: "高", review: null, landing: null, ...k },
});

describe("第二轮 R1：立项卡就是开始门", () => {
  const accept = {
    checks: [
      { code: "C1", name: "状态组合表", category: "unit", category_label: "单测", when: "pre_merge", criteria: "组合表全过", run: ["pnpm -r test"] },
      { code: "C2", name: "人看一眼等你", category: "manual", category_label: "人工看", when: "pre_merge", criteria: null, run: null },
    ],
    note: "确认立项后 GIX 按这里建检查项",
  };
  it("立项卡带检查项草案：有「怎么验收」一块，逐条编号、名字、类别、取证命令；结构条文和落点也在卡上", () => {
    const c = { ...card("K-21", { items: [...base, ...arch], landing, accept }), intake: { authorize: { leads: [] } } };
    const h = G.sgMainHTML(c, G.sgSt(c), "intake");
    expect(h).toContain("怎么验收");
    expect(h).toMatch(/C1<\/span>.*状态组合表.*单测.*pnpm -r test/s);
    expect(h).toMatch(/C2<\/span>.*人看一眼等你.*没登记取证命令/s);
    expect(h).toContain("确认立项后 GIX 按这里建检查项");
    expect(h).toContain("新增模块「证据缓存」");
  });
  it("没带草案（旧卡、开始门卡）：没有「怎么验收」，其余一字不差", () => {
    const a = card("K-22", { accept: null });
    const b = card("K-22");
    expect(G.sgMainHTML(a, G.sgSt(a), "intake")).toBe(G.sgMainHTML(b, G.sgSt(b), "intake"));
    expect(G.sgMainHTML(b, G.sgSt(b), "start")).not.toContain("怎么验收");
  });
});
