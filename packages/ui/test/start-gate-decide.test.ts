import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * gix#10018（L-47 / L-54 / L-55）开始门卡和立项卡的决定栏：
 * - 选了哪个决定，就在右栏就地出对应内容和一个提交按钮——确认上方只列「这次确认会改变什么」（人话、不带代码路径），
 *   点一下即提交，不再另弹一层「你确认的 · 生效 N 条」；全部条文和出处收进「查看全部条文」折叠（默认收起）；
 * - 退回重写就地出意见框，意见空着（也没逐条改）时提交点不了；
 * - 出处小框长路径换行，不再撑出右栏；
 * - 混批立项里已决定的线索在卡上标「已决定做」。
 */

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>IMPOSSIBLE/g, "&gt;").replace(/"/g, "&quot;");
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
const SRC = readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = (() => {
  const ctx = vm.createContext(stub());
  vm.runInContext(`${SRC}\n;globalThis.__G={sgSideHTML,sgMainHTML,sgSt,sgChangeHTML};`, ctx);
  return (ctx as { __G: unknown }).__G;
})();

const codeRef = "packages/core/src/modules/intake/service.ts:344-363";
const card = (k: Record<string, unknown> = {}) => ({
  code: "K-9", title: "卡标题", project: "gix", waited_minutes: 3,
  start: {
    line: "一句话",
    items: [
      { id: "s1", part: "now", text: "现在整批跳卡", source: { kind: "code", ref: codeRef } },
      { id: "s2", part: "goal", text: "混批照样出卡", source: { kind: "inferred" } },
      { id: "s3", part: "done", text: "C1：界面上看得到", source: { kind: "inferred" } },
    ],
    cost: { size: "约 1 天", hard: [], hard_auto: ["技能文件 skills/gix-intake/SKILL.md"] },
    worth: "高 · 人在门上被误导",
    review: null,
  },
  questions: [],
  ...k,
});

describe("决定栏：选了什么就地出内容、一下提交", () => {
  it("没选决定：右栏是决定单选 + 提示，没有第二层", () => {
    const c = card();
    const h = G.sgSideHTML(c, G.sgSt(c), "start");
    expect(h).toContain('value="go"');
    expect(h).toContain('value="back"');
    expect(h).not.toContain("data-sg=&quot;submit&quot;"); // 没选决定时提交点不了
    expect(h).toContain("代价与依据 ›"); // 第三轮 S1-c：代价收进折叠，右栏不再重复
  });

  it("选「确认」：按钮上方只列「这次确认会改变什么」——推断条数、难撤回的人话，不带代码路径；点一下即提交", () => {
    const c = card();
    const st = G.sgSt(c);
    st.dec = "go";
    const h = G.sgSideHTML(c, st, "start");
    expect(h).toContain("这次确认会改变什么");
    expect(h).toContain("2 条推断将变成你确认的");
    expect(h).toContain("会动难撤回的：技能文件 skills/gix-intake/SKILL.md");
    // 变化清单里不出现代码路径（出处只进「查看全部条文」折叠）
    const chg = h.slice(h.indexOf("这次确认会改变什么"), h.indexOf("查看全部条文"));
    expect(chg).not.toContain("packages/core");
    // 一下提交：按钮本身就是提交，没有「确认…」再弹一层
    const btn = (h.match(/<button class="btn human block" data-sg="submit"[^>]*>([^<]+)<\/button>/) || [])[1];
    expect(btn).toBe("确认");
    expect(h).not.toContain("确认…");
    expect(h).not.toContain("生效");
  });

  it("什么都没变（无推断、无修订、无方向、不动难撤回）：写「照智能体的理解确认」", () => {
    const c = card({ start: { line: "一句话", items: [{ id: "s1", part: "now", text: "事实", source: { kind: "issue", ref: "原文" } }], cost: { size: "小", hard: [], hard_auto: [] }, worth: "高", review: null } });
    const st = G.sgSt(c);
    st.dec = "go";
    const h = G.sgSideHTML(c, st, "start");
    expect(h).toContain("照智能体的理解确认");
  });

  it("全部条文和出处收进「查看全部条文」折叠，默认收起；展开后长路径也会换行（CSS）", () => {
    const c = card();
    const st = G.sgSt(c);
    st.dec = "go";
    const h = G.sgSideHTML(c, st, "start");
    expect(h).toContain('<details class="sg-all"><summary>'); // 没有 open 属性 = 默认收起
    expect(h).not.toContain('class="sg-all" open');
    const inner = h.slice(h.indexOf('class="sg-all"'));
    expect(inner).toContain(codeRef); // 展开后能看到出处（含长路径）
    // L-55：出处小框和条文列表长路径换行，不撑出右栏
    expect(SRC).toMatch(/\.sg \.sg-src\{[^}]*max-width:100%[^}]*overflow-wrap:anywhere/);
    expect(SRC).toMatch(/\.sg \.sg-fl\{[^}]*overflow-wrap:anywhere/);
  });

  it("选「退回重写」：就地出意见框；意见空着（也没逐条改）提交点不了，写了就能提交", () => {
    const c = card();
    const st = G.sgSt(c);
    st.dec = "back";
    let h = G.sgSideHTML(c, st, "start");
    expect(h).toContain("退回重写");
    expect(h).toContain('data-sgi="why"');
    expect(h).toContain("退回的理由（必填）");
    expect(h).toMatch(/data-sg="submit"[^>]*disabled/);
    st.why = "这句说不通";
    h = G.sgSideHTML(c, st, "start");
    expect(h).not.toMatch(/data-sg="submit"[^>]*disabled/);
    expect(h).toContain("确认退回");
  });
});

