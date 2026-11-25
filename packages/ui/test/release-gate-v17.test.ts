import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 放行门（gix#10019 首屏五块；前身是第 17 版 P3）：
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
    `${readFileSync(path.join(SRC_DIR, "10-map.js"), "utf8")}\n${readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8")}\n;globalThis.__X={lvGate,lvCheck,rgVerdict,rgActions,rgTopHTML,rgTaskHTML,rgJudgeHTML,rgCardHTML,rgTrustHTML,rgEvidenceHTML,rgAreasHTML,releaseGateHTML,mbarHTML,rgOpenContract,rgOpenRuns,rgOpenRevert,rgSkeletonHTML,rgRegressHTML,rgReviewHTML,RG,drawers};`,
    ctx,
  );
  return (ctx as { __X: unknown }).__X;
})();

const card = (o: Record<string, unknown> = {}) => ({
  id: "d1", type: "agent", group: "dev", what: "立项卡指向已有任务时也会并入", agreed: "不改立项流程", actual: "指向已有任务时线索并进那个任务", why: "不改仍报假成功", impact: null,
  reach: "被选中的在做任务", worst: "并错任务", fallback: "没有自动兜底", back_cost: "打回这处约 30 分钟，其余改动不受影响", verify: { claim: "选已有任务 → 并入", refs: ["check:C1"] }, asked: null,
  anchor: "merge-into", gix: [], explained: true, verified: { state: "verified", text: "验「选已有任务 → 并入」：这一版 52ef697 通过（C1）", checks: ["C1"] }, back: null,
  advice: "这一版验过了；上面的最坏情况能接受就合入，不能接受就打回这处", ...o,
});
const brief = (cards: unknown[] = [card()]) => ({
  outcome: { text: "立项卡指向已有任务时线索会并进去", source: "outcome", trimmed: false },
  trust: { checks: { passed: 1, total: 1 }, review: { rounds: 1, findings: 2, open: 0, fixed: 2, wont_fix: 0, out_of_scope: 0, risk: null } },
  attention: { cards, wording: [], base: { intent_from: 1, intent_to: 1 } },
  areas: [] as unknown[], hard: [] as string[], regressions: [] as unknown[], scope_files: 0,
});
const rs = (o: Record<string, unknown> = {}) => ({
  k: "ok", main: "可以合", sub: "有 1 处和约定不一样（没回开始门问你）", notes: ["有 1 处和约定不一样（没回开始门问你）"], can_merge: true, dev: true,
  deviations: { n: 1, unverified: 0, authorized: 0, decided: 0 }, human: { needed: true, text: "看 1 处", act: "merge" }, blocker: null,
  facts: { checks: { passed: 1, total: 1, commit: "52ef697", on_head: true, text: "检查 1/1 · 验的是这一版 52ef697", tone: "ok" }, review: { text: "换模型审过 · 2 条都有结论", tone: "ok", state: "done" }, merge: { text: "与 main 无冲突", tone: "ok" } },
  merged: null, line: "可以合 · 有 1 处和约定不一样（没回开始门问你）", waiting: true, rejects: { whole: null, parts: [] },
  headline: "可以合 · 看下面 1 件要你判断的，再决定合入或打回", trust: { line: "1 项检查都过了；换模型审了 1 轮，2 条意见都处理了", ok: true, issues: [] }, back: { pending: [], authorized: 0, text: null }, ...o,
});
const contract = { status: "unreviewed", goal_line: "把线索到任务这条路上的断点补上", from: "intent", version: 1, at: "2026-11-18T02:00:00Z", items: [{ id: "s1", part: "goal", text: "把线索到任务这条路上的断点补上", origin: "agent" }, { id: "s2", part: "done", text: "两人同时立项只建一个任务", origin: "agent" }] };
const task = (r = rs(), b = brief()) => ({ key: "gix-10011", ref: "gix#10011", repo: "gix", code: "10011", title: "线索入口", mr: "!10007", x: { file: "gix/10011/v3", version: 3 }, checks: [{ id: "C1", kind: "并入", headRun: { status: "pass" } }], comments: [], _v: { brief: b, release_state: r, start_contract: contract, run_scopes: [] } });

