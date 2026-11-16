import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { costByModel, costOf, priceOf } from "../../src/modules/trail/pricing.ts";
import { durationText, processHeadline } from "../../src/modules/trail/service.ts";

/** K2 X6：执行记录上报（会话 → 任务登记、累计覆盖、费用估算）、审阅页过程摘要、统计里的花费分布与问人与打回。 */

const GL = "web/media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("k2_trail");
  await seedProject(env, "media-platform");
});
afterAll(() => env.cleanup());

const S = "sess-agent-104";
const CC = "cc-0f6c1d2e-uuid";
const A = agent(S);
const hook = { kind: "agent" as const, id: CC };

describe("价目表", () => {
  it("按模型名取最长匹配；不认识的模型不估", () => {
    expect(priceOf("claude-opus-5-5")!.input).toBeCloseTo(4 * 7.2);
    expect(priceOf("claude-opus-4-8")!.input).toBeCloseTo(5 * 7.2);
    expect(priceOf("claude-sonnet-5-5")!.output).toBeCloseTo(10 * 7.2);
    expect(priceOf("glm-5.3")).toBeNull();
    // 1M 输入 + 0.1M 输出（opus-5-5）= 4×7.2 + 2×7.2 = 43.2
    expect(costOf("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e5, cache_read_tokens: 0, cache_write_tokens: 0 })).toBeCloseTo(43.2);
    expect(costByModel({ "claude-opus-5-5": { input_tokens: 1e6, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, "glm-5.3": { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 } })).toEqual({ cny: 28.8, unknown: ["glm-5.3"] });
  });
  it("过程标题摘要", () => {
    expect(durationText(100 * 60000)).toBe("1 小时 40 分");
    expect(durationText(5 * 60000)).toBe("5 分");
    expect(processHeadline({ duration_ms: 100 * 60000, cny: 18.3, asks: 1, review_rounds: 2 })).toBe("1 小时 40 分 · 约 ¥18 · 问过你 1 次 · 审核 2 轮");
    expect(processHeadline({ duration_ms: null, cny: null, asks: 0, review_rounds: 0 })).toBe("— · 约 ¥— · 问过你 0 次 · 审核 0 轮");
  });
});

describe("trail_report", () => {
  it("没领过任务的会话不存（recorded=false，不报错）", async () => {
    const r = await call(env, "trail_report", { session_id: "random-session", source: "hook", models: { "claude-opus-5-5": { output_tokens: 10 } } }, { kind: "agent", id: "random-session" });
    expect(r.data).toEqual({ recorded: false, reason: "unmapped", session_id: "random-session" });
    expect((await env.db.query("select count(*)::int as n from exec_trail")).rows[0].n).toBe(0);
  });

  it("task_claim 带 session_id 登记 → hook 只给会话 id 就记到任务；重复报按最新累计值覆盖", async () => {
    seedIssue(env, 104, { title: "时移事件对外通知", path: GL });
    await call(env, "task_claim", { task: "media-platform#104", sessionId: S, session_id: CC }, A);
    const map = await env.db.query("select session_id from trail_session order by session_id");
    expect(map.rows.map((x) => x.session_id)).toEqual([CC]);

    const first = await call(env, "trail_report", {
      session_id: CC, source: "hook", started_at: "2026-11-16T09:00:00Z", ended_at: "2026-11-16T09:30:00Z",
      models: { "claude-opus-5-5": { input_tokens: 1000, output_tokens: 2000, cache_read_tokens: 100000, cache_write_tokens: 5000 } },
      transcript_path: "/Users/me/.claude/projects/x/cc.jsonl", summary: "首条指令：做 media-platform#104",
    }, hook);
    expect(first.data).toMatchObject({ recorded: true, task: "media-platform#104", model: "claude-opus-5-5", tokens: { input: 1000, output: 2000, cache_read: 100000, cache_write: 5000 }, reports: 1 });
    // 1000×28.8 + 2000×144 + 100000×1.44 + 5000×36 = 28800 + 288000 + 144000 + 180000 = 640800 / 1e6 = 0.6408
    expect(first.data.cost_cny).toBeCloseTo(0.6408, 4);

    const second = await call(env, "trail_report", {
      session_id: CC, source: "hook", started_at: "2026-11-16T09:00:00Z", ended_at: "2026-11-16T10:40:00Z",
      models: { "claude-opus-5-5": { input_tokens: 3000, output_tokens: 50000, cache_read_tokens: 2000000, cache_write_tokens: 80000 }, "claude-haiku-5-5": { input_tokens: 10000, output_tokens: 1000 } },
    }, hook);
    expect(second.data).toMatchObject({ reports: 2, model: "claude-opus-5-5", tokens: { input: 13000, output: 51000 }, transcript_path: "/Users/me/.claude/projects/x/cc.jsonl", summary: "首条指令：做 media-platform#104", duration_ms: 100 * 60000 });
    expect((await env.db.query("select count(*)::int as n from exec_trail")).rows[0].n).toBe(1);
    const ev = await env.db.query("select count(*)::int as n from event where action = 'trail.report'");
    expect(ev.rows[0].n).toBe(2);
  });

  it("不带 session_id 时按领取的 sessionId 登记；其它执行端手动报（自带费用、指定任务）", async () => {
    seedIssue(env, 110, { title: "往回拖两片同时下", path: GL });
    await call(env, "task_claim", { task: "media-platform#110", sessionId: "glm-sess" }, agent("glm-sess"));
    const r = await call(env, "trail_report", { session_id: "glm-sess", executor: "glm", model: "glm-5.3", input_tokens: 100, output_tokens: 50, summary: "GLM 做完方案" }, agent("glm-sess"));
    expect(r.data).toMatchObject({ recorded: true, task: "media-platform#110", executor: "glm", cost_cny: null });
    const m = await call(env, "trail_report", { session_id: "codex-1", task: "media-platform#110", executor: "codex", model: "gpt-x", output_tokens: 10, cost_cny: 1.5 }, HUMAN);
    expect(m.data).toMatchObject({ recorded: true, executor: "codex", cost_cny: 1.5 });
    expect(await raw(env, "trail_report", { session_id: "x", executor: "Bad Name" })).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("task_get：process.summary.cost / headline 填上，sessions 只有摘要 + 本机路径", async () => {
    await call(env, "ask_human", { task: "media-platform#104", sessionId: S, question: "事件名用哪个？", why_human: "对外接口命名", mode: "proceeding", options: [{ id: "a", label: "timeshift" }], suggestion: { option: "a", reason: "和现有一致" } }, A);
    const v = await call(env, "task_get", { task: "media-platform#104" });
    const sum = v.data.process.summary;
    expect(sum.cost).toMatchObject({ sessions: 1, partial: false, models: ["claude-opus-5-5"], tokens: { output: 51000 } });
    expect(sum.cost.cny).toBeGreaterThan(0);
    expect(sum.asks).toBe(1);
    expect(sum.headline).toMatch(/^.+ · 约 ¥[\d.]+ · 问过你 1 次 · 审核 0 轮$/);
    expect(v.data.process.sessions).toEqual([expect.objectContaining({ session_id: CC, transcript_path: "/Users/me/.claude/projects/x/cc.jsonl", summary: "首条指令：做 media-platform#104" })]);
    expect(JSON.stringify(v.data.process.sessions)).not.toContain("content");

    // 一个会话没法估价 → partial
    const v110 = await call(env, "task_get", { task: "media-platform#110" });
    expect(v110.data.process.summary.cost).toMatchObject({ sessions: 2, partial: true, cny: 1.5 });
    // 没有执行记录的任务：cost 仍为 null、标题写「约 ¥—」
    seedIssue(env, 86, { title: "倍速", path: GL });
    await call(env, "task_open", { task: "media-platform#86" }, HUMAN);
    const v86 = await call(env, "task_get", { task: "media-platform#86" });
    expect(v86.data.process.summary.cost).toBeNull();
    expect(v86.data.process.summary.headline).toContain("约 ¥—");
  });
});

describe("统计：问人与打回、每任务耗时 / 花费分布", () => {
  it("按门判任务算问人与打回，按执行记录算花费分布", async () => {
    const pid = (await env.db.query("select id from project where key = 'media-platform'")).rows[0].id;
    const tid = async (code: string) => (await env.db.query("select id from task where code = $1", [code])).rows[0].id;
    const t104 = await tid("#104");
    const t110 = await tid("#110");
    await env.db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, created_by, created_at) values ($1,$2,307,'h1','pass','agent:x',$4), ($1,$3,308,'h2','fail','agent:x',$4)`, [pid, t104, t110, "2026-11-16T09:10:00Z"]);
    // #104 方案期问过人（上面 ask_human 时还没 MR）；#110 被人要改
    await env.db.query(`insert into review_finding(task_id, text, by_kind, by, created_at) values ($1,'要改：命名','human','qingkong',$2)`, [t110, "2026-11-16T09:20:00Z"]);
    const s = await call(env, "stats", { project: "media-platform", since: "2026-11-16T00:00:00Z", until: "2026-11-17T00:00:00Z" });
    expect(Object.keys(s.data)).toEqual(["project", "window", "first_round_pass", "merged_with_final_evidence", "verify_reuse", "escapes", "bypass", "ask_vs_rework", "cost_distribution"]);
    expect(s.data.ask_vs_rework).toMatchObject({ tasks: 2, asked_in_plan: { tasks: 1, rate: 50 }, reworked_at_merge: { tasks: 1, rate: 50, items: ["#110"] }, cross: { asked_reworked: 0, asked_clean: 1, silent_reworked: 1, silent_clean: 0 } });
    const cd = s.data.cost_distribution;
    expect(cd.tasks).toBe(2);
    expect(cd.items.map((x: { task: string }) => x.task)).toEqual(["#104", "#110"]);
    expect(cd.items[1]).toMatchObject({ task: "#110", cost_cny: 1.5, partial: true, sessions: 2 });
    expect(cd.cost_cny.max).toBeGreaterThanOrEqual(1.5);
    expect(cd.by_model.map((m: { model: string }) => m.model)).toEqual(expect.arrayContaining(["claude-opus-5-5", "glm-5.3", "gpt-x"]));
    expect(cd.duration_ms).not.toBeNull();
  });
});
