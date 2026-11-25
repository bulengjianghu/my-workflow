import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * gix#10014（L-42 / L-43 / L-46）开始门首屏读得动：
 * - 首屏先是三句人话（没写过退回一句话），任务图解直接嵌着显示（不再是外链），没画图就显示智能体写的理由；图的位置有「要图 / 看不懂」；
 * - 要你拍板的（推断、智能体定的）默认展开、醒目；有出处的收成一行「有出处的 N 条 · 展开」（三栏任务图就是条文区）；
 * - 每条条文在页面上只出现一次（10013 的 9 条以前各出现两次）；
 * - 放行门没图时在图的位置显示理由，并有「要图 / 看不懂」。
 */

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const stub = () => ({
  document: { head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, querySelector: () => null },
  esc,
  waitTxt: (m: number) => `${m} 分钟`,
  lvMd: (x: string) => String(x).slice(5, 16).replace("T", " "),
  lvExplainPath: (u: string | null) => (u ? (/\/explain\/(.+?)(?:[?#].*)?$/.exec(u) || [])[1] ?? null : null),
  xslot: (file: string, view: string) => `<div class="xslot" data-src="/explain/${file}?view=${view}"></div>`,
  qBtn: (_t: unknown, anchor: string, label?: string) => `<button class="qbtn" data-act="q-open" data-anchor="${anchor}">${label || "追问"}</button>`,
  qThread: () => "",
  isMobile: () => false,
  ICON: { back: "←" },
  tyTag: () => "",
  S: { offline: false, polDone: {}, startCards: [], pol: {} },
  CUR: { page: "contract", parts: ["contract", "gix-10013"] },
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
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgCardHTML,sgContractHTML,sgSt,SG,SG_XW,sgWantText};`, ctx);
  return (ctx as { __G: unknown }).__G;
})();
/** 10-x-release.js 依赖多，只取出放行门图解那一个函数来测 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const R: any = (() => {
  const src = readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8");
  const a = src.indexOf("function rgExplainHTML(t){");
  const b = src.indexOf("\n}\n", a);
  const ctx = vm.createContext({ ...stub(), UI: { showFailed: {} } });
  vm.runInContext(`${src.slice(a, b + 2)}\n;globalThis.__R={rgExplainHTML};`, ctx);
  return (ctx as { __R: unknown }).__R;
})();

/** gix#10013 的开工约定（K-26 确认后）：3 条有出处、5 条推断（你确认了）、1 条智能体定的 */
const items10013 = [
  { id: "s1", part: "now", text: "交叉审核（review_run）不带审核者时，GIX 先找调用方会话的执行记录，再找本任务最近的执行记录，都没有就报「认不出执行者是哪种模型」", origin: "you", source: { kind: "code", ref: "packages/core/src/modules/review/run.ts:79-90" } },
  { id: "s2", part: "now", text: "执行记录是 Claude Code 每次停下来时（Stop / SessionEnd 钩子）才报给 GIX 的", origin: "you", source: { kind: "code", ref: "deploy/hooks/gix3-trail.mjs:2-15" } },
  { id: "s3", part: "now", text: "gix#10011 里 Claude Code 会话领任务时带了会话号，做了半小时后调交叉审核仍报认不出", origin: "you", source: { kind: "lead", ref: "L-37" } },
  { id: "s4", part: "goal", text: "执行记录还没报上来时，GIX 也能判出执行者是 Claude Code 还是 Codex", origin: "you", source: { kind: "human", ref: "K-26 确认（原为推断）" } },
  { id: "s5", part: "goal", text: "执行记录没有时，改用领任务时记下的执行端来判断；两样都没有才报错", origin: "ai", source: { kind: "agent", why: "领任务这一步每个执行端都会走，而且发生在交叉审核之前" } },
  { id: "s6", part: "out", text: "不改「执行者是哪种就选另一种」的规则和项目默认审核者", origin: "you", source: { kind: "human", ref: "K-26 确认（原为推断）" } },
  { id: "s7", part: "done", text: "Claude Code 会话领任务后、还没有执行记录时调交叉审核不带审核者，GIX 自动拉起 codex 审核", origin: "you", source: { kind: "human", ref: "K-26 确认（原为推断）" } },
  { id: "s8", part: "done", text: "Codex 会话同样情况下自动拉起 claude 审核", origin: "you", source: { kind: "human", ref: "K-26 确认（原为推断）" } },
  { id: "s9", part: "done", text: "既没有执行记录、也认不出领任务的执行端时，报错写清两样都没拿到，提示带审核者", origin: "you", source: { kind: "human", ref: "K-26 确认（原为推断）" } },
];
const plain = { problem: "智能体埋头做了半小时、中途没停过，GIX 就认不出它是哪种模型", impact: "得你手动指定审核者，审核记录里还缺「谁做的」", change: "认不出时，改用领任务那一刻记下的执行端来判断" };
const task10013 = (k: Record<string, unknown> = {}) => ({
  key: "gix-10013", ref: "gix#10013", code: "#10013", repo: "gix", title: "交叉审核认不出执行者", type: "bug",
  _v: {
    start_contract: {
      status: "confirmed", status_label: "你确认过的", confirmed_by: "human:techbosch", confirmed_at: "2026-11-20T00:42:26.921Z", card: "K-26",
      goal_line: "交叉审核在执行记录还没报上来时认不出执行者；改成退回用领任务时记下的执行端来判断",
      items: items10013, direction: [], history: [], amended: [], plain: null, explain_url: null, no_explain: null, ...k,
    },
  },
});
const count = (h: string, s: string) => h.split(esc(s)).length - 1;
const between = (h: string, from: string, to: string) => h.slice(h.indexOf(from), to ? h.indexOf(to, h.indexOf(from)) : undefined);

describe("开工约定页（10013 的数据）", () => {
  it("每条句子只出现一次；有出处的 3 条收成一行（默认收起），推断和智能体定的展开、醒目标出", () => {
    const h = G.sgContractHTML(task10013());
    for (const it of items10013) expect(count(h, it.text), it.id).toBe(1);
    // 有出处的一组：默认收起（没有 open），一行写清几条
    // 折叠块是页面最后一块条文区（里面每条还有自己的「出处」小折叠），取到页面末尾
    const fold = between(h, '<details class="card sg-blk sg-srcd"', "");
    expect(fold).toContain("有出处的 3 条 · 展开");
    expect(fold).toContain("现在 3");
    expect(fold).not.toMatch(/sg-srcd"\s+open/);
    for (const id of ["s1", "s2", "s3"]) expect(fold).toContain(esc(items10013.find((x) => x.id === id)!.text));
    // 要你留意的：推断过的 5 条 + 智能体定的 1 条，不在折叠里
    const dec = between(h, '<section class="card sg-blk sg-dec"', "</section>");
    expect(dec).toContain("推断过的 5 条 · 智能体定的 1 条");
    for (const id of ["s4", "s6", "s7", "s8", "s9", "s5"]) expect(dec).toContain(esc(items10013.find((x) => x.id === id)!.text));
    // 出处、理由默认收起
    expect(dec).toContain('<details class="sg-more"><summary>理由</summary>');
    // 顺序：这件事 → 要你留意的 → 有出处的
    expect(h.indexOf("sg-what")).toBeLessThan(h.indexOf("sg-dec"));
    expect(h.indexOf("sg-dec")).toBeLessThan(h.indexOf("sg-srcd"));
  });

  it("首屏先是三句人话；没写过就退回原来那句话", () => {
    const h = G.sgContractHTML(task10013({ plain }));
    const what = between(h, '<section class="card sg-blk sg-what"', "</section>");
    expect(what).toContain("出了什么问题");
    expect(what).toContain(esc(plain.problem));
    expect(what).toContain("对你有什么影响");
    expect(what).toContain("打算怎么改");
    expect(h).not.toContain(esc("交叉审核在执行记录还没报上来时认不出执行者；改成退回用领任务时记下的执行端来判断"));
    const old = G.sgContractHTML(task10013());
    expect(between(old, '<section class="card sg-blk sg-what"', "</section>")).toContain('<p class="sg-line">交叉审核在执行记录还没报上来时认不出执行者');
  });

  it("带图：图直接嵌在三句人话下面；没图写了理由：同一位置显示「智能体判断不需要图解：理由」；都有「要图 / 看不懂」", () => {
    const h = G.sgContractHTML(task10013({ plain, explain_url: "http://127.0.0.1:7331/explain/gix/10013/v5" }));
    const what = between(h, '<section class="card sg-blk sg-what"', "</section>");
    expect(what).toContain('data-src="/explain/gix/10013/v5?view=full"');
    expect(what.indexOf("打算怎么改")).toBeLessThan(what.indexOf("xslot"));
    expect(h).not.toContain("看智能体画的任务说明图 ↗");
    expect(what).toContain('data-sg="xq" data-k="gix-10013" data-anchor="intent:model"');
    expect(what).toContain("看不懂？追问");
    const n = G.sgContractHTML(task10013({ no_explain: "单点改动，没有先后环节" }));
    expect(between(n, '<section class="card sg-blk sg-what"', "</section>")).toContain("智能体判断不需要图解：单点改动，没有先后环节");
    const none = G.sgContractHTML(task10013());
    expect(none).toContain("智能体没画图，也没写为什么不画");
  });

  it("状态和条文来历一致：确认后智能体改过的条文单独标出（原来的话也在），去掉的单列", () => {
    const changed = items10013.map((x) => (x.id === "s7" ? { ...x, origin: "agent", changed: true, text: "Claude Code 会话 ×3 自动拉起 codex", was: x.text, source: { kind: "inferred" } } : x));
    const h = G.sgContractHTML(task10013({ status: "unreviewed", status_label: "你确认过的条文里，确认后智能体改了 2 条（这几条你没确认过）", items: changed.filter((x) => x.id !== "s9"), changed_after_confirm: { changed: ["s7"], removed: [{ part: "done", text: items10013[8]!.text }], was: {} } }));
    expect(h).toContain("你确认过的条文里，确认后智能体改了 2 条（这几条你没确认过）");
    const dec = between(h, '<section class="card sg-blk sg-dec"', "</section>");
    expect(dec).toContain("确认后智能体改过"); // 第三轮 S1-c：「你没确认过」不再逐条挂
    expect(dec).toContain(`原来：${esc(items10013[6]!.text)}`);
    expect(h).toContain("确认后智能体去掉了 1 条你确认过的");
    expect(h).toContain(`<s>怎么算做到：${esc(items10013[8]!.text)}</s>`);
  });
});

/** 开始门卡（还没确认时的 10013：推断项来源是 inferred） */
const card10013 = (o: Record<string, unknown> = {}) => ({
  code: "K-26", type: "start", waited_minutes: 3, questions: [],
  explain_url: null,
  start: {
    line: "交叉审核在执行记录还没报上来时认不出执行者；改成退回用领任务时记下的执行端来判断",
    items: items10013.map(({ origin: _o, ...x }) => (/原为推断/.test(x.source.ref || "") ? { ...x, source: { kind: "inferred" } } : x)),
    plain: null, no_explain: null, cost: { size: "约半天", hard: [] }, worth: "高",
    ...o,
  },
});
const cardHTML = (c: Record<string, unknown>) => G.sgCardHTML({ t: { ref: "gix#10013", title: "交叉审核认不出执行者", type: "bug" } }, c, "start");

describe("开始门卡 / 立项卡", () => {
  it("每条只出现一次；要你拍板的在前、醒目，有出处的收成一行", () => {
    const h = cardHTML(card10013());
    for (const it of items10013) expect(count(h, it.text), it.id).toBe(1);
    const dec = between(h, '<section class="card sg-blk sg-dec"', "</section>");
    // 第三轮 S1-b：按「是什么」分三组
    for (const x of ["要你定的 · 2 件", "怎么验收 · 3 项", "智能体替你定了 1 件"]) expect(dec).toContain(x);
    expect(dec).toContain("推断 · 请确认");
    expect(dec).toContain("智能体定的 · 可推翻");
    const fold = between(h, '<details class="card sg-blk sg-srcd sg-fold"', "</details>");
    expect(fold).toContain("有出处的 3 条");
    expect(h.indexOf("sg-what")).toBeLessThan(h.indexOf("sg-dec"));
    expect(h.indexOf("sg-dec")).toBeLessThan(h.indexOf("sg-srcd"));
  });

  it("带图：图直接嵌在三句人话下面（不是外链）；没图有理由：显示理由", () => {
    const h = cardHTML({ ...card10013({ plain }), explain_url: "http://127.0.0.1:7331/explain/gix/10014/v5" });
    const what = between(h, '<section class="card sg-blk sg-what"', "</section>");
    expect(what).toContain(esc(plain.problem));
    expect(what).toContain('data-src="/explain/gix/10014/v5?view=full"');
    expect(what.indexOf(esc(plain.change))).toBeLessThan(what.indexOf("xslot"));
    expect(h).not.toContain("↗");
    const n = cardHTML(card10013({ no_explain: "只改一处文案，没有先后环节" }));
    expect(between(n, '<section class="card sg-blk sg-what"', "</section>")).toContain("智能体判断不需要图解：只改一处文案，没有先后环节");
    // 立项卡走同一个组件
    const ih = G.sgCardHTML({ t: null }, { ...card10013({ no_explain: "单点" }), code: "K-40", type: "intake", payload: { draft: { kind: "defect", title: "x" } } }, "intake");
    expect(ih).toContain("智能体判断不需要图解：单点");
  });

  it("点「要图」：变成退回重写，理由预填「【要图】请补一张图解」，等你确认（不直接提交）", () => {
    const c = card10013();
    const st = G.sgSt(c);
    expect(cardHTML(c)).toContain('data-sg="xwant" data-c="K-26"');
    // 和点击处理一样地设置状态（12-start-gate.js 的 xwant 分支）
    st.dec = "back"; st.sheet = "back"; st.why = `${G.SG_XW}：`;
    const h = cardHTML(c);
    expect(h).toContain("退回重写");
    expect(h).toContain("【要图】请补一张图解：");
    expect(h).toContain('data-sg="submit"');
  });

  it("三句人话的「打算怎么改」跟着方向：没选注明等你定，选了换成那个选项的一句话（审核 RV-4cf76af5 第 4 条）", () => {
    const q = { id: "dir", text: "图放哪？", options: [{ id: "A", label: "放上面", line: "图放在三句下面", verify: "x" }, { id: "B", label: "放下面", verify: "y" }] };
    const c = { ...card10013({ plain }), code: "K-77", questions: [q] };
    const what = (h: string) => between(h, '<section class="card sg-blk sg-what"', "</section>");
    expect(what(cardHTML(c))).toContain(`${esc(plain.change)}（从哪个方向做，等你在下面定）`);
    G.sgSt(c).ans.dir = "A";
    expect(what(cardHTML(c))).toContain("<dd>图放在三句下面</dd>");
    G.sgSt(c).ans.dir = "B";
    // 选项没写一句话：用选项自己的做法（和会怎样），不和原句拼在一起
    expect(what(cardHTML(c))).toContain("<dd>放下面</dd>");
    expect(what(cardHTML(c))).not.toContain(esc(plain.change));
  });

  it("两道方向题：选了的按题拼起来，还有没选的注明等你定；选项的一句话是空白时走缺省（审核 RV-1a34f120 第 3、4 条）", () => {
    const q1 = { id: "q1", text: "图放哪？", options: [{ id: "A", label: "图放上面", line: "   ", effect: "先看图", verify: "x" }, { id: "B", label: "图放下面", verify: "y" }] };
    const q2 = { id: "q2", text: "详情默认展开吗？", options: [{ id: "A", label: "默认收起", line: "详情默认收起", verify: "x" }, { id: "B", label: "默认展开", verify: "y" }] };
    const c = { ...card10013({ plain }), code: "K-78", questions: [q1, q2] };
    const what = (h: string) => between(h, '<section class="card sg-blk sg-what"', "</section>");
    G.sgSt(c).ans.q1 = "A";
    expect(what(cardHTML(c))).toContain("<dd>图放上面：先看图（还有方向题，等你在下面定）</dd>");
    G.sgSt(c).ans.q2 = "A";
    expect(what(cardHTML(c))).toContain("<dd>图放上面：先看图；详情默认收起</dd>");
  });

  it("开工约定页：选过方向就按所选方向显示「打算怎么改」（三句本身原样存）", () => {
    const h = G.sgContractHTML(task10013({ plain, direction: [{ q: "dir", text: "图放哪？", option: "B", label: "放下面", verify: "y", check: null, change: "图放在要你拍板的下面" }] }));
    const what = between(h, '<section class="card sg-blk sg-what"', "</section>");
    expect(what).toContain("<dd>图放在要你拍板的下面</dd>");
    expect(what).not.toContain(esc(plain.change));
  });

  it("要图追问的预填文字：任务图解 / 方案图解", () => {
    expect(G.sgWantText("intent", false)).toBe("【要图】请补一张图解（任务图解）");
    expect(G.sgWantText("plan", true)).toBe("【要图】请补一张图解（方案图解，画在任务图解的同一副骨架上）：现在这张没讲清，请重画");
  });
});

describe("放行门图解位置", () => {
  const t = (x: Record<string, unknown>) => ({ key: "gix-10014", planVer: 7, x: { version: "v7", audit: null, ...x } });
  it("没图写了理由：显示「智能体判断不需要图解：理由」，并有「要图 / 看不懂」（追问锚在这一版方案）", () => {
    const h = R.rgExplainHTML(t({ file: null, noExplain: "只改接入文档的一节" }));
    expect(h).toContain("智能体判断不需要图解：只改接入文档的一节");
    expect(h).toContain('data-sg="xq" data-k="gix-10014" data-anchor="plan:7"');
    expect(h).toContain("看不懂？追问");
  });
  it("没图也没理由：照实说；有图：嵌着显示，同样有「要图 / 看不懂」", () => {
    expect(R.rgExplainHTML(t({ file: null }))).toContain("这一版方案没有附图解文件，智能体也没写为什么不画");
    const h = R.rgExplainHTML(t({ file: "gix/10014/v7" }));
    expect(h).toContain('data-src="/explain/gix/10014/v7?view=full"');
    expect(h).toContain('data-anchor="plan:7"');
  });
});
