import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/**
 * 第二轮 R2：不再整份重交（85 号 §2 R2、§4 新行为测试）。
 * - 没带检查项草案的立项约定，第一次 checks_upsert 自动拍基线、不降级（Q3）；
 * - 判「确认后改过」只比人在卡上看到过的条文（老立项卡没显示结构条文，L-88）；
 * - plan_submit patch 只交改动，服务端合成完整快照（Q4）；
 * - lead_not_pending 返回带占着线索的那张卡的摘要。
 */

let env: TestEnv;
const A = agent("r2");
beforeAll(async () => {
  env = await createTestEnv("round2_r2");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const SKETCH = ["sketch:", "  id: task-r2", "  mount: core", "  modules:", "    - id: core.blockers", "      name: 挡门项推导", ""].join("\n");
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
];

/** 立项（带结构约定、不带检查项草案）→ 人确认；模拟第二轮之前的老立项卡：卡上只列任务模型条文 */
async function oldIntakeTask(title: string, o: { stripStruct: boolean }) {
  const l = (await call(env, "lead_record", { kind: "requirement", text: title, source_type: "conversation", new: true }, A)).data.code as string;
  const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title, leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚", structure: STRUCT } }, A)).data.card as string;
  if (o.stripStruct) {
    const p = (await env.db.query("select payload from card where code = $1", [k])).rows[0].payload;
    const items = (p.items as Array<{ id: string }>).filter((x) => !/^a\d+$/.test(x.id));
    await env.db.query("update card set payload = payload || $2::jsonb where code = $1", [k, JSON.stringify({ items, landing: null })]);
  }
  const ok = await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN);
  return { lead: l, card: k, task: ok.data.effects.task as string };
}

describe("检查项基线自动拍（Q3）", () => {
  it("立项约定没有基线：第一次 checks_upsert 拍进基线、约定仍是「你确认过的」、放行门不算开工后加的；之后再加的照旧标出", async () => {
    const { task } = await oldIntakeTask("挡门项只算一次 A", { stripStruct: false });
    const v0 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v0.start_contract.status).toBe("confirmed");
    const before = (await env.db.query("select count(*)::int as n from plan_doc p join task t on t.id = p.task_id where t.code = $1", [`#${task.split("#")[1]}`])).rows[0].n;

    const u = await call(env, "checks_upsert", { task, checks: [{ name: "状态组合表", category: "unit", criteria: { text: "组合表全过" }, run: { commands: ["pnpm test"] } }, { name: "类型", category: "unit", criteria: { text: "typecheck 过" } }] }, A);
    expect(u.data.baseline_auto).toEqual({ version: expect.any(Number), from: v0.start_contract.doc_version, checks: ["C1", "C2"], unseen: ["C1", "C2"] });
    expect(u.next.text).toMatch(/拍进基线（约定不变，不用你重交开始档案）/);
    // GIX 照抄追加一版（记录人 system:baseline），智能体不用重交；约定不降级
    const after = (await env.db.query("select count(*)::int as n from plan_doc p join task t on t.id = p.task_id where t.code = $1", [`#${task.split("#")[1]}`])).rows[0].n;
    expect(after).toBe(before + 1);
    const by = (await env.db.query("select p.created_by, p.checks_baseline from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.version = $2", [`#${task.split("#")[1]}`, u.data.baseline_auto.version])).rows[0];
    expect(by.created_by).toBe("system:baseline");
    expect(by.checks_baseline.map((c: { code: string }) => c.code)).toEqual(["C1", "C2"]);
    const v1 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v1.start_contract).toMatchObject({ status: "confirmed", doc_version: v0.start_contract.doc_version });
    expect(v1.checks_diff).toEqual({ baseline_version: u.data.baseline_auto.version, unseen: ["C1", "C2"], added: [], removed: [], changed: [] });
    expect(v1.start_contract.changed_after_confirm).toBeNull();
    const ev = (await env.db.query("select payload from event where action = 'checks.baseline_auto'")).rows.map((r) => r.payload);
    expect(ev).toEqual([expect.objectContaining({ task: expect.any(String), from: [], to: ["C1", "C2"], unseen: ["C1", "C2"], from_version: v0.start_contract.doc_version })]);

    // 有了基线以后：再加的照旧算「开工后加的」，不再自动拍
    const u2 = await call(env, "checks_upsert", { task, checks: [{ name: "架构检查", category: "architecture", criteria: { text: "gate 绿" } }] }, A);
    expect(u2.data.baseline_auto).toBeUndefined();
    const v2 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
    expect(v2.checks_diff.added).toEqual(["C3"]);
    expect(v2.start_contract.status).toBe("confirmed");
  });

  it("还没有开始档案的任务：checks_upsert 照旧，不拍", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "无约定", source_type: "conversation", new: true }, A)).data.code as string;
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "无约定", leads: [l], decided_reason: "人说就做" }, A)).data;
    const u = await call(env, "checks_upsert", { task: k.task, checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }] }, A);
    expect(u.data.baseline_auto).toBeUndefined();
  });
});

