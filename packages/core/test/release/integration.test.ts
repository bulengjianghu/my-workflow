import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** 放行门四层集成：plan_submit 收 outcome / deviations / areas 并轻核对；task_get full 出 brief；旧方案退化 */

let env: TestEnv;
const GL = "web/h5player";
const tick = (min: number) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));
const intent = (goal: string, done: string) => ({
  statements: [
    { part: "now", text: "录线索时什么都不查", source: { kind: "issue", ref: "#1" } },
    { part: "goal", text: goal, source: { kind: "issue", ref: "#1" } },
    { part: "done", text: done, source: { kind: "inferred" } },
  ],
  readiness: "ready",
  reason: "x",
});

beforeAll(async () => {
  env = await createTestEnv("release_brief");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("放行门四层", () => {
  it("新方案档案：结果句、偏离卡（锚点）、措辞调整、区域表规模、审核风险", async () => {
    seedIssue(env, 41, { title: "线索入口" });
    const A = agent("s41");
    await call(env, "task_open", { task: "#41" });
    await call(env, "task_claim", { task: "#41", sessionId: "s41" }, A);
    await call(env, "plan_submit", { task: "#41", phase: "start", intent: intent("智能体不能自建自领", "录重复线索时列出旧线索") }, A);
    tick(5);
    await call(env, "plan_submit", { task: "#41", phase: "start", intent: intent("智能体建的任务标出来，人能留着或不做", "C1：录重复线索时列出旧线索") }, A);
    const html = minimalExplainHtml({ summary: "x" }).replace('<div class="wrap">', '<div class="wrap"><div data-anchor="self-made">自建</div>');
    const p = await call(env, "plan_submit", {
      task: "#41",
      body: "正文",
      impact_paths: ["src/lead/**", "migrations/**"],
      summary: "线索入口；交叉审核 5 轮",
      outcome: "记线索前先查重，智能体自己建的任务会出现在你的「等你」里",
      deviations: [{ what: "不硬拦自建，改成标出来", agreed: "智能体不能自建", actual: "能建，但标出来进等你", why: "你在 K-20 选的", impact: "你多一张卡", worst: "自建任务没人看就一直挂着", back_cost: "约 30 分钟", verify: { claim: "能建，但标出来", refs: ["check:C1"] }, anchor: "self-made", covers: ["intent:goal"] }],
      areas: [{ name: "记线索时先查重", paths: ["src/lead/**"], anchor: "self-made" }],
      explain_html: html,
    }, A);
    expect(p.data.brief_lint).toEqual({ ok: true, problems: [] });
    expect(p.data.outcome).toMatch(/^记线索前先查重/);

    const head = "a".repeat(40);
    env.deps.ports.gitlab.seedMr(GL, { iid: 410, sha: head, source_branch: "feat/41" });
    env.deps.ports.gitlab.seedMrChanges(GL, 410, ["src/lead/index.ts", "migrations/1010_x.sql", "src/other.ts"]);
    env.deps.ports.gitlab.seedMrFileStats(GL, 410, [{ path: "src/lead/index.ts", added: 40, removed: 2 }, { path: "migrations/1010_x.sql", added: 9, removed: 0 }, { path: "src/other.ts", added: 1, removed: 1 }]);
    await call(env, "round_report", { task: "#41", sessionId: "s41", done: "做完", mr_iid: 410, head_sha: head, review_risk: "修过一类并发问题：两个人同时立项可能建出两个任务" }, A);

    const v = (await call(env, "task_get", { task: "#41", detail: "full" }, HUMAN)).data;
    const b = v.brief;
    expect(b.outcome).toEqual({ text: "记线索前先查重，智能体自己建的任务会出现在你的「等你」里", source: "outcome", trimmed: false });
    expect(b.trust.review.risk).toMatch(/并发/);
    // 一张智能体说明卡（覆盖 goal 改动）+ GIX 卡：范围外改动（src/other.ts）
    expect(b.attention.cards.map((c: { type: string; anchor: string | null }) => [c.type, c.anchor])).toEqual([["agent", "self-made"], ["gix", null]]);
    expect(b.attention.cards[1].actual).toMatch(/src\/other\.ts/);
    // 「C1：」只加编号 → 措辞；done 原来是推断、没换来源也算同条
    expect(b.attention.wording.map((w: { label: string }) => w.label)).toContain("加编号");
    expect(b.areas.map((a: { name: string; n: number; added: number; scope: string; hard: string[] }) => [a.name, a.n, a.added, a.scope, a.hard])).toEqual([
      ["记线索时先查重", 1, 40, "in", []],
      ["migrations/**", 1, 9, "in", ["数据库表"]],
      ["方案没提的地方", 1, 1, "out", []],
    ]);
    expect(b.hard).toEqual(["数据库表"]);
  });

  it("结果句不合规、锚点找不到：只提示不拒收；开始档案带这些字段 → bad_input", async () => {
    seedIssue(env, 42, { title: "提示" });
    await call(env, "task_open", { task: "#42" });
    const p = await call(env, "plan_submit", { task: "#42", body: "b", impact_paths: ["src/**"], outcome: "改了 lead_merge；交叉审核 3 轮", deviations: [{ what: "a", agreed: "b", actual: "c", why: "d", impact: "e", anchor: "nope" }] });
    expect(p.data.brief_lint.ok).toBe(false);
    // 第 17 版：偏离缺打回代价 / 核实也只提示（deviation）
    expect(p.data.brief_lint.problems.map((x: { kind: string }) => x.kind)).toEqual(["outcome", "outcome", "anchor", "deviation"]);
    expect(p.next.text).toMatch(/放行门核对（只提示）/);
    const r = await raw(env, "plan_submit", { task: "#42", phase: "start", intent: intent("g", "d"), outcome: "x" });
    expect(r).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("旧方案档案（没有新字段）：结果句从 summary 退化，区域按影响范围归", async () => {
    seedIssue(env, 43, { title: "旧" });
    await call(env, "task_open", { task: "#43" });
    await call(env, "task_claim", { task: "#43", sessionId: "s43" }, agent("s43"));
    await call(env, "plan_submit", { task: "#43", body: "b", impact_paths: ["src/abr/**"], summary: "网变慢时自动降一档；审核 2 轮修了 3 条" }, agent("s43"));
    env.deps.ports.gitlab.seedMr(GL, { iid: 430, sha: "b".repeat(40), source_branch: "feat/43" });
    env.deps.ports.gitlab.seedMrChanges(GL, 430, ["src/abr/c.ts"]);
    await call(env, "round_report", { task: "#43", sessionId: "s43", done: "x", mr_iid: 430, head_sha: "b".repeat(40) }, agent("s43"));
    const b = (await call(env, "task_get", { task: "#43", detail: "full" }, HUMAN)).data.brief;
    expect(b.outcome).toEqual({ text: "网变慢时自动降一档", source: "summary", trimmed: true });
    expect(b.attention).toMatchObject({ cards: [], wording: [] });
    expect(b.areas).toEqual([expect.objectContaining({ name: "src/abr/**", named: false, n: 1, added: null })]);
    expect(b.trust.review.risk).toBeNull();
  });
});
