import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 65 号裁决（交负责人前的收尾）界面部分：
 * - C-3 已同意、落盘失败的说明书卡在「说明书」组里，卡面是「你已决定」+「再执行一次」（diff 对不上的不给按钮）；
 * - G-6 「说明书」组底部「另有 N 条线索 / 任务在处理 ↗」；
 * - G-7 「等你」/ 任务页：焦点回来、每 10 秒查一次 event_cursor，号变了才重读；
 * - G-8 不再用原生 confirm()，合入走页面内的确认条。
 */
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const item = (o: Record<string, unknown>) => ({ readonly: false, dev: false, waited_minutes: 10, project: "gix3", task: null, card: null, ...o });
const W = (more: unknown) => ({
  total: 2, unit: "件",
  groups: [
    { id: "release", label: "放行门", note: null, count: 0, items: [] },
    { id: "start", label: "开始门", note: null, count: 0, items: [] },
    { id: "arch", label: "说明书", note: null, count: 2, more, items: [
      item({ id: "ar-K-3", group: "arch", kind: "arch", pill: "说明书 · 落盘失败", act: "再执行一次", title: "K-3 确认归属", sub: "你已同意，执行机没落成", card: "K-3", arch: "gix3" }),
      item({ id: "ar-K-5", group: "arch", kind: "arch", pill: "说明书 · 落盘失败", act: "看原因", title: "K-5 确认归属", sub: "x", card: "K-5", arch: "gix3" }),
    ] },
    { id: "self", label: "智能体自建", note: null, count: 0, items: [] },
    { id: "chat", label: "停在对话里等你", note: null, count: 0, items: [] },
  ],
});
const card = (code: string, exec: Record<string, unknown>) => ({
  code, project: "gix3", type: "arch", status: "confirmed", title: "确认归属 · 门", decided: { answers: { q: "agree" } },
  questions: [{ id: "q", text: "这些人拥有的文件改动，确认吗？", situation: "人改了描述", options: [{ id: "agree", label: "同意", effect: "e", cons: "c", verify: "v" }, { id: "disagree", label: "不同意", effect: "e", cons: "c", verify: "v" }] }],
  arch: { type: "confirm_owned", files: [], after: ["own"], exec },
});

