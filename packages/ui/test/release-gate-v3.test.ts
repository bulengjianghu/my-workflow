import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 放行门 v3（11-19 走查 + 原型定稿验收项）：L-40 冲突 / 目标分支前进、第 16 条退化提示只出现一次、第 17 条已合入、
 * 检查结果绑运行记录、回归贯穿各层。10-map.js 与 10-x-release.js 放进同一个 vm 沙箱，桩掉其他脚本的小工具。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const X: any = (() => {
  const drawers: string[] = [];
  const stub = {
    document: { head: { insertAdjacentHTML() {} }, addEventListener() {} },
    window: { mountFrames() {} },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    cutT: (s: string, n: number) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s)),
    qBtn: () => "<button class=qbtn>追问</button>",
    qThread: () => "",
    UI: { rvOpen: {}, chg: {}, showFailed: {} },
    mergeBtnLabel: () => "合入",
    askOpen: () => null,
    extA: (l: string, u?: string) => `<a href="${u ?? ""}">${l}</a>`,
    openDrawer: (h: string) => drawers.push(h),
    ICON: { x: "×" },
    gate: (t: { _g?: unknown }) => t._g || { k: "none" },
    drawers,
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(
    `${readFileSync(path.join(SRC_DIR, "10-map.js"), "utf8")}\n${readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8")}\n;globalThis.__X={lvGate,rgVerdict,rgFacts,rgActions,rgMergeFact,rgOpenConflict,rgRailHTML,rgOutcomeHTML,rgFormatHTML,rgOpenRevert,rgSkeletonHTML,rgRegressHTML,rgOpenRegDiff,rgReviewHTML,rgHeadGap,lvCheck,RG,drawers};`,
    ctx,
  );
  return (ctx as { __X: unknown }).__X;
})();

const trust = (o: Record<string, unknown> = {}) => ({
  checks: { passed: 3, total: 3, on_head: false, head: "20575b7a" },
  review: { rounds: 1, findings: 0, open: 0, fixed: 0, wont_fix: 0, out_of_scope: 0, risk: null },
  self_reported: [], test_changed: [], questions_open: 0, ...o,
});
const brief = (o: Record<string, unknown> = {}) => ({
  outcome: { text: "x", source: "outcome", trimmed: false },
  trust: trust(),
  attention: { cards: [{ id: "d1", type: "agent", what: "自建不硬拦", agreed: "a", actual: "b", why: "c", impact: "d", anchor: "s", gix: [], explained: true }], wording: [], base: { intent_from: 1, intent_to: 2 } },
  areas: [],
  hard: [],
  ...o,
});