describe("① 一句结论：能不能合、你现在要做什么；检查和偏离不再在顶上另做标签（gix#10019）", () => {
  it("顶上只有服务端给的一句结论和按钮；有偏离仍是「可以合」（琥珀色）；没有认可按钮", () => {
    const t = task();
    expect(X.rgVerdict(t._v.release_state)).toBe('<span class="rgv okdev">可以合</span><span class="rgsub">看下面 1 件要你判断的，再决定合入或打回</span>');
    expect(X.rgVerdict(rs({ dev: false }))).toContain('class="rgv ok"');
    const a = X.rgActions(t, t._v.release_state);
    expect(a).toContain("看不懂？追问");
    expect(a).toContain('data-act="rg-rejall"');
    expect(a).toContain("去 GitLab 合入");
    const top = X.rgTopHTML(t);
    // 以前的事实标签（检查 1/1、换模型审过、和约定不一样 N 处 · 去看）不再出现在顶上
    for (const x of ["检查 1/1", "换模型审过", "和约定不一样 1 处", "rgf"]) expect(top).not.toContain(x);
    expect(X.releaseGateHTML(t)).not.toMatch(/认可/);
  });
  it("不能合 / 已整单打回 / 已合入：顶上一句话；已合入写「你不用做什么」，回退入口在原处，不写提交号", () => {
    const blocked = rs({ k: "blocked", main: "不能合", headline: "不能合 · 和 main 冲突 1 个文件，codex 在同步，你现在不用做什么", can_merge: false, blocker: { kind: "conflict", text: "x", who: "agent" }, human: { needed: false, text: "你现在不用做什么", act: null } });
    const top = X.rgTopHTML(task(blocked));
    expect(top).toContain("不能合");
    expect(top).toContain("你现在不用做什么");
    expect(top).not.toContain("去 GitLab 合入");
    const rej = rs({ k: "rejected", main: "已整单打回", headline: "已整单打回 · x", rejects: { whole: { id: "r1" }, parts: [] } });
    expect(X.rgActions(task(rej), rej)).toContain('data-act="rg-undo" data-key="gix-10011" data-id="r1"');
    const merged = rs({ k: "merged", main: "已合入", headline: "已合入 · 你不用做什么", merged: { checks_text: "合入前检查 7/7，验的是 52ef697", deviations_text: "合入时有 1 处和约定不一样", revert: { mr_iid: 10007, commit: "m1" } } });
    const mt = X.rgTopHTML(task(merged));
    expect(mt).toContain("已合入");
    expect(mt).toContain("你不用做什么");
    expect(mt).not.toContain("52ef697");
    expect(X.rgActions(task(merged), merged)).toContain('data-act="rg-revert"');
  });
  it("lvGate（任务列表、等你、角标用的门）只映射 release_state，不另算结论", () => {
    expect(X.lvGate({ gate: { state: "pass" }, release_state: rs() }, [], [], "me")).toMatchObject({ k: "green", dev: true });
    expect(X.lvGate({ gate: { state: "pass" }, release_state: rs({ k: "back", main: "不能合", sub: "等撤出" }) }, [], [], "me")).toMatchObject({ k: "red", r: "yours" });
    expect(X.lvGate({ gate: { state: "fail", missing: [] }, release_state: rs({ k: "blocked", blocker: { kind: "running", text: "这一版 x 的检查还在跑", who: "gix" } }) }, [], [], "me").k).toBe("re");
    expect(X.lvGate({ gate: { state: "pass" } }, [], [], "me").k).toBe("none");
  });
  it("手机底栏：同一句结论，点了到「要你判断的」", () => {
    const m = X.mbarHTML(task());
    expect(m).toContain('data-act="rg-rail"');
    expect(m).toContain("可以合 · 看下面 1 件要你判断的，再决定合入或打回");
  });
});

