import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/**
 * 第二轮 R1：立项卡就是开始门（85 号 §2 R1、§4 新行为测试第 1 条）。
 * - intake_draft 带检查项草案（同 checks_upsert 一项）；立项卡上有「怎么验收」和结构条文、落点；
 * - 人确认后任务建好，检查项按卡上的编号建成，拍进约定的检查项基线，约定是「你确认过的」；
 * - 不带草案的老写法照旧。
 */

let env: TestEnv;
const A = agent("r1");
beforeAll(async () => {
  env = await createTestEnv("round2_r1");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const SKETCH = ["sketch:", "  id: task-r1", "  mount: core", "  modules:", "    - id: core.blockers", "      name: 挡门项推导", ""].join("\n");
const STRUCT = {
  modules: [
    { id: "core.task", name: "任务" },
    { id: "core.blockers", name: "挡门项推导", change: "add" as const },
  ],
  links: [{ from: "core.release", to: "core.blockers" }],
  sketch: SKETCH,
};
const stmts = (lead: string) => [
  { part: "now", text: "看板和放行门各算一遍挡门项", source: { kind: "lead", ref: lead } },
  { part: "goal", text: "挡门项只算一次", source: { kind: "lead", ref: lead } },
  { part: "done", text: "C1：状态组合表全过", source: { kind: "lead", ref: lead } },
];
const CHECKS = [
  { name: "状态组合表", category: "unit", criteria: { text: "组合表全过" }, run: { commands: ["pnpm -r test"] } },
  { name: "架构检查", category: "architecture", criteria: { text: "gate 绿" }, run: { commands: ["arch gate --project gix3"] } },
  { name: "人看一眼等你", category: "manual", criteria: { text: "等你里一条" } },
];
const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true }, A)).data.code as string;
const taskCode = (ref: string) => `#${ref.split("#")[1]}`;
/** 最新一版开始档案的基线（放行门对照的就是它） */
const baselineOf = async (ref: string) =>
  ((await env.db.query("select checks_baseline from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.phase = 'start' order by p.version desc limit 1", [taskCode(ref)])).rows[0]?.checks_baseline ?? []).map((c: { code: string }) => c.code);

