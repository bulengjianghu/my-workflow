import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";

/** 开始门改造集成（主会话）：重交开始档案不算任务模型改动；追问接进任务视图 */

let env: TestEnv;
const tick = (min: number) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));
const intent = (goal = "切回来 1 秒内恢复播放") => ({
  statements: [
    { part: "now", text: "切后台 20 秒回来黑屏", source: { kind: "issue", ref: "#1 原文" } },
    { part: "goal", text: goal, source: { kind: "issue", ref: "#1 原文" } },
  ],
  readiness: "ready",
  reason: "每条都有出处",
});

beforeAll(async () => {
  env = await createTestEnv("start_integration");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("开始门改造集成", () => {
  it("陈述没变的重交（领取后补检查项基线）不出 intent_changed，基线跟着更新", async () => {
    seedIssue(env, 31, { title: "重交" });
    await call(env, "task_open", { task: "#31" });
    await call(env, "plan_submit", { task: "#31", phase: "start", intent: intent() });
    tick(5);
    // 第二轮 R2：第一次 checks_upsert 时 GIX 已照抄追加一版拍基线（v2）；智能体按旧技能再原样重交（v3）也照收，同样不算改过
    const up = await call(env, "checks_upsert", { task: "#31", checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }] });
    expect(up.data.baseline_auto).toMatchObject({ version: 2, from: 1, checks: ["C1"] });
    await call(env, "plan_submit", { task: "#31", phase: "start", intent: intent() });
    const v = (await call(env, "task_get", { task: "#31", detail: "full" }, HUMAN)).data;
    expect(v.attention.filter((a: { kind: string }) => a.kind === "intent_changed")).toEqual([]);
    expect(v.deviations.filter((d: { kind: string }) => d.kind === "intent_changed")).toEqual([]);
    expect(v.checks_diff).toMatchObject({ baseline_version: 3, added: [], removed: [], changed: [] });
  });

  it("追问进视图：没回答 → deviations human_question；回答后消失，时间线有问有答；打回进时间线", async () => {
    seedIssue(env, 32, { title: "追问" });
    await call(env, "task_open", { task: "#32" });
    await call(env, "task_claim", { task: "#32", sessionId: "s32" }, agent("s32"));
    const q = (await call(env, "review_question", { task: "#32", text: "为什么是 5 分钟？" }, HUMAN)).data as { question: string };
    let v = (await call(env, "task_get", { task: "#32", detail: "full" }, HUMAN)).data;
    expect(v.deviations).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "human_question", ref: q.question })]));
    expect(v.feedback.questions).toHaveLength(1);
    tick(3);
    await call(env, "question_reply", { task: "#32", question: q.question, sessionId: "s32", text: "按日志峰值定的", refs: ["code:src/a.ts:10"] }, agent("s32"));
    await call(env, "review_reject", { task: "#32", reason: "unclear", text: "图解看不懂" }, HUMAN);
    v = (await call(env, "task_get", { task: "#32", detail: "full" }, HUMAN)).data;
    expect(v.deviations.filter((d: { kind: string }) => d.kind === "human_question")).toEqual([]);
    const kinds = v.process.timeline.map((x: { kind: string }) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(["human_question", "question_reply", "reject"]));
  });
});
