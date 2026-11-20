import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeStats } from "../../src/modules/stats/service.ts";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10014 C5（L-42 方向 6）：统计按有图 / 没图分开看两道门上的追问、打回、要图次数（不记人在页面上停留多久）。
 * 开始门按开始档案 / 立项卡有没有任务图解分组；放行门按方案档案有没有图解分组。
 */

let env: TestEnv;
let pid: string;
const A = agent("sess-st");
const intent = {
  line: "x",
  statements: [{ part: "goal", text: "做完一件事", source: { kind: "inferred" } }],
  readiness: "needs_alignment",
  reason: "推断",
};

beforeAll(async () => {
  env = await createTestEnv("explain_stats");
  pid = (await seedProject(env)).id;
});
afterAll(() => env.cleanup());

describe("explain_split", () => {
  it("有图任务和没图任务各一：追问 / 打回 / 要图分别计到对应组", async () => {
    const since = env.clock.now.toISOString();
    // 有图的任务：开始档案带图；开始门卡被「【要图】」退回一次（嫌图没讲清）；任务模型上一条普通追问
    seedIssue(env, 1001, { title: "有图" });
    await call(env, "task_open", { task: "#1001" });
    const s1 = await call(env, "plan_submit", { task: "#1001", phase: "start", intent, explain_html: minimalExplainHtml() }, A);
    await call(env, "card_decide", { card: s1.data.start_card, decision: "revise", reason: "【要图】请补一张图解（现在这张没讲清，请重画）：", via: "ui" }, HUMAN);
    await call(env, "review_question", { task: "#1001", text: "这条推断从哪来？", anchor: { kind: "intent", ref: "model" } }, HUMAN);
    // 方案档案带图 → 放行门有图组；放行门一条普通追问
    await call(env, "plan_submit", { task: "#1001", body: "方案", impact_paths: ["src/a.ts"], explain_html: minimalExplainHtml() }, A);
    await call(env, "review_question", { task: "#1001", text: "为什么是 3 秒？", anchor: { kind: "plan", ref: "2" } }, HUMAN);

    // 没图的任务：开始档案没图，开工约定页上点「要图」；方案没图，放行门点「要图」、再整单打回一次
    seedIssue(env, 1002, { title: "没图" });
    await call(env, "task_open", { task: "#1002" });
    await call(env, "plan_submit", { task: "#1002", phase: "start", intent: { ...intent, readiness: "ready", reason: "清楚", no_explain: "单点" } }, A);
    await call(env, "review_question", { task: "#1002", text: "【要图】请补一张图解（任务图解）", anchor: { kind: "intent", ref: "model" } }, HUMAN);
    const p2 = await call(env, "plan_submit", { task: "#1002", body: "方案", impact_paths: ["src/b.ts"] }, A);
    await call(env, "review_question", { task: "#1002", text: "【要图】请补一张图解（方案图解，画在任务图解的同一副骨架上）", anchor: { kind: "plan", ref: String(p2.data.version) } }, HUMAN);
    await env.db.query("insert into feedback_reject(project_id, task_id, reason, text, created_by) select project_id, id, 'unclear', '看不懂', 'human:qingkong' from task where issue_iid = 1002");

    env.clock.now = new Date(env.clock.now.getTime() + 60000);
    const st = await computeStats(env.db, { projectId: pid, since, until: new Date(Date.now() + 86400000).toISOString() });
    expect(st.explain_split.start_gate).toEqual({
      with_image: { tasks: 1, questions: 1, rejects: 1, want_image: 1 },
      without_image: { tasks: 1, questions: 1, rejects: 0, want_image: 1 },
    });
    expect(st.explain_split.release_gate).toEqual({
      with_image: { tasks: 1, questions: 1, rejects: 0, want_image: 0 },
      without_image: { tasks: 1, questions: 1, rejects: 1, want_image: 1 },
    });
    expect(st.explain_split.note).toContain("不记人在页面上停留多久");

    // 窗口结束后才补图：同一窗口的统计不变（审核 RV-4cf76af5 第 2 条）
    // 方案档案的时间走服务时钟（env.clock），追问 / 打回走库时间：窗口结束取两者较晚的，补图前把服务时钟拨到窗口之后
    const end = Math.max(Date.now(), env.clock.now.getTime()) + 1000;
    const until = new Date(end).toISOString();
    const before = await computeStats(env.db, { projectId: pid, since, until });
    env.clock.now = new Date(end + 60000);
    await call(env, "plan_submit", { task: "#1002", body: "补了图", impact_paths: ["src/b.ts"], explain_html: minimalExplainHtml() }, A);
    const after = await computeStats(env.db, { projectId: pid, since, until });
    expect(after.explain_split).toEqual(before.explain_split);
    expect(after.explain_split.release_gate.without_image.want_image).toBe(1);
  });
});
