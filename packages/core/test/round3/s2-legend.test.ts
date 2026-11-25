import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { parseArchSummary } from "../../src/ports/desk-contract.ts";
import { deepLinkOf, sketchModuleInfo } from "../../src/modules/plan/legend.ts";
import type { ArchSummaryRequest } from "../../src/ports/arch.ts";
import { agent, call, HUMAN, intakeBase, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 第三轮 S2 的 GIX 一侧（89 号 §2 S2）：收到立项草稿 / 开始档案 / 方案档案时调一次 `arch summary`，存进卡 / 方案档案；
 * 图例逐模块：名字、一句话、层、深链（sel=m:<模块>）；新建模块用草图里的 summary、「放在 X 下面」；架构台没接上只给名字、不给链接。
 * 契约按假设：`arch summary --project <id> --ids <a,b> --json` → 数组 `{ id, name, summary, stratum, parent, deepLink }`（D 线定稿后核对）。
 */
let env: TestEnv;
const A = agent("s2");
beforeAll(async () => {
  env = await createTestEnv("round3_s2");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const SKETCH = ["sketch:", "  id: task-s2", "  mount: core.task", "  modules:", "    - id: core.blockers", "      name: 挡门项推导", "      summary: 一处算出挡合入的项和该谁处理", ""].join("\n");
const STRUCT = {
  modules: [
    { id: "core.release", name: "放行汇总" },
    { id: "core.blockers", name: "挡门项推导", change: "add" as const, text: "看板、等你、放行门都属于任务" },
  ],
  sketch: SKETCH,
};
const DESC: Record<string, { name: string; summary: string; stratum: string; parent: string | null }> = {
  "core.release": { name: "放行汇总", summary: "放行门首屏的结论和「能信吗」", stratum: "业务模块", parent: "core.task" },
  "core.task": { name: "任务", summary: "任务的事实与下一步", stratum: "业务模块", parent: null },
};
const fakeDesk = () => {
  const calls: ArchSummaryRequest[] = [];
  env.deps.config.archDesk = { url: "http://localhost:5720/#", projects: { h5player: "gix3" } };
  env.deps.ports.arch.summaryResult = (req) => {
    calls.push(req);
    return { modules: req.ids.filter((id) => DESC[id]).map((id) => ({ id, ...DESC[id]!, deep_link: id === "core.release" ? "#/p/gix3/m/core.release" : null })), error: null };
  };
  return calls;
};
const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true }, A)).data.code as string;
const stmts = (ref: string) => [
  { part: "now", text: "看板和放行门各算一遍", source: { kind: "lead", ref } },
  { part: "goal", text: "只算一次", source: { kind: "inferred" } },
];

describe("契约解析与拼链", () => {
  it("parseArchSummary：认数组和 { modules } 外壳，没 id 的丢掉，认不出为 null", () => {
    expect(parseArchSummary([{ id: "a", name: "甲", summary: "干甲", stratum: { name: "地基" }, parent: "p", deepLink: "#/x" }, { name: "没 id" }])).toEqual([
      { id: "a", name: "甲", summary: "干甲", stratum: "地基", parent: "p", deep_link: "#/x" },
    ]);
    expect(parseArchSummary({ modules: [{ id: "b" }] })).toEqual([{ id: "b", name: "b", summary: null, stratum: null, parent: null, deep_link: null }]);
    expect(parseArchSummary("nope")).toBeNull();
  });
  it("deepLinkOf：绝对地址照用；#/、/#/、/ 拼架构台根；没给按 sel=m:<模块>", () => {
    const r = "http://localhost:5720";
    expect(deepLinkOf(r, "gix3", "a", "https://x/y")).toBe("https://x/y");
    expect(deepLinkOf(r, "gix3", "a", "#/p/gix3?sel=m:a")).toBe("http://localhost:5720/#/p/gix3?sel=m:a");
    expect(deepLinkOf(r, "gix3", "a", "/#/p/gix3")).toBe("http://localhost:5720/#/p/gix3");
    expect(deepLinkOf(r, "gix3", "a", "/p/gix3")).toBe("http://localhost:5720/#/p/gix3");
    expect(deepLinkOf(r, "gix3", "core.plan", null)).toBe("http://localhost:5720/#/p/gix3?sel=m:core.plan");
  });
  it("sketchModuleInfo：草图里模块块的 summary / parent，没写 parent 用 mount", () => {
    expect(sketchModuleInfo(SKETCH, "core.blockers")).toEqual({ summary: "一处算出挡合入的项和该谁处理", parent: "core.task" });
    expect(sketchModuleInfo(SKETCH, "core.none")).toEqual({ summary: null, parent: "core.task" });
    expect(sketchModuleInfo(null, "x")).toEqual({ summary: null, parent: null });
  });
});

