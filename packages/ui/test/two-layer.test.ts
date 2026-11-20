import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * gix#10017（L-49 两层信息模型）开始门首屏的上层：
 * - 「要你拍板的」写了要点（gist）的先显示要点，原条文和出处收在「原文」里；没写的照旧显示原文；
 * - 三句人话下面可选的逐项列表（每项一行：现在 → 改后），在三句下面、图上面；
 * - 三句 / 逐项可带指回编号（条文 s3 / 检查项 C2），画成可点的小标，点了跳到那一条（收起的先展开）；对不上的不可点；
 * - 旧卡、旧约定没有这些字段，首屏和 gix#10014 一样。
 */

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// 可控的 document：getElementById 按 id 返回测试放进去的元素
const els: Record<string, { closest: (s: string) => unknown; scrollIntoView: () => void; classList: { add(): void; remove(): void } }> = {};
const doc = {
  head: { appendChild() {} },
  createElement: () => ({}),
  addEventListener() {},
  querySelector: (sel: string) => els[sel.replace(/^#/, "")] ?? null,
  getElementById: (id: string) => els[id] ?? null,
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = (() => {
  const ctx = vm.createContext({
    document: doc,
    esc,
    waitTxt: (m: number) => `${m} 分钟`,
    lvMd: (x: string) => String(x).slice(5, 16).replace("T", " "),
    lvExplainPath: (u: string | null) => (u ? (/\/explain\/(.+?)(?:[?#].*)?$/.exec(u) || [])[1] ?? null : null),
    xslot: (file: string, view: string) => `<div class="xslot" data-src="/explain/${file}?view=${view}"></div>`,
    qBtn: (_t: unknown, anchor: string, label?: string) => `<button class="qbtn" data-anchor="${anchor}">${label || "追问"}</button>`,
    qThread: () => "",
    isMobile: () => false,
    ICON: { back: "←" },
    tyTag: () => "",
    S: { offline: false, polDone: {}, startCards: [], pol: {} },
    CUR: { page: "contract", parts: ["contract", "gix-10017"] },
    T: () => null,
    renderWaiting: () => "",
    intakeCard: () => "",
    pageHTML: () => "",
    crumbHTML: () => "",
    CSS: { escape: (s: string) => s },
    // 10-map.js 里的同名函数：项目#号 → 界面 key
    lvRefKey: (ref: string, project: string) => { const m = /^(?:([\w.-]+)#|#)?(\S+)$/.exec(ref); return m ? `${m[1] || project}-${m[2]}` : null; },
    setTimeout: (f: () => void) => f(),
  });
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgCardHTML,sgContractHTML,sgJump,SG};`, ctx);
  return (ctx as { __G: unknown }).__G;
})();

const items = [
  { id: "s1", part: "now", text: "确认时右栏列出全部 25 条条文，你要自己找哪条变了", source: { kind: "code", ref: "packages/ui/src/12-start-gate.js:122-130" } },
  { id: "s2", part: "goal", text: "确认 / 退回时右栏只列这次确认会改变的条文、所选方向和难撤回的动作，没变的不再列", source: { kind: "inferred" }, gist: "右栏只列会变的" },
  { id: "s3", part: "goal", text: "已有 issue 的线索混在立项卡里时，直接按 issue 建任务、不再出卡", source: { kind: "agent", why: "已有 issue 说明有人决定要做" }, gist: "已有 issue 的直接建任务" },
  { id: "s4", part: "done", text: "C1：确认清单只列变化（自动测试）", source: { kind: "inferred" } },
];
const plain = {
  problem: "门上有 3 处会让你误判或白点一下",
  impact: "你可能同意了没看过的事、漏掉该你做的事",
  change: "每处都改成看到的就是实际的，逐处见下面",
  refs: { problem: ["s1"], change: ["条文 2", "C1", "C9"] },
  each: [
    { what: "确认 / 退回", now: "右栏列全部条文", after: "只列这次会变的", refs: ["s2"] },
    { now: "已有 issue 的线索混在立项卡里", after: "直接建任务", refs: ["s3"] },
  ],
};
const card = (o: Record<string, unknown> = {}) => ({
  code: "K-90", type: "start", waited_minutes: 3, questions: [], explain_url: "http://127.0.0.1:7331/explain/gix/10017/v1",
  start: { line: "门上写给人的话分两层", items, plain, no_explain: null, cost: { size: "约 1 天", hard: [] }, worth: "高", ...o },
});
const cardHTML = (c: Record<string, unknown>, kind = "start") => G.sgCardHTML({ t: { ref: "gix#10017", title: "两层", type: "req" } }, c, kind);
const between = (h: string, from: string, to: string) => h.slice(h.indexOf(from), to ? h.indexOf(to, h.indexOf(from)) : undefined);
const count = (h: string, s: string) => h.split(esc(s)).length - 1;

describe("要你拍板的：要点先显示，原文点开看", () => {
  it("写了要点的先显示要点，原文和出处点开看；没写的照旧", () => {
    const dec = between(cardHTML(card()), '<section class="card sg-blk sg-dec"', "</section>");
    // s2：要点加粗在前，原条文收在「原文」里
    const r2 = between(dec, 'id="sg-K-90-s2"', "</li>");
    expect(r2).toContain(`<b class="sg-gist">${esc("右栏只列会变的")}</b>`);
    expect(r2).toMatch(/<details class="sg-more sg-orig"><summary>原文<\/summary><div class="xs">确认 \/ 退回时右栏只列/);
    expect(r2.indexOf("sg-gist")).toBeLessThan(r2.indexOf(esc(items[1]!.text)));
    expect(r2).toContain("推断 · 请确认");
    // 智能体定的：要点在前，理由跟原文一起收起，不再单独一个「理由」
    const r3 = between(dec, 'id="sg-K-90-s3"', "</li>");
    expect(r3).toContain(esc("已有 issue 的直接建任务"));
    expect(r3).toContain("理由：已有 issue 说明有人决定要做");
    expect(r3).not.toContain("<summary>理由</summary>");
    // s4 没写要点：照旧显示原文
    const r4 = between(dec, 'id="sg-K-90-s4"', "</li>");
    expect(r4).not.toContain("sg-gist");
    expect(r4).toContain(esc(items[3]!.text));
  });

  it("人点 ✕ 改写后显示人写的，不再显示原来的要点", () => {
    const c = card();
    G.SG["K-90"] = undefined;
    delete G.SG["K-90"];
    const h0 = cardHTML(c);
    expect(h0).toContain("sg-gist");
    G.SG["K-90"].rev.s2 = { mode: "rep", text: "右栏只列变化，删掉的划掉" };
    const r2 = between(cardHTML(c), 'id="sg-K-90-s2"', "</li>");
    expect(r2).toContain(esc("右栏只列变化，删掉的划掉"));
    expect(r2).not.toContain("sg-gist");
    delete G.SG["K-90"];
  });

  it("开工约定页：写了要点的先显示要点；确认后智能体改过的条文显示新文字", () => {
    const t = {
      key: "gix-10017", ref: "gix#10017", code: "#10017", repo: "gix", title: "两层", type: "req",
      _v: { start_contract: { status: "confirmed", status_label: "你确认过的", goal_line: "两层", items: items.map((x, k) => ({ ...x, origin: k === 2 ? "ai" : "you", ...(k === 1 ? { changed: true, was: "旧的" } : {}) })), direction: [], history: [], amended: [], plain, explain_url: null, no_explain: "演示" } },
    };
    const h = G.sgContractHTML(t);
    const r3 = between(h, 'id="sg-ct-gix-10017-s3"', "</li>");
    expect(r3).toContain(`<b class="sg-gist">${esc("已有 issue 的直接建任务")}</b>`);
    const r2 = between(h, 'id="sg-ct-gix-10017-s2"', "</li>");
    expect(r2).not.toContain("sg-gist");
    expect(r2).toContain("确认后智能体改过");
    // 逐项和编号在开工约定页也有，编号指向本页的条文
    expect(h).toContain('data-t="sg-ct-gix-10017-s1"');
    expect(h).toContain('<ul class="sg-each"');
  });
});

describe("逐项列表和指回编号", () => {
  it("逐项列表在三句人话下面、图上面，指回编号可点", () => {
    const h = cardHTML(card());
    const what = between(h, '<section class="card sg-blk sg-what"', "</section>");
    const iEach = what.indexOf('<ul class="sg-each"');
    expect(iEach).toBeGreaterThan(what.indexOf(esc(plain.change)));
    expect(iEach).toBeLessThan(what.indexOf("xslot"));
    const each = between(what, '<ul class="sg-each"', "</ul>");
    expect(each).toContain(`<b class="sg-ew">确认 / 退回</b><span class="sg-en">右栏列全部条文</span><span class="sg-ea" aria-hidden="true">→</span><span class="sg-eb">只列这次会变的</span>`);
    expect(count(each, "→")).toBe(2);
    // 编号：s1 / 条文 2 → 条文；C1 → 以「C1：」开头的那条（s4）；C9 对不上 → 不可点
    expect(what).toContain('<button class="sg-ref" data-sg="ref" data-t="sg-K-90-s1" title="跳到这一条">条文 1</button>');
    expect(what).toContain('data-t="sg-K-90-s2" title="跳到这一条">条文 2</button>');
    expect(what).toContain('data-t="sg-K-90-s4" title="跳到这一条">C1</button>');
    expect(what).toContain('<span class="sg-ref off" title="没找到这一条">C9</span>');
    // 每个可点编号指向的条文都在同一页上
    for (const m of what.matchAll(/data-t="(sg-K-90-s\d+)"/g)) expect(h).toContain(`id="${m[1]}"`);
    // 立项卡走同一个组件
    const ih = cardHTML({ ...card(), code: "K-91", type: "intake", payload: { draft: { kind: "requirement", title: "x" } } }, "intake");
    expect(ih).toContain('<ul class="sg-each"');
    expect(ih).toContain('data-t="sg-K-91-s4"');
  });

  it("点编号：收在「有出处的 N 条」里的先展开，再滚过去", () => {
    const details = { open: false };
    let scrolled = 0;
    els["sg-K-90-s1"] = { closest: (s: string) => (s === "details" ? details : null), scrollIntoView: () => scrolled++, classList: { add() {}, remove() {} } };
    G.sgJump("sg-K-90-s1");
    expect(details.open).toBe(true);
    expect(scrolled).toBe(1);
    G.sgJump("sg-K-90-nope"); // 找不到就什么也不做
    expect(scrolled).toBe(1);
  });
});

describe("旧卡和旧约定", () => {
  it("旧卡和旧约定显示不变", () => {
    const { gist: _a, ...i2 } = items[1]!;
    const { gist: _b, ...i3 } = items[2]!;
    const old = card({ items: [items[0], i2, i3, items[3]], plain: { problem: "p", impact: "i", change: "c" } });
    const h = cardHTML(old);
    expect(h).not.toContain("sg-gist");
    expect(h).not.toContain("sg-each");
    expect(h).not.toContain("sg-ref");
    expect(h).toContain('<dl class="sg-plain"><dt>出了什么问题</dt><dd>p</dd><dt>对你有什么影响</dt><dd>i</dd><dt>打算怎么改</dt><dd>c</dd></dl>');
    // 每条条文仍只出现一次
    for (const it of [items[0]!, i2, i3, items[3]!]) expect(count(h, it.text), it.id).toBe(1);
    // 没写三句的旧卡：退回一句话
    expect(cardHTML(card({ plain: null }))).toContain('<p class="sg-line">门上写给人的话分两层</p>');
  });
});

describe("审核 RV-a5d99be3：C 编号按真实检查项判能不能点", () => {
  const C = (o: Record<string, unknown>, it: unknown[] = items) => between(cardHTML(card({ items: it, plain: { ...plain, refs: { change: ["C1"] }, each: [] }, ...o })), '<section class="card sg-blk sg-what"', "</section>");
  const noPrefix = items.map((x) => (x.id === "s4" ? { ...x, text: "确认清单只列变化（自动测试）" } : x));
  const withTask = (it: unknown[], checks: string[]) => between(G.sgCardHTML({ t: null }, { ...card({ items: it, plain: { ...plain, refs: { change: ["C1"] }, each: [] }, checks }), task: { ref: "gix#10017" }, project: "gix" }, "start"), '<section class="card sg-blk sg-what"', "</section>");
  const toCheck = '<button class="sg-ref" data-sg="refck" data-k="gix-10017" data-ck="C1" title="去任务页看这条检查项">C1</button>';
  it("开始门卡：任务有 C1、本页没有绑定它的条文 → 去任务页定位那条检查项；任务没有 C1、条文写了「C1：」→ 不可点", () => {
    expect(withTask(noPrefix, ["C1"])).toContain(toCheck);
    expect(C({ checks: [] })).toContain('<span class="sg-ref off" title="没找到这一条">C1</span>');
  });
  it("任务有 C1：条文里写着「C1：旧验收」但没绑定 C1，不算——仍去任务页定位检查项；条文明确绑着 C1（方向验收）才跳到条文", () => {
    expect(withTask(items, ["C1"])).toContain(toCheck);
    expect(withTask(items, ["C1"])).not.toContain('data-t="sg-K-90-s4"');
    const bound = items.map((x) => (x.id === "s4" ? { ...x, check: "C1" } : x));
    expect(withTask(bound, ["C1"])).toContain('data-t="sg-K-90-s4" title="跳到这一条">C1</button>');
  });
  it("点去任务页的 C 编号：先展开折叠的检查项，等那一行渲染出来再高亮、滚过去", () => {
    let went = "";
    let scrolled = 0;
    let tries = 0;
    const UI = { hlRow: null as string | null, ckAll: {} as Record<string, boolean> };
    // 任务页的检查项要等路由渲染后才有：前几次找不到，展开（ckAll）之后才出现
    const getElementById = (id: string) => (id === "ck-C1" && ++tries > 3 && UI.ckAll["gix-10017"] ? { scrollIntoView: () => scrolled++, classList: { add() {}, remove() {} } } : null);
    const ctx = vm.createContext({ document: { ...doc, getElementById }, UI, go: (h: string) => { went = h; }, setTimeout: (f: () => void, ms?: number) => (ms && ms > 1000 ? 0 : f()), esc, CSS: { escape: (x: string) => x }, renderWaiting: () => "", intakeCard: () => "", pageHTML: () => "", crumbHTML: () => "" });
    vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__J=sgJumpCheck;`, ctx);
    (ctx as unknown as { __J: (k: string, c: string) => void }).__J("gix-10017", "C1");
    expect(went).toBe("#/tasks/gix-10017");
    expect(UI.ckAll["gix-10017"]).toBe(true);
    expect(UI.hlRow).toBe("gix-10017C1");
    expect(scrolled).toBe(1);
  });
  it("开工约定页：指向回开始门授权加的条文、方向验收（内部 id）也能点，小标按本页位置写「条文 N」", () => {
    const its = [...items.map((x) => ({ ...x, origin: "you" })), { id: "b:K-31:1", part: "goal", text: "授权加的一条", origin: "you", source: { kind: "human", ref: "K-31 授权（回开始门）" } }, { id: "dir:q1", part: "done", text: "所选方向的验收", origin: "you", check: "C2", source: { kind: "human", ref: "K-30 方向：A" } }];
    const t = { key: "gix-10017", ref: "gix#10017", code: "#10017", repo: "gix", title: "两层", type: "req", checks: [{ id: "C2" }],
      _v: { start_contract: { status: "confirmed", status_label: "你确认过的", goal_line: "两层", items: its, direction: [], history: [], amended: [], plain: { ...plain, refs: { change: ["b:K-31:1", "dir:q1"] }, each: [] }, explain_url: null, no_explain: "演示" } } };
    const h = G.sgContractHTML(t);
    expect(h).toContain('data-t="sg-ct-gix-10017-b:K-31:1" title="跳到这一条">条文 5</button>');
    expect(h).toContain('data-t="sg-ct-gix-10017-dir:q1" title="跳到这一条">条文 6</button>');
    expect(h).toContain('id="sg-ct-gix-10017-b:K-31:1"');
  });
  it("立项卡（还没有检查项）：只认「怎么算做到」里以「C1：」开头的那条；正文里提到、别的类别开头都不算", () => {
    const odd = [
      { id: "s1", part: "goal", text: "C1：目标里写成这样也不算", source: { kind: "inferred" } },
      { id: "s2", part: "done", text: "验收里提到 C1：中间提到也不算", source: { kind: "inferred" } },
    ];
    expect(C({ checks: null }, odd)).toContain('<span class="sg-ref off" title="没找到这一条">C1</span>');
    expect(C({ checks: null })).toContain('data-t="sg-K-90-s4" title="跳到这一条">C1</button>');
  });
});