describe("混批立项卡：已决定的线索标出来", () => {
  it("authorize.leads 里 decided 的线索带「已决定做」标记；右栏提示不用再拍", () => {
    const c = card({ intake: { authorize: { leads: [
      { code: "L-42", text: "没决定的", decided: false },
      { code: "L-43", text: "已决定的", decided: true },
    ], priority: { level: "high", reason: "人多" }, depends_on: [] } } });
    const st = G.sgSt(c);
    const main = G.sgMainHTML(c, st, "intake");
    expect(main).toContain("已决定做");
    const side = G.sgSideHTML(c, st, "intake");
    expect(side).toContain("已决定的 1 条不用再拍要不要做");
  });
});

describe("退回 / 不做：打字时提交按钮就地变可点（不用先点别处，一下就能交）", () => {
  it("意见框打字触发 input：按钮立刻可点、字跟着变；删空了又灰回去", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, (e: any) => void> = {};
    const btn = { textContent: "", disabled: true };
    const ctx = stub();
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { listeners[t] = fn; }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') && sel.includes("K-9") ? btn : null)) as never;
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    const type = (value: string) => {
      const el = { dataset: { sgi: "why", c: "K-9" }, value };
      listeners.input!({ target: { closest: () => el } });
    };
    st.dec = "back";
    type("恢复后从哪播再想想");
    expect(btn).toEqual({ textContent: "确认退回", disabled: false });
    type("  ");
    expect(btn.disabled).toBe(true);
    st.dec = "drop";
    type("不值得做");
    expect(btn).toEqual({ textContent: "不做", disabled: false });
  });
});

describe("确认：打字改条文时，按钮上方的变化几行跟着变（点之前看到的就是要交的）", () => {
  it("把一条标错、填改写：input 一到，变化清单就有「你改了 1 条」，折叠的展开状态保留", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, (e: any) => void> = {};
    const btn = { textContent: "", disabled: true };
    const go = { innerHTML: "", querySelector: () => ({ open: true }) };
    const ctx = stub();
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { listeners[t] = fn; }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes("sg-go-K-9") ? go : null)) as never;
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    st.dec = "go";
    st.rev.s2 = { mode: "rep", text: "" };
    const el = { dataset: { sgi: "text", c: "K-9", id: "s2" }, value: "混批照样出卡，已决定的标出来" };
    listeners.input!({ target: { closest: () => el } });
    expect(btn).toEqual({ textContent: "按修订确认", disabled: false });
    expect(go.innerHTML).toContain("你改了 1 条");
    expect(go.innerHTML).toContain('class="sg-all" open');
  });
});

