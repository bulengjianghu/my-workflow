import { describe, expect, it } from "vitest";
import type { IntentView } from "../../src/modules/plan/start.ts";
import { attentionOf, classifyIntent, deviationNudge, hardItems, hardLabel, releaseBrief, trustOf } from "../../src/modules/task/release.ts";

/** 第 16 条：验收标准只是写细了归措辞；判不准的照旧进「要你看」并标 GIX 自动判断；没按新规范写方案时缺什么（界面只提示一次） */

type St = IntentView["statements"][number];
const st = (part: St["part"], text: string): St => ({ part, text, source: { kind: "issue", ref: "#1" } });
const iv = (version: number, statements: St[]): IntentView => ({ version, readiness: "ready", reason: "x", statements, at: "2026-11-18T00:00:00Z", by: "agent:s" });

describe("验收标准写细了 → 措辞", () => {
  it("同一条陈述改得更具体、范围没变 → 措辞（写细了）", () => {
    const items = classifyIntent(
      iv(1, [st("done", "录一条重复线索时返回里列出旧线索")]),
      iv(2, [st("done", "录一条重复线索时，返回里按相似度先列出旧线索的编号和原话")]),
    );
    expect(items).toEqual([expect.objectContaining({ key: "intent:done", cls: "wording", label: "写细了" })]);
    // 旧说法没被一字不差保留、但七成以上的字还在，只是更具体
    const loose = classifyIntent(iv(1, [st("done", "录一条重复线索时返回里列出旧线索")]), iv(2, [st("done", "录一条重复线索时返回里先列出旧线索和原话")]));
    expect(loose).toEqual([expect.objectContaining({ cls: "wording", label: "写细了" })]);
    // 保留七到九成（不走「旧说法完整保留」那条路）
    const mid = classifyIntent(iv(1, [st("done", "录一条重复线索时返回里列出旧线索")]), iv(2, [st("done", "录一条重复线索时，系统在返回结果里列出那些旧线索")]));
    expect(mid).toEqual([expect.objectContaining({ cls: "wording", label: "写细了" })]);
  });
  it("写细时多了限制词（范围可能变了）→ 仍是实质", () => {
    const items = classifyIntent(iv(1, [st("done", "录一条重复线索时返回里列出旧线索")]), iv(2, [st("done", "录一条重复线索时返回里只列出未合入的旧线索")]));
    expect(items).toEqual([expect.objectContaining({ cls: "substantive", label: "改了" })]);
  });
  it("旧说法保留不到七成（改写了）→ 仍是实质；不在「怎么算做到」里的不按写细了算", () => {
    expect(classifyIntent(iv(1, [st("done", "录一条重复线索时返回里列出旧线索")]), iv(2, [st("done", "查重结果在线索页上以卡片展示，并给出合并按钮")])).every((x) => x.cls === "substantive")).toBe(true);
    expect(classifyIntent(iv(1, [st("goal", "录线索前先查重")]), iv(2, [st("goal", "录线索前先查重，查到同义的给出编号和原话再让人选")])).map((x) => x.label)).not.toContain("写细了");
  });
  it("GIX 自动判出、没人说明的实质偏离卡带 auto 标记", () => {
    const r = attentionOf([{ key: "intent:goal", cls: "substantive", label: "改了", what: "做完改了", agreed: "a", actual: "b" }], []);
    expect(r.cards[0]).toMatchObject({ type: "gix", auto: true, explained: false });
  });
});

describe("gix#10019：方案缺了什么只告诉智能体（deviationNudge），页面上不再出现", () => {
  const nd = { reach: null, worst: null, fallback: null, back_cost: null, verify: null, asked: null };
  const gixCard = { id: "g1", type: "gix" as const, group: "dev" as const, what: "改到了方案没提的地方（1 个文件）", agreed: null, actual: null, why: null, impact: null, ...nd, anchor: null, gix: [{ key: "scope", label: "范围变了", what: "x" }], explained: false, auto: true };
  const decl = { what: "x", agreed: "a", actual: "b", why: "c", worst: "d", back_cost: "约 30 分钟", verify: { claim: "x", refs: ["check:C1"] }, class: "substantive" as const };
  it("写全 → null；没交方案 → null", () => {
    expect(deviationNudge({ outcome: "改完怎样", deviations: [decl] }, [])).toBeNull();
    expect(deviationNudge(null, [gixCard])).toBeNull();
  });
  it("GIX 对照出来、智能体没解释的：提醒补为什么、最坏、核实，并给出 covers 键", () => {
    const t = deviationNudge({ outcome: "x", deviations: [] }, [gixCard])!;
    expect(t).toContain("GIX 对照出 1 处和开工约定不一样、你没解释");
    expect(t).toContain("covers: scope");
    expect(t).toContain("建议追问");
    expect(t).toContain("只提示，不挡门");
  });
  it("写了偏离但没写最坏、核实没引用检查项、没写结果一句话：逐条提醒", () => {
    const t = deviationNudge({ outcome: null, deviations: [{ ...decl, worst: undefined, verify: { claim: "x" } }] }, [])!;
    expect(t).toContain("没写最坏怎样（worst）");
    expect(t).toContain("核实没引用检查项");
    expect(t).toContain("没写结果一句话");
  });
  it("releaseBrief 不再带 format（页面上不出现格式提示）", () => {
    const b = releaseBrief({
      plan: { version: 1, outcome: null, summary: "旧的一句话", deviations: [], areas: [], impact_paths: [] },
      intentHistory: [], checksDiff: null, files: null, outside: [], asks: [],
      trust: trustOf({ gate: { state: "none", checks: { passed: 0, total: 0 } }, rounds: [], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 }),
    });
    expect(b).not.toHaveProperty("format");
  });
});

