import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { parseArchSummary } from "../../src/ports/desk-contract.ts";
import { deepLinkOf, sketchModuleInfo } from "../../src/modules/plan/legend.ts";
import type { ArchSummaryRequest } from "../../src/ports/arch.ts";
import { agent, call, HUMAN, intakeBase, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 第三轮 S2 的 GIX 一侧（89 号 §2 S2）：收到立项草稿 / 开始档案 / 方案档案时调一次 `arch summary`，存进卡 / 方案档案；
 * 图例逐模块：名字、一句话、层、深链（sel=m:<模块>）；新建模块用草图里的 summary、「放在 X 下面」；架构台没接上只给名字、不给链接。
 * 契约：20 号「第三轮补充」S2（desk-r3 定稿）：`{ home, modules: [{ id, found, planned, name, summary, stratum, parent, deepLink, anchor }], unknown }`；带草图时约定新建的模块由架构台按草图返回。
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
const BIZ = { id: "core", name: "业务模块", parent: "gix3" };
/** 按契约 S2.2 造的 arch summary 输出（core.release 在描述里；core.blockers 只在草图里 → planned，深链选中祖先「任务」） */
const DESC: Record<string, Record<string, unknown>> = {
  "core.release": { found: true, planned: false, name: "放行汇总", summary: "放行门首屏的结论和「能信吗」", summaryPending: false, stratum: BIZ, strata: [BIZ], parent: { id: "core.task", name: "任务" }, deepLink: "/#/p/gix3?level=core.task&sel=m:core.release", anchor: null },
  "core.blockers": { found: true, planned: true, name: "挡门项推导", summary: "一处算出挡合入的项和该谁处理（架构台按草图）", summaryPending: false, stratum: BIZ, strata: [BIZ], parent: { id: "core.task", name: "任务" }, deepLink: "/#/p/gix3?sel=m:core.task", anchor: { id: "core.task", name: "任务" } },
};
const fakeDesk = () => {
  const calls: ArchSummaryRequest[] = [];
  env.deps.config.archDesk = { url: "http://localhost:5720/#", projects: { h5player: "gix3" } };
  env.deps.ports.arch.summaryResult = (req) => {
    calls.push(req);
    const json = { schemaVersion: 1, kind: "arch.summary", project: "gix3", home: "/#/p/gix3", modules: req.ids.map((id) => (DESC[id] ? { id, ...DESC[id] } : { id, found: false, planned: false, name: null })), unknown: req.ids.filter((id) => !DESC[id]) };
    const r = parseArchSummary(json)!;
    return { modules: r.modules, home: r.home, error: null };
  };
  return calls;
};
const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true }, A)).data.code as string;
const stmts = (ref: string) => [
  { part: "now", text: "看板和放行门各算一遍", source: { kind: "lead", ref } },
  { part: "goal", text: "只算一次", source: { kind: "inferred" } },
];

describe("契约解析与拼链", () => {
  it("parseArchSummary：按契约 S2.2 读 home、stratum / parent 对象、planned；found: false 和没 id 的丢掉；也认裸数组；认不出为 null", () => {
    expect(parseArchSummary({ home: "/#/p/gix3", modules: [{ id: "core.release", ...DESC["core.release"] }, { id: "x.nope", found: false, name: null }, { name: "没 id" }], unknown: ["x.nope"] })).toEqual({
      home: "/#/p/gix3",
      modules: [{ id: "core.release", name: "放行汇总", summary: "放行门首屏的结论和「能信吗」", stratum: "业务模块", parent: "core.task", parent_name: "任务", planned: false, deep_link: "/#/p/gix3?level=core.task&sel=m:core.release" }],
    });
    expect(parseArchSummary([{ id: "b", parent: "p", stratum: "地基" }])).toEqual({ home: null, modules: [{ id: "b", name: "b", summary: null, stratum: "地基", parent: "p", parent_name: null, planned: false, deep_link: null }] });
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
  it("立项卡：调一次 arch summary（动到的模块，带上草图），图例带一句话、层、深链；新模块用架构台按草图给的一句话、写放在哪下面", async () => {
    const calls = fakeDesk();
    const l = await lead("S2 图例");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "图例", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card;
    expect(calls).toEqual([{ archProject: "gix3", ids: ["core.release", "core.blockers"], sketch: SKETCH }]);
    const lg = (await call(env, "card_get", { card: k, detail: "full" }, HUMAN)).data.start.legend;
    expect(lg).toMatchObject({ connected: true, error: null, overview: "http://localhost:5720/#/p/gix3" });
    expect(lg.modules).toEqual([
      { id: "core.release", name: "放行汇总", change: "touch", summary: "放行门首屏的结论和「能信吗」", stratum: "业务模块", parent: "core.task", parent_name: "任务", deep_link: "http://localhost:5720/#/p/gix3?level=core.task&sel=m:core.release", new_note: null },
      { id: "core.blockers", name: "挡门项推导", change: "add", summary: "一处算出挡合入的项和该谁处理（架构台按草图）", stratum: "业务模块", parent: "core.task", parent_name: "任务", deep_link: "http://localhost:5720/#/p/gix3?sel=m:core.task", new_note: "放在「任务」下面：看板、等你、放行门都属于任务" },
    ]);
  });

  it("接上架构台时名字以架构台为准（智能体写错名字也不会带到图例里）", async () => {
    fakeDesk();
    const l = await lead("S2 名字以架构台为准");
    const st = { ...STRUCT, modules: [{ id: "core.release", name: "任务" }, STRUCT.modules[1]!] };
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "名字", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: st } }, A)).data.card;
    expect((await call(env, "card_get", { card: k, detail: "full" }, HUMAN)).data.start.legend.modules[0].name).toBe("放行汇总");
  });

  it("架构台只查到一部分：找不到的模块（found: false）只给名字、没有链接；新模块草图里的 summary 兜底", async () => {
    fakeDesk();
    const keep = DESC["core.blockers"]!;
    delete DESC["core.blockers"];
    try {
      const l = await lead("S2 图例部分");
      const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "图例部分", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card;
      const m = (await call(env, "card_get", { card: k, detail: "full" }, HUMAN)).data.start.legend.modules[1];
      expect(m).toMatchObject({ name: "挡门项推导", summary: "一处算出挡合入的项和该谁处理", deep_link: null, new_note: "放在「core.task」下面：看板、等你、放行门都属于任务" });
    } finally {
      DESC["core.blockers"] = keep;
    }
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
    expect(v.brief.legend.modules[0]).toMatchObject({ name: "放行汇总", deep_link: "http://localhost:5720/#/p/gix3?level=core.task&sel=m:core.release" });
  });
});