describe("首屏只有五块，其余收进「证据」（gix#10019）", () => {
  it("从上往下：结论 → 当初要做的 → 改完会怎样 → 方案图解 → 要你判断的 → 能信吗 → 证据（折叠）", () => {
    const h = X.releaseGateHTML(task());
    const at = (x: string) => h.indexOf(x);
    const order = ['id="rgstrip"', "当初要做的", "改完会怎样", "方案图解", "要你判断的 · 1 件", "<b>能信吗</b>", 'id="rg-evidence"'];
    order.forEach((x, i) => { expect(at(x)).toBeGreaterThan(-1); if (i) expect(at(order[i - 1]!)).toBeLessThan(at(x)); });
    // 证据是一个折叠：检查项、审核、动了哪里、逐条对照、过程都在它里面
    const ev = h.slice(at('id="rg-evidence"'));
    expect(ev).toMatch(/^id="rg-evidence"><details class="fold"/);
    expect(h.slice(0, at('id="rg-evidence"'))).not.toContain("id=process");
    expect(ev).toContain("id=process");
    expect(ev).toContain("和开始时定的逐条对照");
    expect(h).toContain("看开工时的完整任务理解 ›");
    expect(h).toContain("两人同时立项只建一个任务");
    X.rgOpenContract(task());
    expect(X.drawers[X.drawers.length - 1]).toContain("怎么定下来的");
  });
  it("首屏每个事实只说一次：没有提交号、路径清单、格式提示、「GIX 自动判断」「智能体没写」", () => {
    const scope = card({ id: "g1", type: "gix", what: "改到了方案没提的地方（1 个文件）", agreed: "方案写的影响范围：packages/core/src/modules/review/**、packages/core/src/modules/plan/**", actual: "还改了：packages/core/src/modules/gate/service.ts", why: null, worst: null, reach: null, fallback: null, back_cost: null, verify: null, anchor: null, gix: [{ key: "scope", label: "范围变了", what: "x" }], explained: false, advice: "智能体没说为什么，建议追问：为什么改、会不会出事", verified: { state: "none", text: "没写怎么核实，这一版没有验证记录", checks: [] } });
    const b = brief([scope]);
    const h = X.releaseGateHTML(task(rs(), b));
    const first = h.slice(0, h.indexOf('id="rg-evidence"'));
    for (const x of ["52ef697", "packages/", "**", "没按新格式写", "GIX 自动判断", "智能体没写", "没写怎么核实"]) expect(first).not.toContain(x);
    expect(first.match(/改到了方案没提的地方/g)).toHaveLength(1);
    // 路径和核实收在证据的逐条对照里
    const ev = h.slice(h.indexOf('id="rg-evidence"'));
    expect(ev).toContain("还改了：packages/core/src/modules/gate/service.ts");
    expect(ev).toContain("没写怎么核实");
  });
  it("没有合入请求（R6）：只显示当初要做的、现在进行到哪", () => {
    const h = X.releaseGateHTML(task(rs({ k: "none", main: "还没到合入", sub: "现在：复现完成", headline: "还没到合入 · 现在：复现完成", notes: [] })));
    expect(h).toContain("现在进行到哪");
    expect(h).not.toContain("要你判断的");
    expect(h).not.toContain("方案图解");
  });
  it("样式：一列，不再有右侧对照栏", () => {
    const css = readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8");
    expect(css).toContain(".rgl1{display:flex;flex-direction:column");
    expect(css).not.toContain("rgrail{");
    expect(X.rgSkeletonHTML("gix-10012")).toContain("rgstrip");
    expect(X.rgSkeletonHTML("gix-10012")).not.toContain("等你");
  });
});

