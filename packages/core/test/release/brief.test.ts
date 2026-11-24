import { describe, expect, it } from "vitest";
import { countLineChanges } from "../../src/forge/line-count.ts";
import { squeezedChecks } from "../../src/modules/explain/lint.ts";
import { ANCHOR_RE, AreaDecl, DeviationDecl, fallbackOutcome, lintBrief, lintOutcome } from "../../src/modules/plan/brief.ts";
import type { IntentView } from "../../src/modules/plan/start.ts";
import { areasOf, attentionOf, classifyChecks, classifyIntent, classifyScope, hardOf, releaseBrief, trustOf } from "../../src/modules/task/release.ts";

/** 放行门四层（RG-D*）：偏离归类、结果句核对、区域表规模、旧任务退化 */

type St = IntentView["statements"][number];
const st = (part: St["part"], text: string, kind: St["source"]["kind"] = "issue", ref = "#1"): St => ({ part, text, source: { kind, ref } });
const iv = (version: number, statements: St[], readiness: IntentView["readiness"] = "ready"): IntentView => ({ version, readiness, reason: "x", statements, at: "2026-11-18T00:00:00Z", by: "agent:s" });

describe("任务模型差异自动归类", () => {
  const v1 = iv(1, [
    st("now", "录线索时什么都不查"),
    st("now", "线索记下后很少更新"),
    st("goal", "任务只由人发起：智能体发现范围外问题只录线索，不能自建自领"),
    st("out", "线索页界面改版不做"),
    st("out", "不给线索加讨论状态"),
    st("done", "录一条重复线索时返回里列出旧线索", "inferred", ""),
    st("how", "查重用文字相似度", "inferred", ""),
  ], "needs_alignment");
  const v2 = iv(2, [
    st("now", "录线索时什么都不查"),
    st("now", "线索记下后很少更新；线索只有一段文字，原话和结论混在一起"),
    st("goal", "任务只由人发起：不硬拦，智能体建的任务标「智能体自建」，人能留着或点不做"),
    st("goal", "技能同步写清规矩"),
    st("out", "线索页界面改版不做（只在任务列表上加标记）"),
    st("out", "不给线索加讨论状态"),
    st("done", "C1：录一条重复线索时返回里列出旧线索", "human", "K-20"),
    st("how", "查重用文字相似度", "human", "K-20"),
  ]);
  const items = classifyIntent(v1, v2);
  const of = (cls: string) => items.filter((x) => x.cls === cls);

  it("只补话 / 加编号 / 只换来源 / 判断变了 → 措辞", () => {
    expect(of("wording").map((x) => x.label).sort()).toEqual(["判断", "加编号", "补充说法", "补出处"].sort());
    expect(items.find((x) => x.label === "加编号")).toMatchObject({ key: "intent:done", agreed: "录一条重复线索时返回里列出旧线索" });
  });
  it("「做完」改了说法、新增一条 → 实质；带限制词的补话在「不做」里 → 判不了", () => {
    expect(of("substantive").map((x) => `${x.key}/${x.label}`).sort()).toEqual(["intent:goal/改了", "intent:goal/新增"]);
    expect(of("unknown")).toEqual([expect.objectContaining({ key: "intent:out", label: "补的话里有限制" })]);
  });
  it("同一版重交（陈述一样）没有差异", () => {
    expect(classifyIntent(v2, { ...v2, version: 3 })).toEqual([]);
  });
});

describe("检查项与范围归类", () => {
  it("删 / 改判据 / 挪到合入后 → 实质；改名、新加、挪回合入前 → 措辞桶", () => {
    const items = classifyChecks({
      baseline_version: 2,
      added: ["C7"],
      removed: [{ code: "C3", name: "弱网降档" }],
      changed: [
        { code: "C1", field: "criteria", from: { text: "5 次全过" }, to: { text: "3 次全过" } },
        { code: "C2", field: "when", from: "pre_merge", to: "post_merge" },
        { code: "C4", field: "name", from: "a", to: "b" },
        { code: "C5", field: "when", from: "post_merge", to: "pre_merge" },
      ],
    });
    expect(items.filter((x) => x.cls === "substantive").map((x) => x.key)).toEqual(["check:C3", "check:C1", "check:C2"]);
    expect(items.filter((x) => x.cls === "wording").map((x) => x.key)).toEqual(["check:C4", "check:C5", "check:C7"]);
    expect(items.find((x) => x.key === "check:C1")).toMatchObject({ agreed: "5 次全过", actual: "3 次全过" });
  });
  it("范围外改动（测试不算）→ 一条实质", () => {
    expect(classifyScope(["test/a.test.ts"], ["src/**"])).toEqual([]);
    expect(classifyScope(["src/x.ts", "lib/y.ts"], ["src/a/**"])).toEqual([expect.objectContaining({ key: "scope", cls: "substantive", actual: "还改了：src/x.ts、lib/y.ts" })]);
  });
});

