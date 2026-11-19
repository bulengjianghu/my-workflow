import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 放行门第 17 版（落地文档 P3；取代 release-gate.test.ts / release-gate-v3.test.ts）：
 * 结论、事实、按钮、手机底栏、任务列表的门都只读服务端 release_state；首层顺序 当初要做的 → 改完会怎样 → 方案图解 → 对照 → 证据；
 * 对照卡写到能决定（影响三项、打回代价、核实），打回这处 / 整单打回就地确认、能撤销；没有「认可」。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const X: any = (() => {
  const drawers: string[] = [];
  const stub = {
    document: { head: { insertAdjacentHTML() {} }, addEventListener() {} },
    window: { mountFrames() {} },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    cutT: (s: string, n: number) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s)),
    qBtn: (_t: unknown, a: string, l?: string) => `<button class=qbtn data-anchor="${a}">${l ?? "追问"}</button>`,
    qThread: () => "",
    UI: { rvOpen: {}, chg: {}, showFailed: {} },
    mergeBtnLabel: () => "去 GitLab 合入",
    askOpen: () => null,
    extA: (l: string, u?: string) => `<a href="${u ?? ""}">${l}</a>`,
    openDrawer: (h: string) => drawers.push(h),
    ICON: { x: "×" },
    tyTag: () => "",
    nextAfter: () => null,
    processHTML: () => "<section id=process></section>",
    xslot: () => "<iframe class=xframe></iframe>",
    checksHTML: () => "",
    ckRow: () => "",
    removedRows: () => "",
    checkCount: () => ({ ok: 1, n: 1, fail: 0 }),
    lvPlain: (s: string) => s,
    LV_REJ: { direction: "方向不对", unclear: "看不懂", evidence: "证据不足", other: "其他" },
    gate: (t: { _g?: unknown }) => t._g || { k: "none" },
    drawers,
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(
    `${readFileSync(path.join(SRC_DIR, "10-map.js"), "utf8")}\n${readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8")}\n;globalThis.__X={lvGate,lvCheck,rgVerdict,rgFacts,rgActions,rgTopHTML,rgTaskHTML,rgRailHTML,rgCardHTML,rgEvidenceHTML,releaseGateHTML,mbarHTML,rgOpenContract,rgOpenRuns,rgOpenRevert,rgSkeletonHTML,rgRegressHTML,rgReviewHTML,RG,drawers};`,
    ctx,
  );
  return (ctx as { __X: unknown }).__X;
})();

const card = (o: Record<string, unknown> = {}) => ({
  id: "d1", type: "agent", group: "dev", what: "立项卡指向已有任务时也会并入", agreed: "不改立项流程", actual: "指向已有任务时线索并进那个任务", why: "不改仍报假成功", impact: null,
  reach: "被选中的在做任务", worst: "并错任务", fallback: "没有自动兜底", back_cost: "打回这处约 30 分钟，其余改动不受影响", verify: { claim: "选已有任务 → 并入", refs: ["check:C1"] }, asked: null,
  anchor: "merge-into", gix: [], explained: true, verified: { state: "verified", text: "验「选已有任务 → 并入」：这一版 52ef697 通过（C1）", checks: ["C1"] }, back: null, ...o,
});
const brief = (cards: unknown[] = [card()]) => ({
  outcome: { text: "立项卡指向已有任务时线索会并进去", source: "outcome", trimmed: false },
  format: { ok: true, missing: [], auto: 0 },
  trust: { checks: { passed: 1, total: 1 }, review: { rounds: 1, findings: 2, open: 0, fixed: 2, wont_fix: 0, out_of_scope: 0, risk: null } },
  attention: { cards, wording: [], base: { intent_from: 1, intent_to: 1 } },
  areas: [], hard: [], regressions: [],
});
const rs = (o: Record<string, unknown> = {}) => ({
  k: "ok", main: "可以合", sub: "有 1 处和约定不一样（没回开始门问你）", notes: ["有 1 处和约定不一样（没回开始门问你）"], can_merge: true, dev: true,
  deviations: { n: 1, unverified: 0, authorized: 0, decided: 0 }, human: { needed: true, text: "看 1 处", act: "merge" }, blocker: null,
  facts: { checks: { passed: 1, total: 1, commit: "52ef697", on_head: true, text: "检查 1/1 · 验的是这一版 52ef697", tone: "ok" }, review: { text: "换模型审过 · 2 条都有结论", tone: "ok", state: "done" }, merge: { text: "与 main 无冲突", tone: "ok" } },
  merged: null, line: "可以合 · 有 1 处和约定不一样（没回开始门问你）", waiting: true, rejects: { whole: null, parts: [] }, ...o,
});
const contract = { status: "unreviewed", goal_line: "把线索到任务这条路上的断点补上", from: "intent", version: 1, at: "2026-11-18T02:00:00Z", items: [{ id: "s1", part: "goal", text: "把线索到任务这条路上的断点补上", origin: "agent" }, { id: "s2", part: "done", text: "两人同时立项只建一个任务", origin: "agent" }] };
const task = (r = rs(), b = brief()) => ({ key: "gix-10011", ref: "gix#10011", repo: "gix", code: "10011", title: "线索入口", mr: "!10007", x: { file: "gix/10011/v3", version: 3 }, checks: [{ id: "C1", kind: "并入", headRun: { status: "pass" } }], comments: [], _v: { brief: b, release_state: r, start_contract: contract, run_scopes: [] } });

