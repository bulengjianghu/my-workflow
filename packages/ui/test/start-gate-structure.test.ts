import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 融合 W3 T3.1（G1 / G2）开始门的架构落点：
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

describe("开始门：架构落点", () => {
  it("改结构：有「架构落点」一块（落点、结构条文可 ✓ ✕、草图随确认存进约定），结构条文不进「有出处的」折叠", () => {
    const c = card("K-1", { items: [...base, ...arch], landing });
    const h = G.sgMainHTML(c, G.sgSt(c), "start");
    const blk = h.slice(h.indexOf('class="card sg-blk sg-arch"'), h.indexOf("</section>", h.indexOf('class="card sg-blk sg-arch"')));
    expect(blk).toContain("架构落点");
    expect(blk).toContain("门的判定");
    expect(blk).toContain("证据缓存 · 新增");
    for (const it of arch) expect(blk).toContain(esc(it.text));
    expect(blk).toContain('data-sg="no" data-c="K-1" data-id="a2"');
    expect(blk).toContain("草图原文随确认存进约定");
    expect(blk).toContain("架构设计");
    // 每条只出现一次；顺序：这件事 → 架构落点 → 要你拍板的
    for (const it of arch) expect(h.split(esc(it.text)).length - 1).toBe(1);
    expect(h.indexOf("sg-what")).toBeLessThan(h.indexOf("sg-arch"));
    expect(h.indexOf("sg-arch")).toBeLessThan(h.indexOf("sg-dec"));
  });

  it("人改写一条结构条文：就地显示「你改过」", () => {
    const c = card("K-2", { items: [...base, ...arch], landing });
    const st = G.sgSt(c);
    st.rev.a2 = { mode: "rep", text: "门经缓存查证据" };
    const h = G.sgMainHTML(c, st, "start");
    expect(h).toContain("<b>门经缓存查证据</b> <span class=\"pill k\">你改过</span>");
  });

  it("结构上难撤回的标「架构台判」，右栏和「这次确认会改变什么」都有", () => {
    const c = card("K-3", { items: [...base, ...arch], landing, cost: { size: "1 天", hard: [], hard_auto: [], hard_arch: ["新模块：证据缓存"] } });
    const st = G.sgSt(c);
    expect(G.sgSideHTML(c, st, "start")).toContain("新模块：证据缓存（架构台判）");
    st.dec = "go";
    expect(G.sgSideHTML(c, st, "start")).toContain("会动难撤回的：新模块：证据缓存（架构台判）");
  });

  it("不改结构：没有「架构落点」，主体和以前一样", () => {
    const c = card("K-4");
    const h = G.sgMainHTML(c, G.sgSt(c), "start");
    expect(h).not.toContain("sg-arch");
    expect(h).not.toContain("架构落点");
    expect(G.sgSideHTML(c, G.sgSt(c), "start")).not.toContain("架构台判");
  });

  it("开工约定页：只读的架构落点；人改写过、草图没跟上时说清楚", () => {
    const t = {
      key: "gix3-61", ref: "gix3#61", title: "门查缓存", type: "req",
      _v: { start_contract: { status: "confirmed", status_label: "你确认过的", items: [...base.map((x) => ({ ...x, origin: "you" })), { ...arch[0], origin: "you" }, { ...arch[1], text: "门经缓存查证据", was: arch[1]!.text, origin: "you", source: { kind: "human", ref: "K-1 改写" } }], direction: [], history: [], amended: [], landing: { ...landing, sketch_stale: true } } },
    };
    const h = G.sgContractHTML(t);
    const blk = h.slice(h.indexOf('class="card sg-blk sg-arch"'), h.indexOf("</section>", h.indexOf('class="card sg-blk sg-arch"')));
    expect(blk).toContain("这次约定的结构改动");
    expect(blk).toContain("门经缓存查证据");
    expect(blk).toContain(`原来：${esc(arch[1]!.text)}`);
    expect(blk).toContain("草图原文还是改之前的");
    expect(blk).not.toContain('data-sg="no"');
    const plain = G.sgContractHTML({ ...t, _v: { start_contract: { ...t._v.start_contract, items: base.map((x) => ({ ...x, origin: "you" })), landing: null } } });
    expect(plain).not.toContain("架构落点");
  });
});