describe("要你看：智能体说明 × GIX 差异", () => {
  const items = [
    { key: "intent:goal", cls: "substantive" as const, label: "改了", what: "做完改了", agreed: "a", actual: "b" },
    { key: "intent:out", cls: "unknown" as const, label: "补的话里有限制", what: "不做", agreed: "c", actual: "d" },
    { key: "intent:now", cls: "wording" as const, label: "补充说法", what: "现在", agreed: "e", actual: "f" },
    { key: "check:C3", cls: "substantive" as const, label: "删了", what: "C3 删了", agreed: "C3", actual: "不再验" },
  ];
  const decl = (o: Record<string, unknown>) => ({ what: "不硬拦自建", agreed: "拦住", actual: "标出来", why: "你选的", impact: "能留着或不做", class: "substantive" as const, ...o });

  it("说明覆盖的实质差异并进说明卡；没说明的实质另成卡；措辞进桶", () => {
    const r = attentionOf(items, [decl({ covers: ["intent:goal"], anchor: "self-made" })]);
    expect(r.cards.map((c) => [c.type, c.what, c.explained])).toEqual([
      ["agent", "不硬拦自建", true],
      ["gix", "C3 删了", false],
    ]);
    expect(r.cards[0]).toMatchObject({ anchor: "self-made", gix: [expect.objectContaining({ key: "intent:goal" })] });
    expect(r.wording.map((w) => [w.key, !!w.unexplained])).toEqual([["intent:out", true], ["intent:now", false]]);
  });
  it("智能体能把「判不了」归成措辞，但标 wording 盖不住实质", () => {
    const r = attentionOf(items, [decl({ class: "wording", what: "只是补了说明", covers: ["intent:out"] }), decl({ class: "wording", what: "想藏", covers: ["check:C3"] })]);
    expect(r.wording.find((w) => w.by === "agent")).toMatchObject({ what: "只是补了说明" });
    expect(r.wording.some((w) => w.by === "gix" && w.key === "intent:out")).toBe(false);
    expect(r.cards.map((c) => c.what)).toEqual(["想藏", "做完改了"]);
  });
  it("实质说明不吞措辞差异：covers 到的措辞仍留在措辞桶", () => {
    const r = attentionOf(items, [decl({ covers: ["intent"] })]);
    expect(r.cards[0]!.gix.map((g) => g.key)).toEqual(["intent:goal", "intent:out"]);
    expect(r.wording.map((w) => w.key)).toEqual(["intent:now"]);
  });
  it("先按建议做、没回答的发问也进「要你看」", () => {
    const r = attentionOf([], [], [{ code: "K-3", question: "降档要提示吗？" }]);
    expect(r.cards).toEqual([expect.objectContaining({ type: "ask", ref: "K-3", actual: "降档要提示吗？" })]);
  });
});

