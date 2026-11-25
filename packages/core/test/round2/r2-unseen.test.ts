import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedProject } from "../w1/helpers.ts";

/**
 * 第二轮主会话裁决（86 号遗留 2）：自动拍基线保留，但不丢「人开工前没看到」这个信号——
 * 自动拍进基线的检查项里，不在人确认的那张卡上的标「开工前你没看到」，放行门用「开工后加的」那套列出来；
 * 立项卡草案里人确认过的不标；草案之外又加的照旧标出来。
 */
let env: TestEnv;
const A = agent("unseen");
beforeAll(async () => {
  env = await createTestEnv("round2_unseen");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const stmts = (l: string) => [
  { part: "now", text: "看板和放行门各算一遍挡门项", source: { kind: "lead", ref: l } },
  { part: "goal", text: "挡门项只算一次", source: { kind: "lead", ref: l } },
];
const ck = (name: string) => ({ name, category: "unit", criteria: { text: `${name}过` }, run: { commands: ["true"] } });
async function intake(title: string, checks?: unknown[]) {
  const l = (await call(env, "lead_record", { kind: "requirement", text: title, source_type: "conversation", new: true }, A)).data.code as string;
  const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title, leads: [l], intent: { statements: stmts(l), readiness: "ready", reason: "清楚" }, ...(checks ? { checks } : {}) }, A)).data.card as string;
  return (await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN)).data.effects.task as string;
}
const view = async (task: string) => (await call(env, "task_get", { task, detail: "full" }, HUMAN)).data;
const unseenCards = (v: { brief: unknown }) => JSON.stringify(v.brief).match(/开工前你没看到/g)?.length ?? 0;

describe("开工前你没看到", () => {
  it("立项没带草案：第一次 checks_upsert 自动拍基线、约定不降级，放行门把这几项标「开工前你没看到」", async () => {
    const task = await intake("没带草案");
    const u = await call(env, "checks_upsert", { task, checks: [ck("组合表"), ck("类型")] }, A);
    expect(u.data.baseline_auto.unseen).toEqual(["C1", "C2"]);
    expect(u.next.text).toMatch(/其中 C1、C2 人开工前没在卡上看到/);
    const v = await view(task);
    expect(v.start_contract.status).toBe("confirmed");
    expect(v.checks_diff).toMatchObject({ unseen: ["C1", "C2"], added: [] });
    expect(v.brief.attention.wording.filter((x: { label?: string }) => x.label === "开工前你没看到").length + (v.brief.attention.cards ?? []).filter((x: { label?: string }) => x.label === "开工前你没看到").length).toBeGreaterThan(0);
    expect(unseenCards(v)).toBeGreaterThanOrEqual(2);
    // 之后重交一版开始档案（基线重拍），标记照旧带着
    const doc = (await env.db.query("select intent from plan_doc p join task t on t.id = p.task_id where t.code = $1 and p.phase = 'start' order by p.version desc limit 1", [`#${task.split("#")[1]}`])).rows[0].intent;
    await call(env, "plan_submit", { task, phase: "start", intent: { statements: doc.statements, readiness: "ready", reason: "照抄", line: doc.line } }, A);
    expect((await view(task)).checks_diff.unseen).toEqual(["C1", "C2"]);
  });

  it("立项带了草案：人在「怎么验收」里确认过的不标", async () => {
    const task = await intake("带草案", [ck("组合表")]);
    const v = await view(task);
    expect(v.checks_diff.unseen).toBeUndefined();
    expect(unseenCards(v)).toBe(0);
  });

  it("草案之外又加的检查项：标出来（开工后加的）", async () => {
    const task = await intake("草案之外又加", [ck("组合表")]);
    const u = await call(env, "checks_upsert", { task, checks: [ck("架构检查")] }, A);
    expect(u.data.baseline_auto).toBeUndefined();
    const v = await view(task);
    expect(v.checks_diff).toMatchObject({ added: ["C2"] });
    expect(v.checks_diff.unseen).toBeUndefined();
    expect(JSON.stringify(v.brief)).toMatch(/新加检查项 C2/);
  });
});
