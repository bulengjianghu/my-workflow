import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** 10-x-release.js（放行门四层）放进 vm 沙箱，桩掉别的脚本里的小工具，直接测各块的 HTML */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const R: any = (() => {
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
    extA: (l: string) => l,
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "10-x-release.js"), "utf8")}\n;globalThis.__R={rgRailHTML,rgAreasHTML,rgOutcomeHTML,rgFacts,rgVerdict,RG};`, ctx);
  return (ctx as { __R: unknown }).__R;
})();

const trust = (o: Record<string, unknown> = {}) => ({
  checks: { passed: 7, total: 7, on_head: true, head: "52ef6970" },
  review: { rounds: 5, findings: 22, open: 0, fixed: 20, wont_fix: 0, out_of_scope: 2, risk: null },
  self_reported: [], test_changed: [], questions_open: 0, ...o,
});
const brief = (o: Record<string, unknown> = {}) => ({
  outcome: { text: "记线索前先查重", source: "outcome", trimmed: false },
  trust: trust(),
  attention: {
    cards: [
      { id: "d1", type: "agent", what: "自建不硬拦", agreed: "不能自建", actual: "标出来", why: "你选的", impact: "多一张卡", anchor: "self-made", gix: [{ key: "intent:goal" }], explained: true },
      { id: "g1", type: "gix", what: "C3 删了", agreed: "C3", actual: "不再验", why: null, impact: null, anchor: null, gix: [{ key: "check:C3" }], explained: false },
    ],
    wording: [{ key: "intent:done", label: "加编号", what: "怎么算做到：C1：…", agreed: "…", actual: "C1：…", by: "gix" }],
    base: { intent_from: 1, intent_to: 2, checks_baseline: 2 },
  },
  areas: [
    { name: "记线索", named: true, anchor: "area-lead", paths: [], files: [], n: 3, added: 332, removed: 27, scope: "in", hard: [], test: false },
    { name: "packages/core/migrations/**", named: false, anchor: null, paths: [], files: [], n: 1, added: 23, removed: 0, scope: "out", hard: ["数据库表"], test: false },
  ],
  hard: ["数据库表"],
  ...o,
});
const task = (b: unknown, o: Record<string, unknown> = {}) => ({ key: "gix-10011", x: { version: "v3", file: "gix/10011/v3", audit: true }, mr: "!10007", _v: b === undefined ? {} : { brief: b }, ...o });

describe("放行门四层 · 界面块", () => {
  it("要你看：有锚点的卡编号、GIX 卡标「GIX 自动判断」（第 16 条：不再逐张写「智能体没说明」）、措辞调整折成一行", () => {
    const h = R.rgRailHTML(task(brief()), brief());
    expect(h).toContain("要你看 2 处");
    expect(h).toMatch(/data-anchor="self-made"[\s\S]*?<span class="rgn">1<\/span>/);
    expect(h).toContain("GIX 自动判断");
    expect(h).not.toContain("智能体没说明");
    expect(h).toContain("另有 1 处措辞调整");
    expect(h).not.toContain("加编号");
    R.RG.wording["gix-10011"] = true;
    expect(R.rgRailHTML(task(brief()), brief())).toContain("加编号");
  });
  it("没有实质偏离：一句「和开工时约定的一致」", () => {
    const b = brief({ attention: { cards: [], wording: [], base: { intent_from: 1, intent_to: 1, checks_baseline: 1 } } });
    expect(R.rgRailHTML(task(b), b)).toContain("和开工时约定的一致");
  });
  it("可信度条：检查验的最新提交、审核收尾、要你看与难撤回；门判的不是最新提交要标出", () => {
    const f = R.rgFacts(task(brief()), brief()).join("");
    expect(f).toContain("检查 7/7 · 验的最新提交");
    expect(f).toContain("审核 5 轮 · 意见都已收尾");
    expect(f).toContain("要你看 2 处 · 含难撤回：数据库表");
    const s = R.rgFacts(task(brief()), brief({ trust: trust({ checks: { passed: 7, total: 7, on_head: false, head: "abc12345" } }) })).join("");
    expect(s).toContain("不是对最新提交 abc12345 判的");
    expect(R.rgVerdict({ k: "green" })).toContain("可以合");
  });
  it("区域表：一句人话、规模、约定范围、难撤回；没写人话的标出来", () => {
    const h = R.rgAreasHTML(task(brief()), brief());
    expect(h).toContain("2 块 · 4 个文件 +355 −27");
    expect(h).toContain("1 块超出约定范围");
    expect(h).toContain("智能体没写人话");
    expect(h).toContain("数据库表");
    expect(h).toContain('data-act="rg-area"');
  });
  it("旧任务退化：没有 brief 不报错，结果句、要你看、区域表各自给占位", () => {
    const t = task(undefined, { unpushed: false });
    expect(R.rgFacts(t, null)).toEqual([]);
    expect(R.rgRailHTML(t, null)).toBe("");
    expect(R.rgOutcomeHTML(t, null)).toContain('<span class="faint">—</span>');
    expect(R.rgAreasHTML(t, null)).toContain("没取到改动");
    const legacy = brief({ outcome: { text: "网变慢时自动降一档", source: "summary", trimmed: true }, format: { ok: false, missing: ["没写结果一句话"], auto: 0 } });
    expect(R.rgOutcomeHTML(task(legacy), legacy)).toContain("取自旧的一句话结论（去掉了审核、版本这类过程信息）");
    expect(R.rgOutcomeHTML(task(legacy), legacy)).toContain("这一版方案没按新格式写");
  });
});
