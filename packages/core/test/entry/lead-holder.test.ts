import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allTools } from "../../src/index.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10033（L-98）：线索被待定的卡占着时，看线索（lead_get / lead_list）就写明卡号，
 * 智能体写草稿前就知道，不用写完整份草稿、交的时候才被 lead_not_pending 挡住。
 * 判据同 intake_draft / lead_merge 挡人的那一步：立项卡等人确认或被退回重写、回开始门提案等人授权。
 */
let env: TestEnv;
const A = agent("l98");
beforeAll(async () => {
  env = await createTestEnv("entry_lead_holder");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const tool = (name: string) => allTools().find((t) => t.name === name)!;
const mcpOf = async (name: string, data: unknown) => tool(name).mcpResult!(data, {}, {} as never) as Record<string, unknown>;
const lead = async (text: string) => (await call(env, "lead_record", { kind: "defect", text, source_type: "conversation", new: true }, HUMAN)).data.code as string;
const get = async (l: string) => call(env, "lead_get", { lead: l }, A);
const row = async (l: string) => ((await call(env, "lead_list", { status: ["pending"] }, A)).data.leads as Array<Record<string, unknown>>).find((x) => x.code === l)!;
const draft = (leads: string[], card?: string) =>
  call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "看线索写明卡号", leads, ...(card ? { card } : {}) }, A);

describe("看线索时写明占着它的卡", () => {
  it("进卡前：in_card 为空、状态「待立项」", async () => {
    const l = await lead("L98 进卡前");
    const g = await get(l);
    expect(g.data).toMatchObject({ status: "pending", status_label: "待立项", in_card: null });
    expect(await row(l)).toMatchObject({ status_label: "待立项", in_card: null });
  });

  it("在立项卡里：lead_get / lead_list 都给卡号，状态写「在立项卡 K-n 里」，MCP 摘要也带，next 说先看那张卡", async () => {
    const l = await lead("L98 在卡里");
    const other = await lead("L98 不在卡里的旁边一条");
    const k = (await draft([l])).data.card as string;
    const g = await get(l);
    const want = { code: k, type: "intake", status_label: `在立项卡 ${k} 里（等人确认）` };
    expect(g.data).toMatchObject({ status: "pending", status_label: `待立项 · 在立项卡 ${k} 里（等人确认）`, in_card: want });
    expect((await mcpOf("lead_get", g.data)).in_card).toEqual(want);
    expect(g.next.text).toContain(`card: ${k}`);
    expect(await row(l)).toMatchObject({ status_label: `待立项 · 在立项卡 ${k} 里（等人确认）`, in_card: want });
    expect(await row(other)).toMatchObject({ status_label: "待立项", in_card: null });
  });

  it("被退回重写也算占着；带 card 重写时拿掉这条 → 旧卡作废，线索回到「待立项」", async () => {
    const l = await lead("L98 退回");
    const keep = await lead("L98 留在卡里");
    const k = (await draft([l, keep])).data.card as string;
    await call(env, "card_decide", { card: k, decision: "revise", reason: "拆开", via: "cli" }, HUMAN);
    expect((await get(l)).data).toMatchObject({ status_label: `待立项 · 在立项卡 ${k} 里（被退回重写）`, in_card: { code: k } });
    const k2 = (await draft([keep], k)).data.card as string;
    expect(k2).not.toBe(k);
    expect((await get(l)).data).toMatchObject({ status_label: "待立项", in_card: null });
    expect((await get(keep)).data).toMatchObject({ in_card: { code: k2, type: "intake" } });
    expect(await row(l)).toMatchObject({ status_label: "待立项", in_card: null });
  });

  it("在回开始门的提案里等人授权并入：也写明卡号", async () => {
    seedIssue(env, 10098, { title: "在做的任务" });
    await call(env, "task_open", { task: "#10098" });
    await call(env, "plan_submit", { task: "#10098", phase: "start", intent: { statements: [{ part: "goal", text: "做完", source: { kind: "issue", ref: "#10098" } }], readiness: "ready", reason: "x" } }, A);
    const l = await lead("L98 并进在做的任务");
    const back = (await call(env, "lead_merge", { task: "#10098", leads: [l] }, HUMAN)).data.back as string;
    expect((await get(l)).data).toMatchObject({
      status: "pending",
      status_label: `待立项 · 在回开始门的提案 ${back} 里（等人授权并入）`,
      in_card: { code: back, type: "back" },
    });
    expect(await row(l)).toMatchObject({ in_card: { code: back, type: "back" } });
  });
});