describe("结论和按钮只读服务端 release_state", () => {
  it("有偏离仍是「可以合」，琥珀色和「和约定一致」分开；没有认可按钮；追问、整单打回、去合入都在首层", () => {
    const t = task();
    expect(X.rgVerdict(t._v.release_state)).toBe('<span class="rgv okdev">可以合</span><span class="rgsub">· 有 1 处和约定不一样（没回开始门问你）</span>');
    expect(X.rgVerdict(rs({ dev: false, sub: "和约定一致" }))).toContain('class="rgv ok"');
    const a = X.rgActions(t, t._v.release_state);
    expect(a).toContain("看不懂？追问");
    expect(a).toContain('data-act="rg-rejall"');
    expect(a).toContain("去 GitLab 合入");
    const all = X.releaseGateHTML(t);
    expect(all).not.toMatch(/认可/);
  });
  it("顶部条三件事实 + 偏离数都来自 facts；检查没过的事实能点", () => {
    const f = X.rgFacts(task(), rs()).join("");
    expect(f).toContain("检查 1/1 · 验的是这一版 52ef697");
    expect(f).toContain("换模型审过 · 2 条都有结论");
    expect(f).toContain("与 main 无冲突");
    expect(f).toContain("和约定不一样 1 处 · 去看 ›");
  });
  it("不能合：写清谁在处理、你现在要不要做什么；已整单打回给撤销；已合入写合入前检查和偏离数、回退入口", () => {
    const blocked = rs({ k: "blocked", main: "不能合", sub: "和 main 冲突 1 个文件，codex 在同步，你现在不用做什么", can_merge: false, blocker: { kind: "conflict", text: "x", who: "agent" }, human: { needed: false, text: "你现在不用做什么", act: null } });
    const top = X.rgTopHTML(task(blocked));
    expect(top).toContain("不能合");
    expect(top).toContain("你现在不用做什么");
    expect(top).not.toContain("去 GitLab 合入");
    const rej = rs({ k: "rejected", main: "已整单打回", sub: "本轮结束，任务回到执行中", rejects: { whole: { id: "r1" }, parts: [] } });
    expect(X.rgActions(task(rej), rej)).toContain('data-act="rg-undo" data-key="gix-10011" data-id="r1"');
    const merged = rs({ k: "merged", main: "已合入", merged: { checks_text: "合入前检查 7/7，验的是 52ef697", deviations_text: "合入时有 1 处和约定不一样", revert: { mr_iid: 10007, commit: "m1" } } });
    const mf = X.rgFacts(task(merged), merged).join("");
    expect(mf).toContain("合入前检查 7/7，验的是 52ef697");
    expect(mf).toContain("合入时有 1 处和约定不一样");
    expect(X.rgActions(task(merged), merged)).toContain('data-act="rg-revert"');
  });
  it("lvGate（任务列表、等你、角标用的门）只映射 release_state，不另算结论", () => {
    expect(X.lvGate({ gate: { state: "pass" }, release_state: rs() }, [], [], "me")).toMatchObject({ k: "green", dev: true });
    // 门是绿的，但人打回了一处：服务端说不能合，列表也不能是绿的
    expect(X.lvGate({ gate: { state: "pass" }, release_state: rs({ k: "back", main: "不能合", sub: "等撤出" }) }, [], [], "me")).toMatchObject({ k: "red", r: "yours" });
    expect(X.lvGate({ gate: { state: "fail", missing: [] }, release_state: rs({ k: "blocked", blocker: { kind: "running", text: "这一版 x 的检查还在跑", who: "gix" } }) }, [], [], "me").k).toBe("re");
    expect(X.lvGate({ gate: { state: "pass" } }, [], [], "me").k).toBe("none");
  });
  it("手机底栏：结论一句能点到对照，和顶部同一份", () => {
    const m = X.mbarHTML(task());
    expect(m).toContain('data-act="rg-rail"');
    expect(m).toContain("可以合 · 有 1 处和约定不一样（没回开始门问你）");
  });
});