describe("立项带检查项草案", () => {
  it("卡上有「怎么验收」（C1..、名字、类别、取证命令）和结构条文 a1..、落点；确认后检查项和基线都在、约定是「你确认过的」", async () => {
    const l = await lead("挡门项只算一次（带草案）");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "挡门项只算一次", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT }, checks: CHECKS }, A);
    const k = d.data.card as string;
    // 「怎么算做到」写的 C1 按草案编号核：不报上层编号对不上
    expect(d.data.upper_lint).toMatchObject({ ok: true });
    const g = (await call(env, "card_get", { card: k }, HUMAN)).data;
    expect(g.start.items.map((x: { id: string }) => x.id)).toEqual(["s1", "s2", "s3", "a1", "a2"]);
    expect(g.start.landing).toMatchObject({ modules: [{ name: "任务", change: "touch" }, { name: "挡门项推导", change: "add" }], sketch: true });
    expect(g.start.accept.checks).toEqual([
      { code: "C1", name: "状态组合表", category: "unit", category_label: "单测", when: "pre_merge", criteria: "组合表全过", run: ["pnpm -r test"], scenario_ref: null },
      { code: "C2", name: "架构检查", category: "architecture", category_label: "架构检查", when: "pre_merge", criteria: "gate 绿", run: ["arch gate --project gix3"], scenario_ref: null },
      { code: "C3", name: "人看一眼等你", category: "manual", category_label: "人工看", when: "pre_merge", criteria: "等你里一条", run: null, scenario_ref: null },
    ]);
    expect(g.start.accept.note).toMatch(/开工后智能体还能增改检查项，不再找你确认；放行门会标出开工后加的、改过的/);

    const ok = await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN);
    const task = ok.data.effects.task as string;
    const v = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v.start_contract).toMatchObject({ status: "confirmed", card: k });
    expect(v.start_contract.items.map((x: { id: string; origin: string }) => `${x.id}:${x.origin}`)).toEqual(["s1:you", "s2:you", "s3:you", "a1:you", "a2:you"]);
    expect(v.start_contract.landing).toMatchObject({ sketch: true, sketch_stale: false });
    const cs = (await env.db.query(`select c.code, c.name, c.category, c.criteria->'run' as run from "check" c join task t on t.id = c.task_id where t.code = $1 and c.status = 'active' order by c.code`, [taskCode(task)])).rows;
    expect(cs.map((c) => `${c.code}:${c.name}`)).toEqual(["C1:状态组合表", "C2:架构检查", "C3:人看一眼等你"]);
    expect(cs[0].run).toEqual({ commands: ["pnpm -r test"] });
    expect(v.checks_diff).toEqual({ baseline_version: v.start_contract.doc_version, added: [], removed: [], changed: [] });
    // 约定的那版档案带结构（第二轮前漏了）
    const doc = (await env.db.query("select intent, checks_baseline from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.version = $2", [taskCode(task), v.start_contract.doc_version])).rows[0];
    expect(doc.intent.structure.sketch).toBe(SKETCH);
    expect(doc.checks_baseline.map((c: { code: string }) => c.code)).toEqual(["C1", "C2", "C3"]);

    // 领取后改检查项：照旧 checks_upsert，不重开开始门、不再自动拍；放行门标出改过的
    const u = await call(env, "checks_upsert", { task, checks: [{ code: "C3", name: "人看一眼等你", category: "manual", criteria: { text: "等你里只有一条" } }] }, A);
    expect(u.data.baseline_auto).toBeUndefined();
    const v2 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v2.checks_diff.changed).toEqual([expect.objectContaining({ code: "C3", field: "criteria" })]);
    expect(v2.start_contract.status).toBe("confirmed");
    expect((await env.db.query("select count(*)::int as n from card c join task t on t.id = c.task_id where t.code = $1 and c.type = 'start'", [taskCode(task)])).rows[0].n).toBe(0);
  });

  it("卡上列过结构条文：确认后再加一条连线照旧算「确认后改过」（L-88 只放过老卡）", async () => {
    const l = await lead("挡门项只算一次（加连线）");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "加连线", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT }, checks: CHECKS.slice(0, 1) }, A)).data.card as string;
    const task = (await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN)).data.effects.task as string;
    const c0 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data.start_contract;
    const doc = (await env.db.query("select intent from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.version = $2", [taskCode(task), c0.doc_version])).rows[0].intent;
    const st2 = { ...doc.structure, links: [...doc.structure.links, { from: "core.view", to: "core.blockers" }] };
    await call(env, "plan_submit", { task, phase: "start", intent: { statements: doc.statements, readiness: "ready", reason: "加一条线", line: doc.line, structure: st2 } }, A);
    const c1 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data.start_contract;
    expect(c1.status).toBe("unreviewed");
    expect(c1.changed_after_confirm.changed).toEqual(["a3"]);
  });

  it("人在卡上改写一条结构条文：回写进约定的结构（同开始门卡）", async () => {
    const l = await lead("挡门项只算一次（改写）");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "改写", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT }, checks: CHECKS.slice(0, 1) }, A)).data.card as string;
    const task = (await call(env, "card_decide", { card: k, decision: "confirm", via: "cli", revisions: [{ id: "a2", mode: "rep", text: "放行汇总读挡门项清单" }] }, HUMAN)).data.effects.task as string;
    const c = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data.start_contract;
    expect(c.items.find((x: { id: string }) => x.id === "a2")).toMatchObject({ origin: "you", text: "放行汇总读挡门项清单" });
    expect(c.landing).toMatchObject({ sketch_stale: true, revisions: [expect.objectContaining({ id: "a2", mode: "rep", card: k })] });
  });

  it("不出卡直接建任务（人明说就做）：检查项照建，进第一版开始档案的基线", async () => {
    const l = await lead("挡门项只算一次（直接建）");
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "直接建", leads: [l], decided_reason: "就这么做", intent: { statements: stmts(l), readiness: "ready", reason: "清楚" }, checks: CHECKS.slice(0, 2) }, A)).data;
    expect(d.task).toMatch(/#\d+$/);
    const v = (await call(env, "task_get", { task: d.task, detail: "full" }, HUMAN)).data;
    expect(await baselineOf(d.task)).toEqual(["C1", "C2"]);
    expect(v.checks_diff).toMatchObject({ added: [], removed: [], changed: [] });
  });

  it("草案不合规当场拒：带 code、人工看带命令、回归场景不存在", async () => {
    const l = await lead("挡门项只算一次（拒）");
    const go = (checks: unknown[]) => raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "拒", leads: [l], checks }, A);
    expect(await go([{ code: "C1", name: "x", category: "unit", criteria: { text: "x" } }])).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/带了 code/) });
    expect(await go([{ name: "x", category: "manual", criteria: { text: "x" }, run: { commands: ["true"] } }])).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/不能登记执行命令/) });
    expect(await go([{ name: "x", category: "regression", scenario_ref: "↺R9", criteria: { text: "x" } }])).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/回归场景/) });
    // 拒了不出卡、线索还在待立项
    expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.lead?.status ?? (await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("pending");
  });
});

describe("不带草案的老写法照旧", () => {
  it("卡上没有「怎么验收」（accept 为 null）；确认后约定照旧、没有检查项", async () => {
    const l = await lead("老写法立项");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "老写法", leads: [l], intent: { statements: stmts(l).slice(0, 2), readiness: "ready", reason: "清楚" } }, A)).data.card as string;
    const g = (await call(env, "card_get", { card: k }, HUMAN)).data;
    expect(g.start.accept).toBeNull();
    expect(g.start.landing).toBeNull();
    const task = (await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN)).data.effects.task as string;
    const v = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v.start_contract.status).toBe("confirmed");
    expect(await baselineOf(task)).toEqual([]);
  });
});
