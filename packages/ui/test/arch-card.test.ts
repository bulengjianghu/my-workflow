import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 融合 W4 G10「等你」的「说明书」组（14-board.js）：服务端 waiting_list 里的 arch 组排在开始门之后；
 * 卡面照方向题格式（情境 → 各选项做法 / 会怎样 / 代价 / 怎么验 → 选错代价 → 建议不预选）；人选一个选项提交 card_decide answers.q；
 * #/waiting?arch=<架构台项目> 只看这个项目的。
 */
const item = (o: Record<string, unknown>) => ({ readonly: false, dev: false, waited_minutes: 10, project: "gix3", task: null, card: null, ...o });
const W = {
  total: 3, unit: "件",
  groups: [
    { id: "release", label: "放行门", note: null, count: 0, items: [] },
    { id: "start", label: "开始门", note: null, count: 1, items: [item({ id: "in-K-4", group: "start", kind: "intake", pill: "立项卡", act: "看立项", title: "K-4 首帧", sub: "线索 L-1", card: "K-4" })] },
    { id: "arch", label: "说明书", note: "架构台发来的", count: 2, items: [
      item({ id: "ar-K-7", group: "arch", kind: "arch", pill: "说明书 · 规矩改动审批", act: "去决定", title: "K-7 规矩改动审批 · 门读证据", sub: "由 gix3#10031 引起 · 1 个人拥有的文件 · 情境", card: "K-7", arch: "gix3" }),
      item({ id: "ar-K-9", group: "arch", kind: "arch", pill: "说明书 · 架构议题", act: "去决定", title: "K-9 架构议题", sub: "x", card: "K-9", arch: "other" }),
    ] },
    { id: "self", label: "智能体自建", note: null, count: 0, items: [] },
    { id: "chat", label: "停在对话里等你", note: "只读", count: 0, items: [] },
  ],
};
const K7 = {
  code: "K-7", project: "gix3", type: "arch", title: "规矩改动审批 · 门读证据",
  questions: [{
    id: "q", text: "这条规矩改动，批不批？", situation: "现在的分层规定「核心」只能依赖「领域」。",
    options: [
      { id: "agree", label: "同意", effect: "执行机登记并提交", cons: "按新规矩判", verify: "提交说明有 GIX-Card" },
      { id: "disagree", label: "不同意", effect: "不执行命令", cons: "改动不生效", verify: "核对里仍待确认" },
    ],
    suggestion: { option: "agree", reason: "证据是只读的" }, wrong_cost: "改错了约半天能改回",
  }],
  arch: { type: "rule_change", task: "gix3#10031", files: [{ path: "intent/strata.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+<b>\n" }], effects: { text: "少 2 处违规", newViolations: 0, resolvedViolations: 2 }, after: ["own"], deeplink: "http://localhost:5720/#/p/gix3/t/x", from: "agent:arch-desk", exec: null },
};