describe("首层顺序与两栏", () => {
  it("当初要做的（一句话 + 来历 + 完整任务理解入口；没人确认过时把验收一并摆出）→ 改完会怎样 → 对照 → 方案图解 → 证据", () => {
    const h = X.releaseGateHTML(task());
    const at = (s: string) => h.indexOf(s);
    expect(at("当初要做的")).toBeGreaterThan(0);
    expect(at("当初要做的")).toBeLessThan(at("改完会怎样"));
    // 源码里左栏（任务、方案图解）在前、右栏对照在后；窄屏按 CSS order 排成 任务、对照、图（见下一条）
    expect(at("改完会怎样")).toBeLessThan(at("方案图解"));
    expect(at("方案图解")).toBeLessThan(at("和开始时定的对照"));
    expect(at("和开始时定的对照")).toBeLessThan(at("能信吗 · 证据是 GIX 自己去取的"));
    expect(h).toContain("开工时智能体的理解，你没确认过");
    expect(h).toContain("看开工时的完整任务理解 ›");
    expect(h).toContain("两人同时立项只建一个任务");
    X.rgOpenContract(task());
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("怎么定下来的");
    expect(d).toContain("开工时智能体的理解 · 你没确认过");
  });
  it("没有合入请求（R6）：只显示当初要做的、现在进行到哪，不出空的图解和对照", () => {
    const h = X.releaseGateHTML(task(rs({ k: "none", main: "还没到合入", sub: "现在：复现完成", notes: [] })));
    expect(h).toContain("现在进行到哪");
    expect(h).toContain("现在：复现完成");
    expect(h).not.toContain("和开始时定的对照");
    expect(h).not.toContain("方案图解");
  });
  it("样式：宽屏两栏（任务、图在左，对照在右）；窄屏和抽屉打开时一列，顺序任务、对照、图", () => {
    const css = readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8");
    expect(css).toContain(".rgl1{display:grid;grid-template-columns:minmax(0,1fr) 360px");
    expect(css).toContain(".dr-open .rgleft{display:contents} .dr-open .rgtask{order:1} .dr-open .rgrail{order:2");
    expect(css).toContain("@media (max-width:1100px){.rgl1{display:flex;flex-direction:column}.rgleft{display:contents}.rgtask{order:1}.rgl1>.rgrail{order:2");
    const h = X.releaseGateHTML(task());
    expect(h.indexOf('class="rgleft"')).toBeLessThan(h.indexOf('id="rgrail"'));
  });
});