describe("混批立项卡：先放着 / 不做 只管没决定的线索", () => {
  it("选「不做」时意见框下说清已决定的留在待立项", () => {
    const c = card({ intake: { authorize: { leads: [{ code: "L-42", text: "没决定的", decided: false }, { code: "L-43", text: "已决定的", decided: true }], priority: { level: "high", reason: "人多" }, depends_on: [] } } });
    const st = G.sgSt(c);
    st.dec = "drop";
    expect(G.sgSideHTML(c, st, "intake")).toContain("已决定做的 1 条留在待立项");
  });
});

describe("改写「智能体定的」条文：预览和实际提交一致", () => {
  it("input → 预览把它列进你确认的条文（不再说不在你确认的条文里）→ 点提交，card_decide 收到同一条改写", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, (e: any) => void> = {};
    const btn = { textContent: "", disabled: true };
    const go = { innerHTML: "", querySelector: () => ({ open: true }) };
    const sent: unknown[] = [];
    const ctx = stub() as ReturnType<typeof stub> & Record<string, unknown>;
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { listeners[t] = fn; }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes("sg-go-K-9") ? go : null)) as never;
    Object.assign(ctx, { render: () => {}, toast: () => {}, reload: async () => {}, go: () => {}, lvRefKey: () => null, api: async (_n: string, body: unknown) => { sent.push(body); return { data: {}, next: null }; } });
    const c = card({ start: { ...card().start, items: [...card().start.items, { id: "s4", part: "how", text: "停 1 秒算卡住", source: { kind: "agent", why: "常见做法" } }] } });
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt,sgSubmit};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    st.dec = "go";
    st.rev.s4 = { mode: "rep", text: "" };
    listeners.input!({ target: { closest: () => ({ dataset: { sgi: "text", c: "K-9", id: "s4" }, value: "停 2 秒才算卡住" }) } });
    const [mine, agentPart = ""] = go.innerHTML.split("智能体自己定的");
    expect(mine).toContain("停 2 秒才算卡住");
    expect(agentPart).not.toContain("停 2 秒才算卡住");
    expect(go.innerHTML).toContain("查看全部条文 · 4 条");
    await g.sgSubmit("K-9");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ decision: "confirm", revisions: [{ id: "s4", mode: "rep", text: "停 2 秒才算卡住" }] });
  });
});

describe("改写框 → 失焦 → 点提交：一次点击就交上，交的就是预览里的", () => {
  it("input 后按钮已亮；焦点移到按钮时不整页重画（按钮不被替换），click 直接提交同一条改写", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, (e: any) => void> = {};
    const btn = { textContent: "", disabled: true, dataset: { sg: "submit", c: "K-9" }, closest: (sel: string) => (sel === "[data-sg]" ? btn : null) };
    const go = { innerHTML: "", querySelector: () => null };
    const sent: unknown[] = [];
    let renders = 0;
    const ctx = stub() as ReturnType<typeof stub> & Record<string, unknown>;
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { listeners[t] = fn; }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes("sg-go-K-9") ? go : null)) as never;
    Object.assign(ctx, { render: () => { renders++; }, toast: () => {}, reload: async () => {}, go: () => {}, lvRefKey: () => null, api: async (_n: string, body: unknown) => { sent.push(body); return { data: {}, next: null }; } });
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    st.dec = "go";
    st.rev.s2 = { mode: "rep", text: "" };
    const field = { dataset: { sgi: "text", c: "K-9", id: "s2" }, value: "混批照样出卡" };
    const fieldTarget = { closest: (sel: string) => (sel === "[data-sgi]" ? field : null) };
    listeners.input!({ target: fieldTarget });
    expect(btn.disabled).toBe(false);
    expect(go.innerHTML).toContain("混批照样出卡");
    listeners.focusout!({ target: fieldTarget, relatedTarget: btn });
    await new Promise((r) => setTimeout(r, 5));
    expect(renders).toBe(0); // 没整页重画，按钮还是同一个
    listeners.click!({ target: btn });
    await new Promise((r) => setTimeout(r, 5));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ decision: "confirm", revisions: [{ id: "s2", mode: "rep", text: "混批照样出卡" }] });
  });
});