function load(qs = "") {
  const deferred: unknown[] = [];
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const stub: Record<string, unknown> = {
    document: { head: { insertAdjacentHTML() {} }, querySelectorAll: () => [], addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f) },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    waitTxt: (m: number) => `${m} 分钟`,
    tyTag: () => "",
    loadAll: () => Promise.resolve(),
    api: () => new Promise(() => {}),
    render: () => "r",
    renderWaiting: () => "base",
    reload: () => {
      stub.__reloads = Number(stub.__reloads ?? 0) + 1;
      return Promise.resolve();
    },
    LV: { waiting: W, loaded: true },
    S: { polDone: {}, answers: {}, tasks: [], startCards: [], backCards: [], askList: [], archCards: [K7], handled: [], pol: { "in-K-4": { id: "in-K-4", code: "K-4", kind: "intake" } } },
    T: () => null,
    lvRefKey: (ref: string) => ref.replace("#", "-"),
    URLSearchParams,
    CUR: { page: "waiting", parts: ["waiting"], qs: new URLSearchParams(qs) },
    TQ: "",
    AN: {},
    UI: { sheet: false },
    cardHead: (_x: unknown, title: string, meta: string) => `<div class="cardhead">${title}<span>${meta}</span></div>`,
    abar: (_x: unknown, _l: string, btns: string) => `<div class="abar">${btns}</div>`,
    hintLine: (id: string) => ((stub.AN as Record<string, { hint?: string }>)[id]?.hint ? `<p class="hintline">${(stub.AN as Record<string, { hint: string }>)[id].hint}</p>` : ""),
    waitingPage: (_id: string, html: string) => html,
    nextAfter: () => null,
    go: () => {},
    deferCard: (code: string, project: string, body: unknown, text: string, apply: () => void) => {
      deferred.push({ code, project, body, text });
      apply();
      return true;
    },
    emptyHTML: () => "",
    isMobile: () => false,
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "14-board.js"), "utf8")}\n;globalThis.__X={queue,qcounts,queueHTML,railHTML,renderWaiting,archCard,archSubmit};`, ctx);
  const click = (ds: Record<string, string>) => {
    const el = { dataset: ds, closest: () => el };
    for (const f of listeners.click ?? []) f({ target: el, preventDefault() {} });
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { X: (ctx as any).__X, S: stub.S as any, AN: stub.AN as any, deferred, click, CUR: stub.CUR as any, reloads: () => Number(stub.__reloads ?? 0) };
}

describe("等你 · 说明书组", () => {
  it("联调 64 收尾复走 G-9：这一页里刚同意过的卡（polDone）不再列出；执行机落盘失败、服务端那一件变成「落盘失败」时重新列出", () => {
    const { X, S } = load();
    S.polDone["ar-K-7"] = { d: "agree" };
    expect(X.queue().map((x: { id: string }) => x.id)).toEqual(["in-K-4", "ar-K-9"]);
    const k7 = W.groups[2]!.items[0] as Record<string, unknown>;
    const pill = k7.pill;
    k7.pill = "说明书 · 落盘失败";
    k7.act = "再执行一次";
    try {
      expect(X.queue().map((x: { id: string }) => x.id)).toEqual(["in-K-4", "ar-K-7", "ar-K-9"]);
      expect(S.polDone["ar-K-7"]).toBeUndefined();
    } finally {
      k7.pill = pill;
      k7.act = "去决定";
    }
  });
  it("排在开始门之后、智能体自建之前；计数进总数；侧栏是「书」", () => {
    const { X } = load();
    expect(X.queue().map((x: { id: string }) => x.id)).toEqual(["in-K-4", "ar-K-7", "ar-K-9"]);
    expect(X.qcounts()).toMatchObject({ all: 3, start: 1, arch: 2 });
    const h = X.queueHTML(null);
    expect(h).toContain("3 件等你 · 开始门 1 · 说明书 2");
    expect(h.indexOf("开始门 · 1 件")).toBeLessThan(h.indexOf("说明书 · 2 件"));
    expect(h).toContain('href="#/waiting/ar-K-7"');
    expect(h).toContain(">去决定</span>");
    expect(X.railHTML(null)).toContain("<b>书</b>");
  });

  it("#/waiting?arch=gix3：只看这个架构台项目的，给「看全部」", () => {
    const { X } = load("arch=gix3");
    const h = X.queueHTML(null);
    expect(h).toContain("只看架构台项目 gix3：1 件等你 · 说明书 1");
    expect(h).toContain('<a href="#/waiting">看全部 3 件</a>');
    expect(h).toContain("ar-K-7");
    expect(h).not.toContain("ar-K-9");
    expect(h).not.toContain("in-K-4");
  });

  it("卡面：情境、人拥有的文件与 diff（转义）、改了以后、各选项（会怎样 / 代价 / 怎么验）、选错代价、建议不预选、在架构台里看", () => {
    const { X } = load();
    const x = X.queue().find((i: { id: string }) => i.id === "ar-K-7");
    const h = X.archCard(x);
    expect(h).toContain("现在的分层规定「核心」只能依赖「领域」。");
    expect(h).toContain("intent/strata.yaml");
    expect(h).toContain("+&lt;b&gt;");
    expect(h).toContain("少 2 处违规");
    for (const k of ["会怎样", "代价", "怎么验"]) expect(h).toContain(`<small>${k}</small>`);
    expect(h).toContain("改错了约半天能改回");
    expect(h).toContain("建议：同意——证据是只读的（不预选，你来选）");
    expect(h).not.toMatch(/class="opt on"/);
    expect(h).toContain('href="http://localhost:5720/#/p/gix3/t/x"');
    expect(h).toContain("由 gix3#10031 引起");
    expect(h).toContain("提交说明带 K-7");
  });

  it("没选就提交 → 提示先选；选了「同意」+ 补一句 → card_decide answers.q、text，卡离开队列", () => {
    const { X, AN, deferred, click } = load();
    X.archSubmit("ar-K-7");
    expect(AN["ar-K-7"].hint).toBe("先选一个选项");
    expect(deferred).toHaveLength(0);
    click({ ar: "pick", id: "ar-K-7", v: "agree" });
    expect(AN["ar-K-7"].pick).toBe("agree");
    expect(X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-7"))).toMatch(/class="opt on" data-ar="pick" data-id="ar-K-7" data-v="agree"/);
    AN["ar-K-7"].note = "同意，挪到核心层";
    click({ ar: "submit", id: "ar-K-7" });
    expect(deferred).toEqual([{ code: "K-7", project: "gix3", body: { decision: "confirm", answers: { q: "agree" }, text: "同意，挪到核心层" }, text: "已决定：规矩改动审批 · 门读证据 → 同意" }]);
  });

  it("落盘结果：成功显示分支与提交，失败显示「落盘失败」", () => {
    const { X, S } = load();
    S.archCards[0].arch.exec = { ok: true, branch: "fusion/main", commit: "abcdef0123456789" };
    expect(X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-7"))).toContain("已落盘：fusion/main @ abcdef01");
    S.archCards[0].arch.exec = { ok: false, failed: "落盘失败：卡外还有未确认的改动：rules.yaml" };
    expect(X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-7"))).toContain("落盘失败：卡外还有未确认的改动：rules.yaml");
  });
});

describe("57 号 C-1 / C-2：描述复核与执行机算的 diff", () => {
  it("after 含 review：写「把这些模块的描述记成已复核」并列模块；没附 diff 时显示执行机算的那份，算不出写原因", () => {
    const { X, S } = load();
    const a = S.archCards[0].arch;
    a.after = ["review"];
    a.modules = ["core.gate", "core.cache"];
    a.files = [{ path: "intent/strata.yaml", change: "modified", diff: null, runner_diff: "@@ -1 +1 @@\n-a\n+<c>\n" }, { path: "rules.yaml", change: "modified", diff: null, runner_diff: null, runner_diff_error: "没有 ARCH_DESK" }];
    const h = X.archCard(X.queue().find((i: { id: string }) => i.id === "ar-K-7"));
    expect(h).toContain("把这些模块的描述记成已复核");
    expect(h).toContain("要复核的模块（2）");
    expect(h).toContain("core.gate、core.cache");
    expect(h).toContain("执行机在描述仓库里算的改动");
    expect(h).toContain("+&lt;c&gt;");
    expect(h).toContain("没附 diff，执行机也没算出来：没有 ARCH_DESK");
  });
});

describe("联调 54 G-3：直达的卡不在本地缓存里时先拉一次", () => {
  it("#/waiting/st-K-99 不在队列里 → 先显示「在读」并拉一次；同一张再画不重复拉，交给原来的页（「已经处理了」）", async () => {
    const { X, CUR, reloads } = load();
    CUR.parts = ["waiting", "st-K-99"];
    expect(X.renderWaiting()).toContain("在读这件事");
    await Promise.resolve();
    await Promise.resolve();
    expect(reloads()).toBe(1);
    expect(X.renderWaiting()).toBe("base");
    expect(reloads()).toBe(1);
  });
  it("在队列里的卡不拉；界面上刚处理掉的（polDone）不拉", async () => {
    const { X, CUR, S, reloads } = load();
    CUR.parts = ["waiting", "ar-K-7"];
    expect(X.renderWaiting()).toContain("K-7");
    S.polDone["in-K-5"] = true;
    CUR.parts = ["waiting", "in-K-5"];
    expect(X.renderWaiting()).toBe("base");
    await Promise.resolve();
    expect(reloads()).toBe(0);
  });
});
