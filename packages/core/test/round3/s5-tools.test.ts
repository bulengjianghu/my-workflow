import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allTools } from "../../src/index.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedProject } from "../w1/helpers.ts";

/**
 * 第三轮 S5（89 号 §2 S5 前两条）：
 * - 智能体标 decided: true 必须带 decided_quote（人的原话），否则拒收；人自己标不用带；原话记在事件里；
 * - lead_withdraw / lead_get 的 MCP 返回不回显全文（HTTP 不变）。
 */
let env: TestEnv;
const A = agent("s5");
beforeAll(async () => {
  env = await createTestEnv("round3_s5");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const tool = (name: string) => allTools().find((t) => t.name === name)!;
const mcpOf = async (name: string, data: unknown, rawIn: Record<string, unknown> = {}) => tool(name).mcpResult!(data, rawIn, {} as never);

describe("decided 必带人的原话", () => {
  it("智能体 decided: true 不带 decided_quote → bad_input；带了照记，原话进事件", async () => {
    const bad = await raw(env, "lead_record", { kind: "requirement", text: "S5 线索一", source_type: "conversation", new: true, decided: true }, A);
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
    expect((bad as { hint: string }).hint).toMatch(/decided_quote/);
    const ok = await call(env, "lead_record", { kind: "requirement", text: "S5 线索一", source_type: "conversation", new: true, decided: true, decided_quote: "这个就做" }, A);
    expect(ok.data.decided).toBe(true);
    const ev = await env.db.query("select payload from event where action = 'lead.record' and payload->>'lead' = $1", [ok.data.code]);
    expect(ev.rows[0].payload.decided_quote).toBe("这个就做");
  });
  it("旧写法照收：不标 decided、decided: false、人标 decided 都不用带原话", async () => {
    await call(env, "lead_record", { kind: "requirement", text: "S5 线索二", source_type: "conversation", new: true }, A);
    await call(env, "lead_record", { kind: "requirement", text: "S5 线索三", source_type: "conversation", new: true, decided: false }, A);
    const h = await call(env, "lead_record", { kind: "requirement", text: "S5 线索四", source_type: "conversation", decided: true }, HUMAN);
    expect(h.data.decided).toBe(true);
  });
  it("lead_amend 同样：智能体改成 decided 要带原话", async () => {
    const l = (await call(env, "lead_record", { kind: "defect", text: "S5 线索五", source_type: "conversation", new: true }, A)).data.code;
    expect(await raw(env, "lead_amend", { lead: l, decided: true }, A)).toMatchObject({ ok: false, code: "bad_input" });
    const r = await call(env, "lead_amend", { lead: l, decided: true, decided_quote: "做吧" }, A);
    expect(r.data.decided).toBe(true);
  });
});

describe("MCP 返回瘦身", () => {
  it("lead_withdraw 只回编号和状态", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "S5 要撤回的线索，原话很长很长", conclusion: "结论也长", source_type: "conversation", new: true }, A)).data.code;
    const r = await call(env, "lead_withdraw", { lead: l, reason: "不要了" }, A);
    expect(r.data.text).toBeTruthy(); // HTTP 照旧
    expect(await mcpOf("lead_withdraw", r.data)).toEqual({ code: l, status: "withdrawn" });
  });
  it("lead_get 给原话、结论、历史摘要（不带改前改后全文）；detail: full 给全量", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "S5 有历史的线索", source_type: "conversation", new: true }, A)).data.code;
    await call(env, "lead_amend", { lead: l, conclusion: "新结论" }, A);
    const g = await call(env, "lead_get", { lead: l }, A);
    expect(g.data.history[1].before).toBeTruthy();
    const slim = (await mcpOf("lead_get", g.data)) as Record<string, unknown> & { history: Array<Record<string, unknown>> };
    expect(slim).toMatchObject({ code: l, text: "S5 有历史的线索", conclusion: "新结论", status: "pending" });
    expect(slim.history.map((h) => h.label)).toEqual(["录入", "改写"]);
    expect(slim.history[1]).toEqual({ at: g.data.history[1].at, by: g.data.history[1].by, label: "改写", changed: ["conclusion"] });
    expect(JSON.stringify(slim)).not.toMatch(/"before"|"payload"/);
    expect(await mcpOf("lead_get", g.data, { detail: "full" })).toBe(g.data);
  });
});