describe("Safari：按住提交按钮时改写框先失焦（relatedTarget 是 null）", () => {
  it("按下到松手之间不重画，原按钮一次点击就提交；松手后再补一次重画", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, Array<(e: any) => void>> = {};
    const btn = { textContent: "", disabled: true, dataset: { sg: "submit", c: "K-9" }, closest: (sel: string) => (sel === "[data-sg]" ? btn : null) };
    const go = { innerHTML: "", querySelector: () => null };
    const sent: unknown[] = [];
    let renders = 0;
    const ctx = stub() as ReturnType<typeof stub> & Record<string, unknown>;
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { (listeners[t] ??= []).push(fn); }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes("sg-go-K-9") ? go : null)) as never;
    Object.assign(ctx.document, { activeElement: null });
    Object.assign(ctx, { render: () => { renders++; }, toast: () => {}, reload: async () => {}, go: () => {}, lvRefKey: () => null, api: async (_n: string, body: unknown) => { sent.push(body); return { data: {}, next: null }; } });
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const fire = (t: string, e: unknown) => (listeners[t] ?? []).forEach((fn) => fn(e));
    const st = g.sgSt(c);
    st.dec = "go";
    st.rev.s2 = { mode: "rep", text: "" };
    const field = { dataset: { sgi: "text", c: "K-9", id: "s2" }, value: "混批照样出卡" };
    const fieldTarget = { closest: (sel: string) => (sel === "[data-sgi]" ? field : null) };
    fire("input", { target: fieldTarget });
    fire("pointerdown", { target: btn });
    fire("focusout", { target: fieldTarget, relatedTarget: null });
    await new Promise((r) => setTimeout(r, 5));
    expect(renders).toBe(0); // 松手前没重画，按钮还是原来那个
    fire("pointerup", { target: btn });
    fire("click", { target: btn });
    await new Promise((r) => setTimeout(r, 5));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ decision: "confirm", revisions: [{ id: "s2", mode: "rep", text: "混批照样出卡" }] });
    expect(renders).toBeGreaterThan(0);
  });
});

describe("退回：改写条文时逐条预览跟着变，一次点击交的就是预览里的", () => {
  it("input → pointerdown → focusout(null) → pointerup → click：预览显示新改写，请求里同一条", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, Array<(e: any) => void>> = {};
    const btn = { textContent: "", disabled: true, dataset: { sg: "submit", c: "K-9" }, closest: (sel: string) => (sel === "[data-sg]" ? btn : null) };
    const back = { innerHTML: "" };
    const sent: unknown[] = [];
    const ctx = stub() as ReturnType<typeof stub> & Record<string, unknown>;
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { (listeners[t] ??= []).push(fn); }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes("sg-back-K-9") ? back : null)) as never;
    Object.assign(ctx.document, { activeElement: null });
    Object.assign(ctx, { render: () => {}, toast: () => {}, reload: async () => {}, go: () => {}, lvRefKey: () => null, api: async (_n: string, body: unknown) => { sent.push(body); return { data: {}, next: null }; } });
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const fire = (t: string, e: unknown) => (listeners[t] ?? []).forEach((fn) => fn(e));
    const st = g.sgSt(c);
    st.dec = "back";
    st.rev.s2 = { mode: "rep", text: "" };
    const field = { dataset: { sgi: "text", c: "K-9", id: "s2" }, value: "只对没决定的出卡" };
    const fieldTarget = { closest: (sel: string) => (sel === "[data-sgi]" ? field : null) };
    fire("input", { target: fieldTarget });
    expect(back.innerHTML).toContain("「只对没决定的出卡」");
    expect(back.innerHTML).not.toContain("没写清");
    expect(btn.disabled).toBe(false);
    fire("pointerdown", { target: btn });
    fire("focusout", { target: fieldTarget, relatedTarget: null });
    fire("pointerup", { target: btn });
    fire("click", { target: btn });
    await new Promise((r) => setTimeout(r, 5));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ decision: "revise", revisions: [{ id: "s2", mode: "rep", text: "只对没决定的出卡" }] });
  });
});