describe("gix#10019：难撤回按种类去重；动了哪里和偏离卡同一种数法", () => {
  const tr = trustOf({ gate: { state: "pass", checks: { passed: 1, total: 1 } }, rounds: [], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 });
  it("hardItems：种类和智能体的说明并成一条，说明跟在括号里", () => {
    expect(hardItems(["数据库表"], ["数据库表：只加列，开工约定里写过"]).map(hardLabel)).toEqual(["数据库表（只加列，开工约定里写过）"]);
    expect(hardItems(["技能", "技能"], ["技能：开工约定里写过"]).map(hardLabel)).toEqual(["技能（开工约定里写过）"]);
    expect(hardItems([], ["发版：要重新出包"]).map(hardLabel)).toEqual(["发版：要重新出包"]);
    expect(hardItems(["对外接口"], ["改了 MCP 对外接口的入参"]).map(hardLabel)).toEqual(["对外接口（改了 MCP 对外接口的入参）"]);
  });
  it("gix#10016 那样：两块各有种类 + 说明 → 首屏一种一条，不再「数据库表、数据库表：只加列……」", () => {
    const b = releaseBrief({
      plan: { version: 1, outcome: "x", summary: null, deviations: [], impact_paths: ["packages/core/migrations/**", "skills/**"], areas: [
        { name: "库", paths: ["packages/core/migrations/**"], hard: "数据库表：只加列，开工约定里写过" },
        { name: "技能", paths: ["skills/**"], hard: "技能：开工约定里写过" },
      ] },
      intentHistory: [], checksDiff: null, outside: [], asks: [], trust: tr,
      files: [{ path: "packages/core/migrations/1050_x.sql", added: 3, removed: 0, in_scope: true }, { path: "skills/gix-claim/SKILL.md", added: 3, removed: 0, in_scope: true }],
    });
    expect(b.hard).toEqual(["数据库表（只加列，开工约定里写过）", "技能（开工约定里写过）"]);
    expect(b.areas!.map((a) => a.hard_text)).toEqual([["数据库表（只加列，开工约定里写过）"], ["技能（开工约定里写过）"]]);
    // 回退抽屉按种类查「要另做什么」，种类本身保留
    expect(b.areas!.map((a) => a.hard)).toEqual([["数据库表"], ["技能"]]);
  });
  it("测试文件不在影响范围里不算超出：偏离卡 1 处 ↔ 动了哪里 1 个文件超出，不再「2 块超出」", () => {
    const b = releaseBrief({
      plan: { version: 1, outcome: "x", summary: null, deviations: [], impact_paths: ["packages/core/src/modules/review/**"], areas: [
        { name: "按约定审", paths: ["packages/core/src/modules/review/**"] },
        { name: "测试、演示、截图", paths: ["packages/*/test/**", "docs/截图/**"] },
      ] },
      intentHistory: [], checksDiff: null, asks: [], trust: tr,
      outside: ["packages/ui/test/back-to-start.test.ts", "packages/core/src/modules/gate/service.ts"],
      files: [
        { path: "packages/core/src/modules/review/run.ts", added: 1, removed: 0, in_scope: true },
        { path: "packages/ui/test/back-to-start.test.ts", added: 1, removed: 0, in_scope: false },
        { path: "packages/core/src/modules/gate/service.ts", added: 1, removed: 0, in_scope: false },
      ],
    });
    const dev = b.attention.cards.filter((c) => c.group === "dev");
    expect(dev).toHaveLength(1);
    expect(dev[0]!.what).toBe("改到了方案没提的地方（1 个文件）");
    expect(b.areas!.find((a) => a.name === "测试、演示、截图")!.scope).toBe("in");
    expect(b.areas!.filter((a) => a.scope === "out" || a.scope === "partial").map((a) => a.name)).toEqual(["方案没提的地方"]);
    expect(b.scope_files).toBe(1);
  });
});

describe("L-40：门判的就是现在的头提交（冲突挡门 / 只是目标分支前进）时检查仍算对最新提交判的", () => {
  const tr = (gate: Record<string, unknown>) => trustOf({ gate: { checks: { passed: 2, total: 2 }, head_sha: "a".repeat(40), judged_head_sha: "a".repeat(40), ...gate } as never, rounds: [], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 }).checks;
  it("stale + target_moved（头提交没变）→ on_head；stale 因新提交 → 不是", () => {
    expect(tr({ state: "stale", target_moved: { branch: "main" } }).on_head).toBe(true);
    expect(tr({ state: "stale", head_sha: "b".repeat(40) }).on_head).toBe(false);
    expect(tr({ state: "pass" }).on_head).toBe(true);
    expect(tr({ state: "fail" }).on_head).toBe(true);
    expect(tr({ state: "merged" }).on_head).toBe(false);
  });
});
