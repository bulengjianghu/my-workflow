import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/** gix#10011 C2：线索 = 原话 + 当前结论，改前可追溯 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_conclusion");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("原话 + 当前结论", () => {
  it("改结论：原话保留，历史可查", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "录线索太随意，要不要讨论确认后才录", source_type: "conversation" }, agent("U"))).data.code as string;
    await call(env, "lead_amend", { lead: l, conclusion: "讨论中途不录，收尾确认清单" }, agent("U"));
    const r = await call(env, "lead_amend", { lead: l, conclusion: "可以随手记，录前查重；有新结论改写结论" }, agent("U"));
    expect(r.data).toMatchObject({ text: "录线索太随意，要不要讨论确认后才录", conclusion: "可以随手记，录前查重；有新结论改写结论" });
    const g = (await call(env, "lead_get", { lead: l }, HUMAN)).data;
    expect(g.text).toBe("录线索太随意，要不要讨论确认后才录");
    expect(g.conclusion).toBe("可以随手记，录前查重；有新结论改写结论");
    expect(g.history.map((h: { action: string }) => h.action)).toEqual(["lead.record", "lead.amend", "lead.amend"]);
    expect(g.history[1].before.conclusion).toBeNull();
    expect(g.history[2].before.conclusion).toBe("讨论中途不录，收尾确认清单");
    expect(g.history[2].changes.conclusion).toBe("可以随手记，录前查重；有新结论改写结论");
    const list = (await call(env, "lead_list", {}, HUMAN)).data.leads.find((x: { code: string }) => x.code === l);
    expect(list.conclusion).toBe("可以随手记，录前查重；有新结论改写结论");
  });

  it("立项时 issue 描述带当前结论", async () => {
    const l = (await call(env, "lead_record", { kind: "defect", text: "设置页的语言按钮点了没反应", conclusion: "只在 Safari 17 出现，先修按钮事件", source_type: "conversation" }, agent("U"))).data.code as string;
    const card = (await call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "设置页语言按钮", leads: [l] }, agent("U"))).data.card as string;
    const pl = (await env.db.query("select payload from card where code = $1", [card])).rows[0].payload;
    expect(pl.leads[0].conclusion).toBe("只在 Safari 17 出现，先修按钮事件");
    const done = await call(env, "card_decide", { card, decision: "confirm", via: "cli" }, HUMAN);
    const iid = Number(String(done.data.task).split("#")[1]);
    const iss = await env.deps.ports.gitlab.getIssue("web/h5player", iid);
    expect(iss!.description).toContain("设置页的语言按钮点了没反应");
    expect(iss!.description).toContain("当前结论：只在 Safari 17 出现，先修按钮事件");
    // 已并入的线索不能再改，提示走并入
    const e = await raw(env, "lead_amend", { lead: l, conclusion: "x" }, agent("U"));
    expect(e).toMatchObject({ ok: false, code: "lead_not_pending" });
  });
});