function loadBoard(o: { more?: unknown; qs?: string; cards?: unknown[] } = {}) {
  const calls: Array<{ tool: string; body: unknown }> = [];
  const toasts: string[] = [];
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const stub: Record<string, unknown> = {
    document: { head: { insertAdjacentHTML() {} }, querySelectorAll: () => [], addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f) },
    esc, waitTxt: (m: number) => `${m} 分钟`, tyTag: () => "",
    loadAll: () => Promise.resolve(),
    api: (tool: string, body: unknown) => {
      calls.push({ tool, body });
      if (tool === "card_get") return Promise.resolve({ data: card((body as { card: string }).card, { ok: false, failed: "落盘失败：x", retryable: true }) });
      return tool === "waiting_list" ? new Promise(() => {}) : Promise.resolve({ data: { card: "K-3", requeued: true } });
    },
    toast: (t: string) => toasts.push(t),
    render: () => "r", renderWaiting: () => "base",
    reload: () => { stub.__reloads = Number(stub.__reloads ?? 0) + 1; return Promise.resolve(); },
    LV: { waiting: W(o.more ?? null), loaded: true },
    S: { polDone: {}, answers: {}, tasks: [], startCards: [], backCards: [], askList: [], archCards: o.cards ?? [card("K-3", { ok: false, failed: "落盘失败：卡外还有未确认的改动：b.yaml", code: "outside", retryable: true }), card("K-5", { ok: false, failed: "落盘失败：modules/a.yaml 在出卡之后又改过", code: "diff", retryable: false })], handled: [], pol: {} },
    T: () => null, lvRefKey: (r: string) => r.replace("#", "-"), URLSearchParams,
    CUR: { page: "waiting", parts: ["waiting"], qs: new URLSearchParams(o.qs ?? "") }, TQ: "", AN: {}, UI: { sheet: false },
    cardHead: (_x: unknown, title: string, meta: string) => `<div class="cardhead">${title}<span>${meta}</span></div>`,
    abar: (_x: unknown, _l: string, btns: string) => `<div class="abar">${btns}</div>`,
    hintLine: () => "", waitingPage: (_id: string, html: string) => html, nextAfter: () => null, go: () => {},
    deferCard: () => true, emptyHTML: () => "EMPTY", isMobile: () => false,
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "14-board.js"), "utf8")}\n;globalThis.__X={queue,queueHTML,renderWaiting,archCard,archRetry,bdArchMissing};`, ctx);
  const click = (ds: Record<string, string>) => {
    const el = { dataset: ds, closest: () => el };
    for (const f of listeners.click ?? []) f({ target: el, preventDefault() {} });
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { X: (ctx as any).__X, S: stub.S as any, LV: stub.LV as any, calls, toasts, click, reloads: () => Number(stub.__reloads ?? 0) };
}
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

describe("C-3 落盘失败的说明书卡", () => {
  it("卡面：你已决定「同意」、失败原因、「再执行一次」；不再出选项和提交", () => {
    const { X } = loadBoard();
    const h = X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-3"));
    expect(h).toContain("你已决定：同意");
    expect(h).toContain("落盘失败：卡外还有未确认的改动：b.yaml");
    expect(h).toContain('data-ar="retry" data-id="ar-K-3"');
    expect(h).toContain(">再执行一次</button>");
    expect(h).not.toContain('data-ar="submit"');
    expect(h).not.toContain('data-ar="pick"');
  });
  it("diff 对不上：没有按钮，写明要架构台另发", () => {
    const { X } = loadBoard();
    const h = X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-5"));
    expect(h).not.toContain('data-ar="retry"');
    expect(h).toContain("要架构台按现在的改动重新发一份请求");
    expect(h).toContain("这张卡不能再执行");
  });
  it("点「再执行一次」：调 arch_decision_retry（卡号 + 项目），提示后重读；在途时不重复发", async () => {
    const { click, calls, toasts, reloads } = loadBoard();
    click({ ar: "retry", id: "ar-K-3" });
    click({ ar: "retry", id: "ar-K-3" });
    await flush();
    expect(calls.filter((c) => c.tool === "arch_decision_retry")).toEqual([{ tool: "arch_decision_retry", body: { card: "K-3", project: "gix3" } }]);
    expect(toasts).toContain("K-3 已重新排队执行");
    expect(reloads()).toBe(1);
  });
  it("重新排队后：显示「在重新执行」", () => {
    const { X, S } = loadBoard();
    S.archCards[0].arch.exec = { ok: null, running: true, retry: 2 };
    expect(X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-3"))).toContain("在重新执行（第 2 次）");
  });
  it("「等你」里有、本地没读到的说明书卡（已决定的，card_list 不给）：补读 card_get", async () => {
    const { X, S, calls } = loadBoard({ cards: [] });
    await X.bdArchMissing();
    expect(calls.filter((c) => c.tool === "card_get").map((c) => c.body)).toEqual([{ project: "gix3", card: "K-3" }, { project: "gix3", card: "K-5" }]);
    expect(S.archCards.map((c: { code: string }) => c.code)).toEqual(["K-3", "K-5"]);
    await X.bdArchMissing();
    expect(calls.filter((c) => c.tool === "card_get")).toHaveLength(2);
  });
});

describe("G-6 说明书组底部的数", () => {
  const more = { leads: 2, tasks: 1, by_arch: { gix3: { leads: 2, tasks: 1 }, other: { leads: 0, tasks: 3 } } };
  it("组底部写「另有 2 条线索 / 1 个任务在处理 ↗」，链到线索页和任务列表", () => {
    const h = loadBoard({ more }).X.queueHTML(null);
    expect(h).toContain('另有 <a href="#/tasks/leads">2 条线索</a> / <a href="#/tasks">1 个任务</a>在处理 ↗');
    expect(h.indexOf("另有")).toBeGreaterThan(h.indexOf("ar-K-5"));
  });
  it("按架构台项目过滤：只算这个项目的；为 0 的那样不写", () => {
    const h = loadBoard({ more, qs: "arch=other" }).X.queueHTML(null);
    expect(h).toContain('另有 <a href="#/tasks">3 个任务</a>在处理 ↗');
    expect(h).not.toContain("条线索</a>");
  });
  it("没有卡、只有线索 / 任务：说明书组照样出来（不显示「没有要你出手的事」的空页）", () => {
    const { X, LV } = loadBoard({ more });
    LV.waiting.groups[2].items = [];
    expect(X.renderWaiting()).toContain("说明书 · 0 件");
    expect(X.renderWaiting()).toContain("2 条线索");
    LV.waiting.groups[2].more = null;
    expect(X.renderWaiting()).toBe("EMPTY");
  });
});

/* ── 15-follow ── */
class El {
  className = ""; innerHTML = ""; dataset: Record<string, string> = {}; attrs: Record<string, string> = {}; listeners: Record<string, (e: unknown) => void> = {}; removed = false; focused = false;
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener(t: string, f: (e: unknown) => void) { this.listeners[t] = f; }
  remove() { this.removed = true; }
  contains() { return true; }
  focus() { this.focused = true; }
  querySelector(sel: string) { const b = new El(); b.dataset.cb = sel.includes("yes") ? "yes" : "no"; return b; }
}
function loadFollow() {
  const calls: string[] = [];
  let cursor = "10";
  const intervals: Array<() => void> = [];
  const win: Record<string, () => void> = {};
  const docL: Record<string, Array<(e: unknown) => void>> = {};
  const body: El[] = [];
  const stub: Record<string, unknown> = {
    esc,
    document: {
      head: { insertAdjacentHTML() {} }, body: { appendChild: (e: El) => body.push(e) }, activeElement: null, visibilityState: "visible",
      createElement: () => new El(),
      addEventListener: (t: string, f: (e: unknown) => void) => (docL[t] ??= []).push(f),
      removeEventListener: (t: string, f: (e: unknown) => void) => { docL[t] = (docL[t] ?? []).filter((x) => x !== f); },
    },
    window: { addEventListener: (t: string, f: () => void) => (win[t] = f) },
    setInterval: (f: () => void, ms: number) => { intervals.push(f); stub.__ms = ms; return 1; },
    api: (tool: string) => { calls.push(tool); return Promise.resolve({ data: { cursor } }); },
    reload: () => { stub.__reloads = Number(stub.__reloads ?? 0) + 1; return Promise.resolve(); },
    LV: { loaded: true }, LOADING: null, PENDING: new Set(), MD: null, DR: { mode: null },
    CUR: { page: "tasks", parts: ["tasks", "gix3-1"] },
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "15-follow.js"), "utf8")}\n;globalThis.__F={flCheck,confirmBar,FL,get CB(){return CB}};`, ctx);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { F: (ctx as any).__F, stub, calls, intervals, win, docL, body, setCursor: (c: string) => (cursor = c), reloads: () => Number(stub.__reloads ?? 0) };
}