describe("退回：空着的改写不算意见；确认：改写过的推断只算「你改了」", () => {
  it("只标错一条、改写和理由都空：确认退回点不了，预览写明这条不会交；再加一条有效改写才能交，空的那条不进请求", async () => {
    const sent: unknown[] = [];
    const ctx = stub() as ReturnType<typeof stub> & Record<string, unknown>;
    Object.assign(ctx, { render: () => {}, toast: () => {}, reload: async () => {}, go: () => {}, lvRefKey: () => null, api: async (_n: string, body: unknown) => { sent.push(body); return { data: {}, next: null }; } });
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt,sgSideHTML,sgSubmit};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    st.dec = "back";
    st.rev.s1 = { mode: "rep", text: "" };
    let h = g.sgSideHTML(c, st, "start");
    expect(h).toMatch(/data-sg="submit"[^>]*disabled/);
    expect(h).toContain("这条不会交上去");
    st.rev.s2 = { mode: "rep", text: "混批照样出卡" };
    h = g.sgSideHTML(c, st, "start");
    expect(h).not.toMatch(/data-sg="submit"[^>]*disabled/);
    await g.sgSubmit("K-9");
    expect(sent[0]).toMatchObject({ decision: "revise", revisions: [{ id: "s2", mode: "rep", text: "混批照样出卡" }] });
    expect((sent[0] as { revisions: unknown[] }).revisions).toHaveLength(1);
  });

  it("唯一一条推断被改写：变化清单只写「你改了 1 条」，不再说「1 条推断将变成你确认的」", () => {
    const c = card({ start: { ...card().start, items: [{ id: "s1", part: "out", text: "不迁移历史数据", source: { kind: "inferred" } }, { id: "s2", part: "now", text: "现在", source: { kind: "lead", ref: "L-1" } }] } });
    const st = G.sgSt(c);
    st.dec = "go";
    st.rev.s1 = { mode: "rep", text: "迁移历史数据" };
    const h = G.sgChangeHTML(c, st, [], false);
    expect(h).toContain("你改了 1 条");
    expect(h).not.toContain("条推断将变成你确认的");
  });
});

describe("退回：理由框的「必填 / 可不写」跟着改写有没有写清实时变", () => {
  it("写清一条 → 可不写、按钮亮；清空 → 必填、按钮灰", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Record<string, Array<(e: any) => void>> = {};
    const btn = { textContent: "", disabled: true };
    const why = { placeholder: "退回的理由（必填）" };
    const ctx = stub();
    ctx.document.addEventListener = ((t: string, fn: (e: unknown) => void) => { (listeners[t] ??= []).push(fn); }) as never;
    ctx.document.querySelector = ((sel: string) => (sel.includes('data-sg="submit"') ? btn : sel.includes('data-sgi="why"') ? why : sel.includes("sg-back-K-9") ? { innerHTML: "" } : null)) as never;
    const c = card();
    ctx.S.startCards = [c] as never;
    const vctx = vm.createContext(ctx);
    vm.runInContext(`${SRC}\n;globalThis.__G={sgSt};`, vctx);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g: any = (vctx as { __G: unknown }).__G;
    const st = g.sgSt(c);
    st.dec = "back";
    st.rev.s2 = { mode: "rep", text: "" };
    const type = (value: string) => (listeners.input ?? []).forEach((fn) => fn({ target: { closest: () => ({ dataset: { sgi: "text", c: "K-9", id: "s2" }, value }) } }));
    type("混批照样出卡");
    expect(why.placeholder).toBe("补一句（可不写）");
    expect(btn.disabled).toBe(false);
    type("");
    expect(why.placeholder).toBe("退回的理由（必填）");
    expect(btn.disabled).toBe(true);
  });
});