describe("立项卡、开始门、放行门都存图例", () => {
  it("立项卡：调一次 arch summary（动到的模块 + 新模块的父模块），图例带一句话、层、深链；新模块用草图的 summary、写放在哪下面", async () => {
    const calls = fakeDesk();
    const l = await lead("S2 图例");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "图例", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card;
    expect(calls).toEqual([{ archProject: "gix3", ids: ["core.release", "core.blockers", "core.task"] }]);
    const lg = (await call(env, "card_get", { card: k, detail: "full" }, HUMAN)).data.start.legend;
    expect(lg).toMatchObject({ connected: true, error: null, overview: "http://localhost:5720/#/p/gix3" });
    expect(lg.modules).toEqual([
      { id: "core.release", name: "放行汇总", change: "touch", summary: "放行门首屏的结论和「能信吗」", stratum: "业务模块", parent: "core.task", parent_name: "任务", deep_link: "http://localhost:5720/#/p/gix3/m/core.release", new_note: null },
      { id: "core.blockers", name: "挡门项推导", change: "add", summary: "一处算出挡合入的项和该谁处理", stratum: null, parent: "core.task", parent_name: "任务", deep_link: null, new_note: "放在「任务」下面：看板、等你、放行门都属于任务" },
    ]);
  });

  it("架构台没接上（arch summary 报错 / 没配）：卡照出，图例只有名字、没有链接", async () => {
    fakeDesk();
    env.deps.ports.arch.summaryResult = () => ({ modules: [], error: "执行机环境没有 ARCH_DESK" });
    const l = await lead("S2 图例没接上");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "图例没接上", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card;
    const lg = (await call(env, "card_get", { card: k, detail: "full" }, HUMAN)).data.start.legend;
    expect(lg).toMatchObject({ connected: false, error: "执行机环境没有 ARCH_DESK", overview: null });
    expect(lg.modules.map((m: Record<string, unknown>) => [m.name, m.summary, m.deep_link])).toEqual([["放行汇总", null, null], ["挡门项推导", null, null]]);
    delete env.deps.config.archDesk;
    const l2 = await lead("S2 图例没配");
    const k2 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "图例没配", leads: [l2], intent: { statements: stmts(l2), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card;
    expect((await call(env, "card_get", { card: k2, detail: "full" }, HUMAN)).data.start.legend).toMatchObject({ connected: false, error: expect.stringMatching(/没配架构台/) });
    // 不改结构的：没有图例，也不调架构台
    const calls = fakeDesk();
    const l3 = await lead("S2 不改结构");
    const k3 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "不改结构", leads: [l3], intent: { statements: stmts(l3), readiness: "ready", reason: "清楚" } }, A)).data.card;
    expect((await call(env, "card_get", { card: k3, detail: "full" }, HUMAN)).data.start.legend).toBeNull();
    expect(calls).toEqual([]);
  });

  it("开始门卡存图例；方案档案按开工约定的落点再查一次，放行门 brief.legend 读它", async () => {
    const calls = fakeDesk();
    seedIssue(env, 701, { title: "S2 开始门图例" });
    await call(env, "task_open", { task: "#701" });
    const sc = (await call(env, "plan_submit", { task: "#701", phase: "start", intent: { statements: stmts("#701"), readiness: "needs_alignment", reason: "要对齐", structure: STRUCT } }, A)).data.start_card;
    expect((await call(env, "card_get", { card: sc, detail: "full" }, HUMAN)).data.start.legend.modules).toHaveLength(2);
    await call(env, "card_decide", { card: sc, decision: "confirm", via: "ui" }, HUMAN);
    await call(env, "plan_submit", { task: "#701", body: "方案", impact_paths: ["packages/core/**"], outcome: "挡门项只算一次", no_explain: "改动小" }, A);
    expect(calls).toHaveLength(2);
    const pd = (await env.db.query("select arch_legend from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 701 and p.phase = 'plan'")).rows[0].arch_legend;
    expect(pd.modules.map((m: { id: string }) => m.id)).toEqual(["core.release", "core.blockers"]);
    const v = (await call(env, "task_get", { task: "#701", detail: "full" }, HUMAN)).data;
    expect(v.brief.legend.modules[0]).toMatchObject({ name: "放行汇总", deep_link: "http://localhost:5720/#/p/gix3/m/core.release" });
  });
});