describe("结果一句话核对", () => {
  it("好句子没有问题", () => {
    expect(lintOutcome("记线索前先查重，智能体自己建的任务会出现在你的「等你」里")).toEqual([]);
  });
  it("代码标识、过程、塞太多事都给提示；没给也提示；第 17 版不限字数，不再按长度提示", () => {
    const t = lintOutcome("线索入口五件事：录线索先查重、线索 = 原话 + 当前结论、立项列攒批候选、智能体自建的任务标出来进「等你」、lead_merge 正式并入在做的任务；交叉审核 5 轮修了 20 条并发 / 一致性问题").map((p) => p.text).join("\n");
    expect(t).not.toMatch(/超过|字/);
    expect(t).toMatch(/代码标识（下划线标识）/);
    expect(t).toMatch(/写了过程/);
    expect(t).toMatch(/塞了 \d+ 件事/);
    expect(lintOutcome("改 packages/core/src/a.ts 里的 fooBar()").map((p) => p.text).join()).toMatch(/驼峰标识.*路径|路径/);
    expect(lintOutcome("修好 L-24 的显示")[0]!.text).toMatch(/内部编号/);
    expect(lintOutcome(undefined)[0]!.text).toMatch(/没给 outcome/);
  });
  it("锚点要在同一版图解里找得到", () => {
    const html = `<div class="wrap"><g data-anchor="self-made"></g></div>`;
    const full = { worst: "w", back_cost: "约 30 分钟", verify: { claim: "c", refs: ["check:C1"] } };
    const r = lintBrief({ outcome: "记线索前先查重", deviations: [{ what: "a", agreed: "b", actual: "c", why: "d", impact: "e", ...full, anchor: "self-made", class: "substantive" }, { what: "x", agreed: "b", actual: "c", why: "d", impact: "e", ...full, anchor: "nope", class: "substantive" }], areas: [{ name: "lead_merge 并入", paths: ["a/**"] }], explainHtml: html });
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.kind)).toEqual(["anchor", "area"]);
    expect(r.problems[0]!.text).toMatch(/nope/);
  });
  it("锚点写法放宽为旧写法的超集（融合契约 X1、裁决 P1）：m: / r: / d: 能过，旧写法仍合法", () => {
    for (const a of ["self-made", "dedup", "A_1-b", "m:core.plan", "r:rel.plan.gate", "d:core.gate->core.ui", "m:a~b", `m:${"x".repeat(198)}`]) expect(ANCHOR_RE.test(a), a).toBe(true);
    for (const a of ["", ":m", ".a", "-a", "m core", "m:a/b", `m:${"x".repeat(199)}`, 'm:"x"']) expect(ANCHOR_RE.test(a), a).toBe(false);
    const dev = { what: "门的判定直接引用了页面", agreed: "b", actual: "c", why: "d", impact: "e", anchor: "m:core.gate" };
    expect(DeviationDecl.safeParse(dev).success).toBe(true);
    expect(AreaDecl.safeParse({ name: "门的判定", paths: ["a/**"], anchor: "d:core.gate->core.ui" }).success).toBe(true);
    expect(DeviationDecl.safeParse({ ...dev, anchor: "m:core gate" }).success).toBe(false);
    // lintAnchors 照旧按字符串核：图解里有就过，没有就提示
    const html = `<svg><g data-anchor="m:core.gate"></g><g data-anchor="d:core.gate->core.ui"></g></svg>`;
    const full = { worst: "w", back_cost: "约 30 分钟", verify: { claim: "c", refs: ["check:C1"] } };
    const r = lintBrief({ outcome: "门的判定不再碰页面", deviations: [{ ...dev, ...full, class: "substantive" }, { ...dev, ...full, anchor: "m:core.ui", class: "substantive" }], areas: [{ name: "门的判定", paths: ["a/**"], anchor: "d:core.gate->core.ui" }], explainHtml: html });
    expect(r.problems.filter((p) => p.kind === "anchor").map((p) => p.text)).toEqual([expect.stringMatching(/m:core\.ui/)]);
  });
});

describe("旧任务退化", () => {
  it("没有 outcome：从 summary 去掉写过程的分句", () => {
    expect(fallbackOutcome("线索入口五件事：录线索先查重、并入在做的任务；交叉审核 5 轮修了 20 条并发问题")).toEqual({ text: "线索入口五件事：录线索先查重、并入在做的任务", source: "summary", trimmed: true });
    expect(fallbackOutcome("网变慢时自动降一档清晰度。")).toMatchObject({ text: "网变慢时自动降一档清晰度。", trimmed: false });
    expect(fallbackOutcome(null)).toBeNull();
  });
  it("旧方案档案（没有 outcome / deviations / areas、没有开始档案、取不到改动）照样出四层数据", () => {
    const b = releaseBrief({
      plan: { version: 3, outcome: null, summary: "网变慢时自动降一档；审核 2 轮修了 3 条", deviations: [], areas: [], impact_paths: ["src/abr/**"] },
      intentHistory: [], checksDiff: null, files: null, outside: [], asks: [],
      trust: trustOf({ gate: { state: "pass", head_sha: "c".repeat(40), judged_head_sha: "c".repeat(40), checks: { passed: 2, total: 2 } }, rounds: [{ n: 1, findings: [{ conclusion: "fixed" }, { conclusion: "out_of_scope" }] }], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 }),
    });
    expect(b.outcome).toMatchObject({ text: "网变慢时自动降一档", source: "summary" });
    expect(b.attention).toMatchObject({ cards: [], wording: [] });
    expect(b.areas).toBeNull();
    expect(b.trust).toMatchObject({ checks: { passed: 2, total: 2, on_head: true, head: "cccccccc" }, review: { rounds: 1, findings: 2, open: 0, fixed: 1, out_of_scope: 1, risk: null } });
  });
  it("门判的不是最新提交：不算「验的最新提交」", () => {
    const t = trustOf({ gate: { state: "stale", head_sha: "b".repeat(40), judged_head_sha: "a".repeat(40), checks: { passed: 2, total: 2 } }, rounds: [], reviewRisk: null, selfReported: [], testChanged: [], questionsOpen: 0 });
    expect(t.checks.on_head).toBe(false);
  });
});

