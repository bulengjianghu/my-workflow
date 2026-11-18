import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";

/** gix#10011 C1：录线索先查重（相似的待立项线索 / 进行中任务） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_dedupe");
  await seedProject(env);
  await call(env, "lead_record", { kind: "defect", text: "播放器在 iPhone 上往回拖进度条要转圈好几秒才出画面", source_type: "conversation" }, HUMAN);
  seedIssue(env, 701, { title: "直播回看入口放在节目单里" });
  await call(env, "task_open", { project: "h5player", task: "#701" }, HUMAN);
});
afterAll(() => env.cleanup());

const leadCount = async () => Number((await env.db.query("select count(*)::int as n from lead")).rows[0].n);

describe("录线索先查重", () => {
  it("相似的待立项线索：先不记，列出旧线索", async () => {
    const n = await leadCount();
    const r = await call(env, "lead_record", { kind: "defect", text: "iPhone 上往回拖进度条转圈好几秒才出画面", source_type: "during_work" }, agent("U"));
    expect(r.data.recorded).toBe(false);
    expect(r.data.similar.leads.map((l: { code: string }) => l.code)).toEqual(["L-1"]);
    expect(r.next.text).toContain("lead_amend");
    expect(r.next.text).toContain("new: true");
    expect(await leadCount()).toBe(n);
  });

  it("进行中任务在跟进：先不记，列出任务", async () => {
    const r = await call(env, "lead_record", { kind: "requirement", text: "直播回看入口放在节目单里还是播放器里", source_type: "conversation" }, agent("U"));
    expect(r.data.recorded).toBe(false);
    expect(r.data.similar.tasks.map((t: { ref: string }) => t.ref)).toContain("h5player#701");
    expect(r.next.text).toContain("lead_merge");
  });

  it("确认是新的事再录：记下", async () => {
    const r = await call(env, "lead_record", { kind: "defect", text: "iPhone 上往回拖进度条转圈好几秒才出画面", source_type: "during_work", new: true }, agent("U"));
    expect(r.data.recorded).toBe(true);
    expect(r.data.code).toMatch(/^L-\d+$/);
    expect(r.data.similar.leads.map((l: { code: string }) => l.code)).toContain("L-1");
  });

  it("没有相似的：直接记", async () => {
    const r = await call(env, "lead_record", { kind: "requirement", text: "设置页的语言切换按钮颜色不对", source_type: "conversation" }, agent("U"));
    expect(r.data.recorded).toBe(true);
    expect(r.data.similar).toEqual({ leads: [], tasks: [] });
  });

  it("人录照记，返回里也列相似", async () => {
    const r = await call(env, "lead_record", { kind: "defect", text: "往回拖进度条在 iPhone 上要转圈好几秒", source_type: "meeting" }, HUMAN);
    expect(r.data.recorded).toBe(true);
    expect(r.data.similar.leads.length).toBeGreaterThan(0);
  });
});

describe("相似度门槛", () => {
  it("极短文字只共一个二元组不算相似（原文一 / 原文二）", async () => {
    const { grams, similarity } = await import("../../src/modules/lead/similar.ts");
    expect(similarity(grams("原文一"), grams("原文二")).hit).toBe(false);
    expect(similarity(grams("iPhone 上往回拖进度条转圈好几秒才出画面"), grams("播放器在 iPhone 上往回拖进度条要转圈好几秒才出画面")).hit).toBe(true);
  });
});
