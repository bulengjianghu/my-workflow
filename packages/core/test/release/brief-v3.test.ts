import { describe, expect, it } from "vitest";
import type { IntentView } from "../../src/modules/plan/start.ts";
import { attentionOf, classifyIntent, formatOf, releaseBrief, trustOf } from "../../src/modules/task/release.ts";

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

describe("方案有没有按新规范写（formatOf）", () => {
  const nd = { reach: null, worst: null, fallback: null, back_cost: null, verify: null, asked: null };
  const gixCard = { id: "g1", type: "gix" as const, group: "dev" as const, what: "x", agreed: null, actual: null, why: null, impact: null, ...nd, anchor: null, gix: [], explained: false, auto: true };
  const agentCard = (anchor: string | null) => ({ id: "d1", type: "agent" as const, group: "dev" as const, what: "x", agreed: "a", actual: "b", why: "c", impact: "d", ...nd, anchor, gix: [], explained: true });
  // 第 17 版：偏离要写到能决定（影响三项、打回代价、核实）
  const decl = { what: "x", agreed: "a", actual: "b", why: "c", impact: "d", back_cost: "约 30 分钟", verify: { claim: "x", refs: ["check:C1"] }, class: "substantive" as const };
  it("新规范写全 → ok", () => {
    expect(formatOf({ outcome: "改完怎样", deviations: [decl] }, [agentCard("s")])).toEqual({ ok: true, missing: [], auto: 0 });
  });
  it("旧方案：没有结果一句话、没写偏离、GIX 自动判出两处 → 一次列出缺什么", () => {
    expect(formatOf({ outcome: null, deviations: [] }, [gixCard, { ...gixCard, id: "g2" }])).toEqual({ ok: false, missing: ["没写结果一句话", "偏离没写约定 / 实际 / 为什么 / 影响", "图上没标位置"], auto: 2 });
  });
  it("写了偏离但没给锚点、缺影响", () => {
    expect(formatOf({ outcome: "x", deviations: [{ ...decl, impact: "" }] }, [agentCard(null)])).toMatchObject({ ok: false, missing: ["有的偏离没写全（会波及谁、最坏怎样、有没有兜底、打回代价、核实）", "图上没标位置"] });
  });
  it("没交方案 → null；releaseBrief 带 format", () => {
    expect(formatOf(null, [])).toBeNull();
    const b = releaseBrief({
      plan: { version: 1, outcome: null, summary: "旧的一句话", deviations: [], areas: [], impact_paths: [] },
      intentHistory: [], checksDiff: null, files: null, outside: [], asks: [],
      trust: trustOf({ gate: { state: "none", checks: { passed: 0, total: 0 } }, rounds: [], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 }),
    });
    expect(b.format).toEqual({ ok: false, missing: ["没写结果一句话"], auto: 0 });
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