describe("动了哪里：区域表", () => {
  const f = (path: string, added: number | null, removed: number | null, in_scope: boolean | null = true) => ({ path, added, removed, in_scope });
  it("按智能体的区域归文件、算文件数和行数；没归上的按影响范围 / 测试 / 方案没提的地方", () => {
    const areas = areasOf(
      [f("src/lead/index.ts", 40, 2), f("src/lead/similar.ts", 97, 0), f("migrations/1010_lead.sql", 20, 0), f("src/task/view.ts", 10, 5), f("test/lead.test.ts", 120, 0), f("docs/x.md", 3, 1, false)],
      [{ name: "记线索时先查重", paths: ["src/lead/**"], anchor: "dedup" }, { name: "库：线索加结论", paths: ["migrations/**"] }],
      ["src/**", "migrations/**"],
    )!;
    expect(areas.map((a) => [a.name, a.named, a.n, a.added, a.removed, a.scope, a.hard])).toEqual([
      ["记线索时先查重", true, 2, 137, 2, "in", []],
      ["库：线索加结论", true, 1, 20, 0, "in", ["数据库表"]],
      ["src/**", false, 1, 10, 5, "in", []],
      ["测试", true, 1, 120, 0, null, []],
      ["方案没提的地方", true, 1, 3, 1, "out", []],
    ]);
    expect(areas[0]!.anchor).toBe("dedup");
  });
  it("有文件取不到行数：区域行数为 null；部分在范围里 → partial；智能体写的难撤回说明并进来", () => {
    const [a] = areasOf([f("src/a.ts", 1, 1), f("src/b.ts", null, null, false)], [{ name: "改 a", paths: ["src/**"], hard: "对外接口：新增 lead_merge 工具" }], ["src/a.ts"])!;
    expect(a).toMatchObject({ added: null, removed: null, scope: "partial", hard: ["对外接口"], hard_text: ["对外接口（新增 lead_merge 工具）"] });
  });
  it("没有方案：按前三级目录分；难撤回按路径判", () => {
    expect(areasOf([f("packages/core/src/a.ts", 1, 0, null)], [], [])!.map((a) => [a.name, a.scope])).toEqual([["packages/core/src", null]]);
    expect(hardOf("skills/gix-claim/SKILL.md")).toEqual(["技能"]);
    expect(hardOf("packages/server/src/routes/tools.ts")).toEqual(["对外接口"]);
    expect(hardOf("packages/core/migrations/1011_x.sql")).toEqual(["数据库表"]);
    expect(hardOf("packages/ui/src/10-v5.js")).toEqual([]);
  });
  it("没取到改动：区域表为 null", () => {
    expect(areasOf(null, [], [])).toBeNull();
  });
});

describe("逐文件增删行（本机托管）", () => {
  it("和 git numstat 同口径：改一行 = 增 1 删 1；只增；只删；全新", () => {
    expect(countLineChanges("a\nb\nc\n", "a\nB\nc\n")).toEqual({ added: 1, removed: 1, approx: false });
    expect(countLineChanges("a\nc\n", "a\nb\nb2\nc\n")).toEqual({ added: 2, removed: 0, approx: false });
    expect(countLineChanges("a\nb\nc\n", "c\n")).toEqual({ added: 0, removed: 2, approx: false });
    expect(countLineChanges("", "x\ny\n")).toEqual({ added: 2, removed: 0, approx: false });
  });
  it("改动太大退回估算并标出", () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`).join("\n");
    expect(countLineChanges(a, b, 10)).toEqual({ added: 50, removed: 50, approx: true });
  });
});

describe("图解列宽塌掉的核对", () => {
  it("「动了哪里」套用 ul.checks 两列 → 报出行数；「怎么证明」三列照常", () => {
    const bad = `<ul class="checks"><li><span class="kind">记线索</span><span class="what">先查重</span></li><li><span class="kind">库</span><span class="what">加结论</span></li></ul>`;
    const good = `<ul class="checks"><li><a href="#" data-ref="check:C1">C1</a><span class="kind">自动测试</span><span class="what">x</span></li><li class="gap"><span class="no">—</span><span class="kind">没覆盖</span><span class="what">y</span></li></ul>`;
    expect(squeezedChecks(bad)).toBe(2);
    expect(squeezedChecks(good)).toBe(0);
    expect(squeezedChecks(`<ul class="areas"><li><b>记线索</b><span>先查重</span></li></ul>`)).toBe(0);
  });
});