describe("对照卡：写到能决定；打回这处 / 撤销", () => {
  it("没回开始门问你：约定、实际、为什么、影响（会波及 / 最坏 / 兜底）、打回代价、核实；追问和打回这处在卡上", () => {
    const h = X.rgCardHTML(task(), card(), 0, 1);
    for (const s of ["没回开始门问你", "约定", "不改立项流程", "实际", "为什么", "会波及：", "最坏：", "兜底：", "打回代价", "打回这处约 30 分钟", "核实", "这一版 52ef697 通过", "⌖ 在图上看", 'data-anchor="deviation:d1"', "打回这处…"]) expect(h).toContain(s);
  });
  it("点打回这处：就地确认，写清后果；已打回：显示后果和撤销", () => {
    X.RG.back["gix-10011"] = "d1";
    const c = X.rgCardHTML(task(), card(), 0, 1);
    expect(c).toContain("确认打回这处");
    expect(c).toContain("打回这处约 30 分钟，其余改动不受影响。其余改动不动；撤出之前不能合；之后能撤销。");
    X.RG.back["gix-10011"] = null;
    const done = X.rgCardHTML(task(), card({ back: { id: "r9", state: "open", consequence: "打回这处约 30 分钟" } }), 0, 1);
    expect(done).toContain("已打回这处：打回这处约 30 分钟 · 撤出之前不能合");
    expect(done).toContain('data-act="rg-undo" data-key="gix-10011" data-id="r9"');
  });
  it("授权过的一句话带过；智能体自己定的单列「知会，可推翻」；没验过的核实如实写", () => {
    const b = brief([card({ id: "d1", group: "authorized", asked: "K-3", what: "验收 20 秒改 15 秒" }), card({ id: "d2", group: "decided", what: "同义词表改成项目可配" }), card({ id: "d3", verified: { state: "unverified", text: "验「x」：这一版 7a1c2e0 还没有验证记录（C1）" } })]);
    const r = X.rgRailHTML(task(rs(), b), b);
    // P2：改过 N 次，你已授权（一句话带过，卡号点回那次授权）
    expect(r).toContain("改过 1 次，你已授权：验收 20 秒改 15 秒");
    expect(r).toContain('href="#/back/gix-10011/K-3"');
    expect(r).toContain("智能体自己定的 · 1 处");
    expect(r).toContain("推翻…");
    expect(r).toContain("这一版 7a1c2e0 还没有验证记录");
    expect(r).toContain("和约定不一样 · 1 处");
  });
});

describe("证据通栏、运行固化、回退", () => {
  it("证据：检查验的哪一版、缺项原因、偏离那处这一版验没验、审核摘要、撤回", () => {
    const t = task();
    t.checks = [{ id: "C2", kind: "旧线索补扫", headRun: { status: "none", reason_text: "那次运行时还没有这一项" } }] as never;
    (t._v as Record<string, unknown>).run_scopes = [{ commit: "52ef6970", run: "流水线 #8812", started_at: "2026-11-18T07:26:00Z", checks: [{ code: "C1", name: "并入", how: "GitLab 自动测试报告（GIX 自己取）" }], results: [{ code: "C1", outcome: "pass" }], later: [{ code: "C2", text: "那次运行时还没有这一项" }] }];
    const e = X.rgEvidenceHTML(t, t._v.brief);
    expect(e).toContain("检查 1/1 · 验的是这一版 52ef697");
    expect(e).toContain("C2「旧线索补扫」：那次运行时还没有这一项");
    expect(e).toContain("偏离那处");
    expect(e).toContain("换模型审过 · 2 条都有结论");
    expect(e).toContain("按运行看（1 次）");
    X.rgOpenRuns(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("流水线 #8812");
    expect(d).toContain("当时要验 1 项");
    expect(d).toContain("C2");
    expect(d).toContain("那次运行时还没有这一项");
  });
  it("回退抽屉：不写「认可」，写合入时有 N 处和约定不一样", () => {
    const t = { ...task(), forge: "local", merged: { at: "11-19 01:00", commit: "7f7c5881", target: "main" } };
    X.rgOpenRevert(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("git revert -m 1 7f7c5881");
    expect(d).toContain("合入时有 1 处和开工约定不一样");
    expect(d).not.toContain("认可");
  });
  it("骨架照旧：顶部条、对照占位，不含「等你」", () => {
    const h = X.rgSkeletonHTML("gix-10012");
    expect(h).toContain("rgstrip");
    expect(h).not.toContain("等你");
  });
  it("lvCheck：这一版缺结果按服务端给的原因写", () => {
    const c = X.lvCheck({ code: "C2", name: "补扫", category: "manual", when: "pre_merge", source: "agent", state: "missing", reason: "", evidence_ids: [], head_run: { commit: "3".repeat(40), status: "none", reason: "not_in_run", reason_text: "那次运行时还没有这一项" }, runs: [] }, [], false);
    expect(c.why).toBe("当前提交 3333333 那次运行时还没有这一项");
  });
});
