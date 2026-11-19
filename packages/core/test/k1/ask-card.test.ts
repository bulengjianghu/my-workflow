import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askTemplateHint } from "../../src/modules/card/ask.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 发问卡模板（gix#10008 收窄版，D4）：context / 选项 effect + change_cost / 卡级 reversible 可选；
 * blocking 卡缺这些不拒、只在返回里给 hint；存进卡、card_get 原样返回；旧卡没有这些字段照旧。
 */

const GL = "web/media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("k1_ask_card");
  await seedProject(env, "media-platform");
  seedIssue(env, 601, { title: "直播回看入口", path: GL });
  await call(env, "task_claim", { task: "media-platform#601", sessionId: "s601" }, agent("s601"));
});
afterAll(() => env.cleanup());

const A = agent("s601");
const base = { task: "media-platform#601", sessionId: "s601", why_human: "产品取舍", mode: "blocking" as const };

describe("发问卡模板", () => {
  it("带全新字段：能存能取，不给 hint；questions 结构不变", async () => {
    const r = await call(env, "ask_human", {
      ...base,
      question: "回看入口放播放器里还是节目单里？",
      context: "用户想看错过的直播片段。现在只能从节目单找，入口很深。",
      options: [
        { id: "a", label: "放播放器里", effect: "看直播时进度条可以往回拖", change_cost: "以后挪走要改播放器和埋点，约 2 天" },
        { id: "b", label: "放节目单里", effect: "节目单每条多一个「回看」按钮", change_cost: "以后挪走只改节目单，半天" },
      ],
      suggestion: { option: "a", reason: "离用户动作最近" },
      reversible: { can: true, done_so_far: "只看了代码，没动", rework_if_switch: "现在换不返工" },
    }, A);
    expect(r.data.hint).toBeUndefined();
    const c = (await call(env, "card_get", { card: r.data.card, project: "media-platform" }, HUMAN)).data;
    expect(c.ask.context).toBe("用户想看错过的直播片段。现在只能从节目单找，入口很深。");
    expect(c.ask.options).toEqual([
      { id: "a", label: "放播放器里", effect: "看直播时进度条可以往回拖", change_cost: "以后挪走要改播放器和埋点，约 2 天" },
      { id: "b", label: "放节目单里", effect: "节目单每条多一个「回看」按钮", change_cost: "以后挪走只改节目单，半天" },
    ]);
    expect(c.ask.suggestion).toEqual({ option: "a", reason: "离用户动作最近" });
    expect(c.ask.reversible).toEqual({ can: true, done_so_far: "只看了代码，没动", rework_if_switch: "现在换不返工" });
    expect(c.questions[0].options).toEqual([{ id: "a", label: "放播放器里" }, { id: "b", label: "放节目单里" }]);
    expect(c.payload.option_notes.b).toEqual({ effect: "节目单每条多一个「回看」按钮", change_cost: "以后挪走只改节目单，半天" });
    const list = (await call(env, "card_list", { project: "media-platform" }, HUMAN)).data.cards;
    expect(list.map((x: { code: string }) => x.code)).toContain(r.data.card);
  });

  it("blocking 卡缺字段：照样出卡，返回 hint 说补什么；proceeding 卡不提示", async () => {
    const r = await call(env, "ask_human", { ...base, question: "用哪个方案？", options: [{ id: "a", label: "甲", effect: "看得到" }, { id: "b", label: "乙" }] }, A);
    expect(r.data.card).toMatch(/^K-\d+$/);
    expect(r.data.hint).toContain("context");
    expect(r.data.hint).toContain("选项 b 的 effect");
    expect(r.data.hint).toContain("选项 a、b 的 change_cost");
    expect(r.data.hint).toContain("reversible");
    const c = (await call(env, "card_get", { card: r.data.card, project: "media-platform" }, HUMAN)).data;
    expect(c.ask.options).toEqual([{ id: "a", label: "甲", effect: "看得到", change_cost: null }, { id: "b", label: "乙", effect: null, change_cost: null }]);
    expect(c.ask.reversible).toBeNull();

    const p = await call(env, "ask_human", { ...base, mode: "proceeding", question: "先按甲做", options: [{ id: "a", label: "甲" }], suggestion: { option: "a", reason: "省事" } }, A);
    expect(p.data.hint).toBeUndefined();
  });

  it("不限字数（第 17 版 X4）：背景写多长都不提示", () => {
    expect(askTemplateHint({ mode: "proceeding", context: "一。二。三。四。" })).toBeNull();
    expect(askTemplateHint({ mode: "proceeding", context: "一。二。三。" })).toBeNull();
  });

  it("旧卡（payload 没有 option_notes / reversible）照旧返回，不报错", async () => {
    const r = await call(env, "ask_human", { ...base, question: "旧卡", options: [{ id: "a", label: "甲" }] }, A);
    await env.db.query("update card set payload = payload - 'option_notes' - 'reversible' where code = $1", [r.data.card]);
    const c = (await call(env, "card_get", { card: r.data.card, project: "media-platform" }, HUMAN)).data;
    expect(c.ask.options).toEqual([{ id: "a", label: "甲", effect: null, change_cost: null }]);
    expect(c.ask.reversible).toBeNull();
  });
});