describe("④ 要你判断的：改成 → 为什么 → 最坏 → 建议（gix#10019）", () => {
  it("智能体解释了的：改成、为什么、最坏、建议；追问和打回这处在卡上；约定 / 打回代价 / 核实不在卡上", () => {
    const h = X.rgCardHTML(task(), card(), 0, 1);
    for (const x of ["和开始时定的不一样", "改成", "指向已有任务时线索并进那个任务", "为什么", "最坏", "并错任务", "这一版验过了", "⌖ 在图上看", 'data-anchor="deviation:d1"', "打回这处…"]) expect(h).toContain(x);
    // 第三轮 S1-e：一句话 + 你要做什么在首屏，改成 / 为什么 / 最坏收进折叠
    expect(h.indexOf('<p class="sm rgadv1">这一版验过了')).toBeLessThan(h.indexOf('<details class="rgmore"><summary>改成 / 为什么 / 最坏 ›</summary>'));
    for (const x of ["<dt>约定</dt>", "打回代价", "<dt>核实</dt>", "52ef697"]) expect(h).not.toContain(x);
  });
  it("GIX 对照出来、智能体没解释的：写「智能体没说为什么」和「建议追问」，不摆空栏和路径", () => {
    const h = X.rgCardHTML(task(), card({ id: "g1", type: "gix", what: "改到了方案没提的地方（1 个文件）", agreed: "方案写的影响范围：a/**", actual: "还改了：a/b.ts", why: null, worst: null, explained: false, gix: [{ key: "scope" }], advice: "智能体没说为什么，建议追问：为什么改、会不会出事" }), 0, 0);
    expect(h).toContain("智能体没说为什么");
    expect(h).toContain("建议追问");
    expect(h).not.toContain("a/b.ts");
    expect(h).not.toContain("智能体没写");
    // 服务端没给建议（旧数据）时界面也写建议追问
    expect(X.rgCardHTML(task(), card({ explained: false, why: null, advice: null }), 0, 0)).toContain("建议追问");
    // 旧写法只有「影响」：标「影响」，不冒充「最坏」
    const old = X.rgCardHTML(task(), card({ worst: null, impact: "验证更全" }), 0, 0);
    expect(old).toContain("<dt>影响</dt><dd class=\"\">验证更全");
    expect(old).not.toContain("<dt>最坏</dt>");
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
  it("授权过的不进首屏（在证据的逐条对照里一句话带过）；智能体自己定的写「可推翻」；待授权的回开始门提案成一件", () => {
    const b = brief([card({ id: "d1", group: "authorized", asked: "K-3", what: "验收 20 秒改 15 秒" }), card({ id: "d2", group: "decided", what: "同义词表改成项目可配", advice: "知会：不同意就推翻这处" }), card({ id: "d3" })]);
    const r = rs({ back: { pending: [{ code: "K-9", title: "C4 取不到证据，验收要改" }], authorized: 1, text: "x" } });
    const j = X.rgJudgeHTML(task(r, b), b);
    expect(j).toContain("要你判断的 · 3 件");
    expect(j).not.toContain("验收 20 秒改 15 秒");
    expect(j).toContain("智能体自己定的 · 可推翻");
    expect(j).toContain("推翻…");
    expect(j).toContain("C4 取不到证据，验收要改");
    expect(j).toContain('href="#/back/gix-10011/K-9"');
    const ev = X.rgEvidenceHTML(task(r, b), b);
    expect(ev).toContain("改过 1 次，你已授权：验收 20 秒改 15 秒");
    expect(ev).toContain('href="#/back/gix-10011/K-3"');
  });
  it("联调 54 G-4：偏离全撤掉后不再说「都没回开始门问过你」；有偏离时照旧说", () => {
    const issue = rs({ k: "blocked", trust: { line: "x", ok: false, issues: [{ kind: "checks", text: "C1「并入」没过", who: "codex 在修" }] } });
    const none = X.rgJudgeHTML(task(issue, brief([])), brief([]));
    expect(none).toContain("要你判断的 · 1 件");
    expect(none).not.toContain("都没回开始门问过你");
    expect(none).toContain("合不合由你定");
    const b = brief([card({ id: "d3" })]);
    expect(X.rgJudgeHTML(task(rs(), b), b)).toContain("和开始时定的不一样的地方都没回开始门问过你");
  });
  it("融合 W4 补丁 C-1(a)：约定内、描述待跟上的新连线只给一条提示", () => {
    const b = { ...brief([]), planned_undescribed: { n: 2, text: "约定内的新连线，描述待跟上 2 条", items: [] } };
    const j = X.rgJudgeHTML(task(rs({ dev: false, deviations: { n: 0, unverified: 0, authorized: 0, decided: 0 } }), b), b);
    expect(j).toContain("约定内的新连线，描述待跟上 2 条（只提示，不拦合入");
    const b0 = { ...brief([]), planned_undescribed: { n: 0, text: "约定内的新连线，描述待跟上 0 条", items: [] } };
    expect(X.rgJudgeHTML(task(rs(), b0), b0)).not.toContain("描述待跟上");
  });
  it("第二轮 R3：约定新建的模块只说一句「约定新建，合入后说明书补」，不算偏离；没有就不出", () => {
    const b = { ...brief([]), planned_new_modules: { n: 1, text: "约定新建的模块 1 个，合入后说明书补", items: [{ id: "flow.work.task.blockers", name: "挡门项推导", parent: "flow.work.task", parent_name: "任务", files: ["a.ts"] }] } };
    const j = X.rgJudgeHTML(task(rs({ dev: false, deviations: { n: 0, unverified: 0, authorized: 0, decided: 0 } }), b), b);
    expect(j).toContain("约定新建，合入后说明书补：「挡门项推导」（在「任务」下）（不算偏离，不拦合入）");
    expect(X.rgJudgeHTML(task(rs(), brief([])), brief([]))).not.toContain("约定新建");
  });
  it("没有要判断的：一句「没有要你判断的」", () => {
    const b = brief([]);
    expect(X.rgJudgeHTML(task(rs({ dev: false, deviations: { n: 0, unverified: 0, authorized: 0, decided: 0 } }), b), b)).toContain("没有要你判断的");
  });
});

describe("⑤ 能信吗一行（gix#10019）", () => {
  it("全绿：压成一行，不复述检查项名、偏离、提交号；带回退要不要另做", () => {
    const b = { ...brief(), hard: ["数据库表（只加列，开工约定里写过）", "技能（开工约定里写过）"] };
    const tr = X.rgTrustHTML(task(rs(), b), b);
    expect(tr).toContain("1 项检查都过了；换模型审了 1 轮，2 条意见都处理了");
    expect(tr).toContain("回退时要另处理：数据库表（只加列，开工约定里写过）、技能（开工约定里写过）");
    expect(tr).not.toContain("数据库表、数据库表");
    for (const x of ["52ef697", "偏离那处", "C1"]) expect(tr).not.toContain(x);
    expect((tr.match(/<p>/g) ?? []).length).toBe(1);
    expect(X.rgTrustHTML(task(), brief())).toContain("回退只是代码回退");
    // 已合入：回退入口只在顶上，能信吗一行不再放第二个
    expect(X.rgTrustHTML(task(rs({ k: "merged" })), brief())).not.toContain('data-act="rg-revert"');
  });
  it("检查没过：变成「要你判断的」一件（回归挂在下面），能信吗一行只说「另有 1 件见上」", () => {
    const r = rs({ k: "blocked", main: "不能合", headline: "不能合 · 检查还没全过，codex 在处理，你现在不用做什么", trust: { line: "换模型审了 1 轮，2 条意见都处理了", ok: false, issues: [{ kind: "checks", text: "C1「并入」没过", who: "codex 在修，你现在不用做什么" }] } });
    const b = { ...brief([]), regressions: [{ check: "C1", name: "并入", head: "9".repeat(40), passed_commit: "8".repeat(40), fixed: null }] };
    const t = task(r, b);
    const j = X.rgJudgeHTML(t, b);
    expect(j).toContain("要你判断的 · 1 件");
    expect(j).toContain("C1「并入」没过");
    // 回归那行只留入口，不再复述「没过」
    expect(j.match(/没过/g)).toHaveLength(1);
    expect(j).toContain('data-act="rg-ck-all"');
    const tr = X.rgTrustHTML(t, b);
    expect(tr).toContain("另有 1 件见上面「要你判断的」");
    expect(tr).not.toContain("C1「并入」没过");
    // 回归不再单独放在顶上
    expect(X.rgTopHTML(t)).not.toContain("回归");
  });
});

describe("证据折叠：检查项、审核、动了哪里、逐条对照；运行固化、回退", () => {
  it("检查验的哪一版、缺项原因、按运行看都在证据里", () => {
    const t = task();
    t.checks = [{ id: "C2", kind: "旧线索补扫", headRun: { status: "none", reason_text: "那次运行时还没有这一项" } }] as never;
    (t._v as Record<string, unknown>).run_scopes = [{ commit: "52ef6970", run: "流水线 #8812", started_at: "2026-11-18T07:26:00Z", checks: [{ code: "C1", name: "并入", how: "GitLab 自动测试报告（GIX 自己取）" }], results: [{ code: "C1", outcome: "pass" }], later: [{ code: "C2", text: "那次运行时还没有这一项" }] }];
    const e = X.rgEvidenceHTML(t, t._v.brief);
    expect(e).toContain("检查 1/1 · 验的是这一版 52ef697");
    expect(e).toContain("C2「旧线索补扫」：那次运行时还没有这一项");
    expect(e).toContain("按运行看（1 次）");
    X.rgOpenRuns(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("流水线 #8812");
    expect(d).toContain("当时要验 1 项");
  });
  it("动了哪里按文件数说超出（和那处偏离同一种数法），难撤回按种类一条", () => {
    const area = (o: Record<string, unknown>) => ({ name: "x", named: true, anchor: null, paths: [], files: [], n: 1, added: 1, removed: 0, scope: "in", out_n: 0, hard: [], hard_text: [], test: false, ...o });
    const b = { ...brief(), scope_files: 1, areas: [area({ name: "库", hard: ["数据库表"], hard_text: ["数据库表（只加列）"] }), area({ name: "方案没提的地方", scope: "out", out_n: 1 }), area({ name: "测试", test: true, scope: null, n: 13 })] };
    const h = X.rgAreasHTML(task(rs(), b), b);
    expect(h).toContain("1 个文件不在方案写的范围里");
    expect(h).not.toContain("块超出");
    expect(h).toContain("数据库表（只加列）");
    expect(h).not.toContain("数据库表、");
  });
  it("回退抽屉：不写「认可」，写合入时有 N 处和约定不一样", () => {
    const t = { ...task(), forge: "local", merged: { at: "11-19 01:00", commit: "7f7c5881", target: "main" } };
    X.rgOpenRevert(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("git revert -m 1 7f7c5881");
    expect(d).toContain("合入时有 1 处和开工约定不一样");
    expect(d).not.toContain("认可");
  });
  it("lvCheck：这一版缺结果按服务端给的原因写", () => {
    const c = X.lvCheck({ code: "C2", name: "补扫", category: "manual", when: "pre_merge", source: "agent", state: "missing", reason: "", evidence_ids: [], head_run: { commit: "3".repeat(40), status: "none", reason: "not_in_run", reason_text: "那次运行时还没有这一项" }, runs: [] }, [], false);
    expect(c.why).toBe("当前提交 3333333 那次运行时还没有这一项");
  });
});

describe("审核 RV-bae1c855 第 1 轮意见（界面）", () => {
  it("第 1 条：回退抽屉按种类去重后仍带方案里写的恢复说明", () => {
    const area = { name: "库", named: true, anchor: null, paths: [], files: [], n: 1, added: 1, removed: 0, scope: "in", out_n: 0, hard: ["数据库表"], hard_text: ["数据库表（回退前必须停写并恢复原字段的值）"], test: false };
    const t = { ...task(rs(), { ...brief(), areas: [area] }), forge: "local", merged: { at: "x", commit: "7f7c5881", target: "main" } };
    X.rgOpenRevert(t);
    const d = X.drawers[X.drawers.length - 1];
    expect(d).toContain("数据库表（回退前必须停写并恢复原字段的值）：回退代码不会撤掉已经执行的迁移");
  });
  it("第 8 条：回归那行不摆提交号", () => {
    const b = { ...brief([]), regressions: [{ check: "C1", name: "并入", head: "9".repeat(40), passed_commit: "8".repeat(40), fixed: null }] };
    const h = X.rgRegressHTML(task(rs(), b), b);
    expect(h).toContain("失败报告");
    expect(h).not.toMatch(/9999999|8888888|没过/);
  });
  it("第 9 条：审完一轮、没有意见 → 证据里按审核摘要写审过几轮，不写「没做交叉审核」", () => {
    const t = task();
    (t._v as Record<string, unknown>).review_summary = { text: "换模型审过 1 轮，没有阻塞问题", plan_text: "审 2 轮" };
    const h = X.rgReviewHTML(t);
    expect(h).toContain("换模型审过 1 轮，没有阻塞问题");
    expect(h).not.toContain("没做交叉审核");
  });
  it("第 2 轮第 4 条：后一轮没审成 → 证据的审核里也列出来，和首屏那件对得上", () => {
    const t = task(rs({ trust: { line: "", ok: false, issues: [{ kind: "review", text: "换模型审核没审成：起不来（之前审过 1 轮）", who: "要你定", human: true }] } }));
    (t._v as Record<string, unknown>).review_summary = { text: "换模型审过 1 轮，没有阻塞问题", plan_text: "审 2 轮" };
    (t._v as Record<string, unknown>).review_runs = [{ n: 1, status: "done", run_text: "第 1 轮 codex" }, { n: 2, status: "failed", error: "起不来" }];
    const h = X.rgReviewHTML(t);
    expect(h).toContain("换模型审核没审成：起不来");
    expect(h).toContain("没审成：第 2 轮（起不来）");
  });
});