describe("L-40：冲突与目标分支前进", () => {
  const conflictGate = {
    state: "fail",
    missing: [{ kind: "merge", ref: "和 main 冲突", state: "conflict", reason: "和目标分支 main 有冲突：docs/决策.md", hint: "先同步目标分支", who: "agent" }],
    merge_check: { state: "conflict", target_branch: "main", target_sha: "a".repeat(40), files: ["docs/决策.md"] },
  };

  it("lvGate：冲突 → red + conflict（分支、文件、判门时目标分支头）；缺项按「和目标分支冲突」列出", () => {
    const g = X.lvGate({ gate: conflictGate, attention: [] }, [], [], "me");
    expect(g).toMatchObject({ k: "red", r: "conflict", conflict: { branch: "main", files: ["docs/决策.md"], at: "aaaaaaa" } });
    expect(g.m[0]).toMatchObject({ k: "merge", lab: "和目标分支冲突", who: "agent" });
  });

  it("顶部条：「不能合 · 和 main 有冲突 · 已通知执行端同步，你现在不用做什么」；冲突事实点开证据抽屉；不出催办按钮；待认可项照样在右栏", () => {
    const g = X.lvGate({ gate: conflictGate, attention: [] }, [], [], "me");
    const v = X.rgVerdict(g);
    expect(v).toContain("不能合");
    expect(v).toContain("和 main 有冲突 · 已通知执行端同步，你现在不用做什么");
    const t = { key: "gix-10012", _g: g, _v: { brief: brief() }, mr: "!10008", commit: "20575b7" };
    const f = X.rgFacts(t, brief(), g).join("");
    expect(f).toContain('data-act="rg-conflict"');
    expect(f).toContain("和 main 冲突 1 个文件");
    expect(X.rgActions(t, g)).toBe("");
    X.rgOpenConflict(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("docs/决策.md");
    expect(d).toContain("你现在不用做什么");
    expect(X.rgRailHTML(t, brief())).toContain("要你看 1 处");
  });

  it("目标分支在门判后前进 → re + moved；顶部写清过期、合入按钮停用", () => {
    const g = X.lvGate({ gate: { state: "stale", target_moved: { branch: "main", from: "a".repeat(40), to: "b".repeat(40) }, merge_check: { state: "clean", target_branch: "main", target_sha: "a".repeat(40), files: [] }, missing: [] }, attention: [] }, [], [], "me");
    expect(g).toMatchObject({ k: "re", moved: { branch: "main", from: "aaaaaaa", to: "bbbbbbb" } });
    expect(X.rgVerdict(g)).toContain("main 在门判后前进了（aaaaaaa → bbbbbbb）");
    const t = { key: "k", _g: g };
    expect(X.rgMergeFact(t, g)).toContain("门判过期");
    expect(X.rgActions(t, g)).toMatch(/disabled title="目标分支前进了/);
  });

  it("能干净合入的绿灯：事实里写「与 main 无冲突」", () => {
    const g = X.lvGate({ gate: { state: "pass", merge_check: { state: "clean", target_branch: "main", target_sha: "a".repeat(40), files: [] }, missing: [] }, attention: [] }, [], [], "me");
    expect(X.rgMergeFact({ key: "k" }, g)).toContain("与 main 无冲突");
  });
});

describe("第 16 条：退化提示整页只说一次", () => {
  const gix = (id: string) => ({ id, type: "gix", what: `GIX 看到 ${id}`, agreed: "a", actual: "b", why: null, impact: null, anchor: null, gix: [], explained: false, auto: true });
  const old = brief({
    outcome: { text: "记线索前先查重", source: "summary", trimmed: false },
    format: { ok: false, missing: ["没写结果一句话", "偏离没写约定 / 实际 / 为什么 / 影响", "图上没标位置"], auto: 3 },
    attention: { cards: [gix("g1"), gix("g2"), gix("g3")], wording: [{ key: "k", label: "写细了", what: "怎么算做到：…", agreed: "a", actual: "b", by: "gix" }], base: { intent_from: 1, intent_to: 2 } },
  });
  const t = { key: "gix-10011", x: { version: "v2", file: "f" }, _v: { brief: old } };

  it("卡片上不再逐张写「智能体没说明 / 图上没标位置」，只标「GIX 自动判断」", () => {
    const h = X.rgRailHTML(t, old);
    expect(h).not.toContain("智能体没说明");
    expect(h).not.toContain("图上没标位置");
    expect(h).not.toContain("GIX 从数据里看出来的");
    expect(h.match(/GIX 自动判断/g)).toHaveLength(3);
    expect(h).toContain("另有 1 处措辞调整");
  });
  it("第一层只出现一句：缺什么、结果句取自旧结论、几处是自动判断", () => {
    const top = X.rgOutcomeHTML(t, old);
    expect(top.match(/这一版方案没按新格式写/g)).toHaveLength(1);
    expect(top).toContain("没写结果一句话、偏离没写约定 / 实际 / 为什么 / 影响、图上没标位置");
    expect(top).toContain("取自旧的一句话结论");
    expect(top).toContain("「GIX 自动判断」的 3 处");
  });
  it("按新规范写全了（format.ok）→ 不出提示", () => {
    expect(X.rgFormatHTML(brief({ format: { ok: true, missing: [], auto: 0 } }))).toBe("");
  });
});

describe("第 17 条：已合入", () => {
  const b = brief({
    trust: trust({ checks: { passed: 3, total: 3, on_head: false, head: "9e1f0aa1", merged: true, verified: "20575b7a" } }),
    areas: [{ name: "数据库迁移", named: true, anchor: null, paths: [], files: [], n: 1, added: 5, removed: 0, scope: "in", hard: ["数据库表"], test: false }],
    hard: ["数据库表"],
  });
  const g = { k: "merged" };
  const t = { key: "gix-10012", _g: g, _v: { brief: b }, mr: "!10008", forge: "local", merged: { at: "11-19 01:00", commit: "7f7c5881", target: "main" } };

  it("顶部：「合入前检查 n/n，验的是 <提交>」「合入时认可的 N 处」，不写「不是对最新提交判的」；有回退入口", () => {
    const f = X.rgFacts(t, b, g).join("");
    expect(f).toContain("合入前检查 3/3，验的是 <span class=\"mono\">20575b7a</span>");
    expect(f).toContain("合入时认可的 1 处");
    expect(f).not.toContain("不是对最新提交");
    expect(f).not.toContain("要你看");
    expect(X.rgActions(t, g)).toContain('data-act="rg-revert"');
    expect(X.rgRailHTML(t, b)).toContain("合入时认可的 1 处");
  });
  it("回退抽屉：本地托管给 git revert -m 1 <合入提交>；难撤回的部分写要另做什么", () => {
    X.rgOpenRevert(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("git revert -m 1 7f7c5881");
    expect(d).toContain("数据库表：回退代码不会撤掉已经执行的迁移");
    expect(d).toContain("合入时你认可了 1 处");
  });
});

describe("第 18 条：直接打开任务页时加载期间画骨架", () => {
  it("任务页骨架：顶部条、结果句 + 图解、要你看、折叠区的占位；不含「等你」", () => {
    const h = X.rgSkeletonHTML("gix-10012");
    expect(h).toContain('aria-busy="true"');
    expect(h).toContain("rgstrip");
    expect(h).toContain("rgrail");
    expect(h).not.toContain("等你");
  });
  it("启动：读数据前先按地址栏解析目标页再 render；数据没到时 pageHTML 只出骨架，读完 route 到目标页", () => {
    const live = readFileSync(path.join(SRC_DIR, "11-live.js"), "utf8");
    const boot = live.slice(live.indexOf("/* ════════ 启动 ════════ */"));
    expect(boot.indexOf("CUR=parseHash();")).toBeGreaterThan(0);
    expect(boot.indexOf("CUR=parseHash();")).toBeLessThan(boot.indexOf("await loadAll();"));
    expect(boot).not.toContain("正在读取…</p></div></div>`;\n  await loadAll");
    // pageHTML 包一层：没读完、也没断线 → loadingHTML（任务页用放行门骨架）
    const ctx = vm.createContext({ window: {} as Record<string, unknown>, LV: { loaded: false }, S: { offline: false }, CUR: { page: "tasks", parts: ["tasks", "gix-10012"] }, rgSkeletonHTML: (k: string) => `SKL:${k}` });
    (ctx.window as Record<string, unknown>).pageHTML = () => "等你";
    const m = live.match(/\{const orig=window\.pageHTML;[^\n]*\n/)![0];
    const fn = live.slice(live.indexOf("function loadingHTML"), live.indexOf("/* ════════ 启动 ════════ */"));
    vm.runInContext(`${fn}\n${m}`, ctx);
    const page = () => vm.runInContext("window.pageHTML()", ctx);
    expect(page()).toBe("SKL:gix-10012");
    vm.runInContext("LV.loaded=true", ctx);
    expect(page()).toBe("等你");
  });
});

describe("检查结果绑运行记录、回归贯穿各层", () => {
  const H1 = "1".repeat(40), H2 = "2".repeat(40), H3 = "3".repeat(40), FX = "f".repeat(40);
  const runs = (...xs: Array<[string, string]>) => xs.map(([c, o], i) => ({ evidence_id: `e${i}`, commit: c, run: "流水线 #88", outcome: o, at: "2026-11-18T08:00:00Z", source: "ci" }));
  const ck = (o: Record<string, unknown>) => ({ code: "C3", name: "并入后任务页看得到追加范围", category: "unit", when: "pre_merge", source: "agent", state: "missing", reason: "没有证据", evidence_ids: [], ...o });

  it("当前提交没结果：写「当前提交 X 尚无验证记录 / 运行中」，旧记录带自己的提交号和真实结果（失败的不说成通过）", () => {
    const a = X.lvCheck(ck({ head_run: { commit: H3, status: "none", run: null, evidence_id: null }, runs: runs([H2, "fail"], [H1, "pass"]) }), [], false);
    expect(a.why).toBe("当前提交 3333333 尚无验证记录；上次 2222222 未通过（不算当前提交）");
    expect(a.why).not.toContain("2222222 通过");
    const b = X.lvCheck(ck({ head_run: { commit: H3, status: "running", run: null, evidence_id: null }, runs: runs([H1, "pass"]) }), [], false);
    expect(b.why).toBe("当前提交 3333333 运行中；上次 1111111 通过（不算当前提交）");
  });

  it("回归：检查行写「回归：X 通过过，当前 Y 未通过」；首屏单列一行带失败报告与相关改动；审核行写「修过（提交），Y 回归」", () => {
    const reg = { check: "C3", name: "并入后任务页看得到追加范围", passed_commit: H1, passed_at: "x", head: H2, fail_evidence: "e0", fail_run: "流水线 #88", fixed: { finding: "f1", commit: FX, text: "C3 并入后看不到范围" } };
    const c = X.lvCheck(ck({ state: "fail", head_run: { commit: H2, status: "fail", run: "流水线 #88", evidence_id: "e0" }, runs: runs([H2, "fail"], [H1, "pass"]), regression: reg }), [], false);
    expect(c.why).toBe("回归：1111111 通过过（审核时修过 fffffff），当前 2222222 未通过");
    const b = brief({ regressions: [reg] });
    const t = { key: "gix-10011", _v: { brief: b }, _g: { k: "red" }, forge: "gitlab", base: "https://gitlab.x/g/gix", mr: "!7", comments: [{ id: "f1", t: "C3 并入后看不到范围", c: "改了", commit: "fffffff", round: 2, who: "复审" }, { id: "f2", t: "别的", c: "改了", round: 1, who: "复审" }] };
    const top = X.rgRegressHTML(t, b);
    expect(top).toContain("回归：并入后任务页看得到追加范围");
    expect(top).toContain('data-act="ev" data-key="gix-10011" data-id="C3"');
    expect(top).toContain('data-act="rg-regdiff"');
    expect(X.rgFacts(t, b, t._g).join("")).toContain("回归 1 条");
    const rv = X.rgReviewHTML(t);
    expect(rv).toContain("修过（fffffff），2222222 回归");
    expect(rv.indexOf("2222222 回归")).toBeLessThan(rv.indexOf("别的"));
    X.rgOpenRegDiff(t, "C3");
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain(`https://gitlab.x/g/gix/-/compare/${H1}...${H2}`);
    expect(d).toContain("看失败报告（C3）");
  });

  it("顶部检查事实：当前提交有检查项没结果 → 「检查：当前 X 运行中（上一版 Y n/m 通过，不算当前提交）」", () => {
    const k = (id: string, st: string) => ({ id, when: undefined, headRun: { commit: "3333333", status: st }, runs: [{ commit: "2222222", res: "pass" }] });
    const h = X.rgHeadGap({ key: "k", checks: [k("C1", "running"), k("C2", "none")] });
    expect(h).toContain("检查：当前 <span class=\"mono\">3333333</span> 运行中");
    expect(h).toContain("上一版 <span class=\"mono\">2222222</span> 2/2 通过，不算当前提交");
    expect(X.rgHeadGap({ key: "k", checks: [{ id: "C1", headRun: { commit: "3", status: "pass" }, runs: [] }] })).toBe("");
  });
});