describe("G-7 跟上智能体的动作", () => {
  it("每 10 秒、窗口重新获得焦点时查 event_cursor；号没变不重读，变了（含库重置变小）才重读", async () => {
    const f = loadFollow();
    await flush();
    expect(f.stub.__ms).toBe(10000);
    expect(f.F.FL.cursor).toBe("10");
    f.intervals[0]!();
    await flush();
    expect(f.reloads()).toBe(0);
    f.setCursor("12");
    f.win.focus!();
    await flush();
    expect(f.reloads()).toBe(1);
    f.setCursor("3"); // 库重置
    f.docL.visibilitychange![0]!({});
    await flush();
    expect(f.reloads()).toBe(2);
  });
  it("不在「等你」/ 任务页、撤销窗口里、开着弹层、正在输入时：不查不重读", async () => {
    const f = loadFollow();
    await flush();
    f.setCursor("99");
    (f.stub.CUR as { page: string }).page = "rules";
    expect(await f.F.flCheck("tick")).toBe(false);
    (f.stub.CUR as { page: string }).page = "waiting";
    (f.stub.PENDING as Set<string>).add("K-1");
    expect(await f.F.flCheck("tick")).toBe(false);
    (f.stub.PENDING as Set<string>).clear();
    (f.stub.document as { activeElement: unknown }).activeElement = { tagName: "TEXTAREA", value: "写了一半" };
    expect(await f.F.flCheck("tick")).toBe(false);
    (f.stub.document as { activeElement: unknown }).activeElement = null;
    expect(f.reloads()).toBe(0);
    expect(await f.F.flCheck("tick")).toBe(true);
    expect(f.reloads()).toBe(1);
  });
});

describe("G-8 页面内的确认条", () => {
  it("确认 → true；取消 / Esc → false；新的一条顶掉旧的（旧的当取消）", async () => {
    const f = loadFollow();
    const p1 = f.F.confirmBar("在本机仓库把 !3 合进目标分支？合入后不能撤销。", { ok: "合入", danger: true });
    const bar = f.body[0]!;
    expect(bar.className).toBe("cbar danger");
    expect(bar.attrs.role).toBe("alertdialog");
    expect(bar.innerHTML).toContain(">合入</button>");
    bar.listeners.click!({ target: { closest: () => ({ dataset: { cb: "yes" } }) }, preventDefault() {} });
    expect(await p1).toBe(true);
    expect(bar.removed).toBe(true);
    const p2 = f.F.confirmBar("再来");
    f.docL.keydown![0]!({ key: "Escape", preventDefault() {}, stopPropagation() {} });
    expect(await p2).toBe(false);
    const p3 = f.F.confirmBar("第一条");
    const p4 = f.F.confirmBar("第二条");
    expect(await p3).toBe(false);
    expect(f.F.CB).not.toBeNull();
    f.body.at(-1)!.listeners.click!({ target: { closest: () => ({ dataset: { cb: "no" } }) }, preventDefault() {} });
    expect(await p4).toBe(false);
  });
  it("界面源码里不再有原生 confirm() / alert() / prompt()；本地合入走 confirmBar", () => {
    for (const f of readdirSync(SRC_DIR).filter((x) => x.endsWith(".js"))) {
      const s = readFileSync(path.join(SRC_DIR, f), "utf8");
      expect(s, f).not.toMatch(/(^|[^.\w])(confirm|alert|prompt)\(/m);
    }
    expect(readFileSync(path.join(SRC_DIR, "11-live.js"), "utf8")).toMatch(/confirmBar\(`在本机仓库把 \$\{t\.mr\} 合进目标分支？合入后不能撤销。`,\{ok:"合入",danger:true\}\)/);
  });
});