describe("L-88：只比人在卡上看到过的条文", () => {
  it("老立项卡没显示结构条文：智能体照抄条文、补上结构重交，约定仍是「你确认过的」，落点取补上的那版", async () => {
    const { task } = await oldIntakeTask("挡门项只算一次 B", { stripStruct: true });
    const c0 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data.start_contract;
    expect(c0.status).toBe("confirmed");
    const doc = (await env.db.query("select intent from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.version = $2", [`#${task.split("#")[1]}`, c0.doc_version])).rows[0].intent;
    // 第二轮前确认时 base 不带结构：这里补交一版（照抄条文 + 结构）
    await call(env, "plan_submit", { task, phase: "start", intent: { statements: doc.statements, readiness: "ready", reason: "照抄", line: doc.line, structure: STRUCT } }, A);
    const c1 = (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data.start_contract;
    expect(c1.status).toBe("confirmed");
    expect(c1.status_label).toBe("你确认过的");
    expect(c1.changed_after_confirm).toBeNull();
    expect(c1.landing).toMatchObject({ sketch: true });
  });

});

describe("plan_submit patch（Q4）", () => {
  const dev = (what: string, actual: string) => ({ what, agreed: "约定", actual, why: "原因" });
  it("只改 outcome / 追加或按 what 改偏离：版本加一，其余沿用上一版，历史是完整快照", async () => {
    const { task } = await oldIntakeTask("挡门项只算一次 D", { stripStruct: false });
    const v1 = (await call(env, "plan_submit", { task, body: "方案正文", impact_paths: ["src/a/**"], outcome: "看板和门说的一样", deviations: [dev("下一步按头提交判", "按头提交")], areas: [{ name: "推导", paths: ["src/a/**"] }], no_explain: "小改动" }, A)).data;
    const p2 = await call(env, "plan_submit", { task, patch: true, outcome: "等你里不再出两条" }, A);
    expect(p2.data.version).toBe(v1.version + 1);
    expect(p2.data.patched).toEqual({ from: v1.version, fields: ["outcome"], deviations: { replaced: [], added: [] } });
    expect(p2.next.text).toMatch(/只交改动：改了 outcome/);
    const p3 = await call(env, "plan_submit", { task, patch: true, deviations: [dev("下一步按头提交判", "按头提交，审核修过"), dev("测试补类型", "补了")] }, A);
    expect(p3.data.patched.deviations).toEqual({ replaced: ["下一步按头提交判"], added: ["测试补类型"] });
    const rows = (await env.db.query("select p.version, p.body, p.impact_paths, p.outcome, p.deviations, p.areas, p.no_explain from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.phase = 'plan' order by p.version", [`#${task.split("#")[1]}`])).rows;
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({ body: "方案正文", impact_paths: ["src/a/**"], outcome: "等你里不再出两条", areas: [{ name: "推导" }], no_explain: "小改动" });
    expect(rows[1].deviations).toEqual([expect.objectContaining({ what: "下一步按头提交判", actual: "按头提交" })]);
    expect(rows[2]).toMatchObject({ body: "方案正文", outcome: "等你里不再出两条" });
    expect(rows[2].deviations.map((d: { what: string; actual: string }) => `${d.what}=${d.actual}`)).toEqual(["下一步按头提交判=按头提交，审核修过", "测试补类型=补了"]);
  });

  it("没有方案档案 / 开始档案不能 patch；不带 patch 行为不变", async () => {
    const { task } = await oldIntakeTask("挡门项只算一次 E", { stripStruct: false });
    expect(await raw(env, "plan_submit", { task, patch: true, outcome: "x" }, A)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/还没有方案档案/) });
    expect(await raw(env, "plan_submit", { task, phase: "start", patch: true, intent: { statements: [{ part: "goal", text: "x", source: { kind: "inferred" } }], readiness: "ready", reason: "r" } }, A)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "plan_submit", { task, outcome: "x" }, A)).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/正文/) });
  });
});

describe("lead_not_pending 带占着线索的卡", () => {
  it("线索已在另一张待定立项卡里：返回卡号、标题、状态、条文要点、提交时间，提示带 card 重写", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "占着的线索", source_type: "conversation", new: true }, A)).data.code as string;
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "旧立项", leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "r" } }, A)).data.card as string;
    const e = await raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "新立项", leads: [l] }, A);
    expect(e).toMatchObject({ ok: false, code: "lead_not_pending", hint: expect.stringContaining(`card: ${k}`) });
    const d = (e as { details: { lead: string; card: Record<string, unknown> } }).details;
    expect(d.lead).toBe(l);
    expect(d.card).toMatchObject({ code: k, title: "旧立项", status: "pending", status_label: "等人确认", leads: [l], items: [{ id: "s1", part: "now" }, { id: "s2", part: "goal", gist: "挡门项只算一次" }] });
    expect(d.card.created_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    // 别的错误信封不带 details（旧行为不变）
    expect(await raw(env, "intake_draft", { ...intakeBase, card: "K-9999", kind: "requirement", title: "x" }, A)).not.toHaveProperty("details");
  });
});
