import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { mergeWaitSpans, type GateSeen, type MrSeen } from "../../src/modules/trail/slices.ts";

/**
 * 精简改造 Codex 第 4 轮审核 I5：门绿等合入只算有效绿灯——旧规则绿灯不算；
 * 绿灯区间按 MR + 头提交截断（同一 MR 下一次门判 / 头提交变了 / MR 合入或关闭 / 窗口末，取最早）。
 */

const H = 3600000;
const SHA = (c: string) => c.repeat(40);
const g = (o: Partial<GateSeen> & { at: number }): GateSeen => ({ mr_iid: 1, head_sha: SHA("b"), result: "pass", legacy: false, ...o });
const mr = (o: Partial<MrSeen> = {}): MrSeen => ({ mr_iid: 1, head_sha: SHA("b"), updated_at: 0, merged_at: NaN, closed_at: NaN, ...o });

describe("I5 纯函数：mergeWaitSpans", () => {
  it("新规则绿灯、头提交没变、MR 开着 → 算到窗口末", () => {
    expect(mergeWaitSpans([g({ at: H })], [mr()], [], 5 * H)).toEqual([{ from: H, to: 5 * H }]);
  });
  it("旧规则绿灯一律不算", () => {
    expect(mergeWaitSpans([g({ at: H, legacy: true })], [mr()], [], 5 * H)).toEqual([]);
  });
  it("同一 MR 的下一次门判截断；别的 MR 的门判不截断", () => {
    const gates = [g({ at: H }), g({ at: 2 * H, mr_iid: 2, result: "fail" }), g({ at: 3 * H, result: "fail" })];
    expect(mergeWaitSpans(gates, [mr(), mr({ mr_iid: 2 })], [], 5 * H)).toEqual([{ from: H, to: 3 * H }]);
  });
  it("看到该 MR 的头提交变了（runner / 审核 / 事件）→ 截到最早看到的时刻；同 sha 或别的 MR 不截", () => {
    const seen = [
      { mr_iid: 1, sha: SHA("b"), at: 1.5 * H },
      { mr_iid: 2, sha: SHA("e"), at: 1.7 * H },
      { mr_iid: 1, sha: SHA("d"), at: 3 * H },
      { mr_iid: 1, sha: SHA("d"), at: 2 * H },
    ];
    expect(mergeWaitSpans([g({ at: H })], [mr()], seen, 5 * H)).toEqual([{ from: H, to: 2 * H }]);
  });
  it("task_mr 记的头提交与绿判不同 → 截到它的 updated_at（只认绿判之后的）", () => {
    expect(mergeWaitSpans([g({ at: H })], [mr({ head_sha: SHA("d"), updated_at: 2.5 * H })], [], 5 * H)).toEqual([{ from: H, to: 2.5 * H }]);
    expect(mergeWaitSpans([g({ at: H })], [mr({ head_sha: SHA("d"), updated_at: 0.5 * H })], [], 5 * H)).toEqual([{ from: H, to: 5 * H }]);
  });
  it("MR 合入 / 关闭截断；绿判前就关了的 MR 不算", () => {
    expect(mergeWaitSpans([g({ at: H })], [mr({ merged_at: 2 * H })], [], 5 * H)).toEqual([{ from: H, to: 2 * H }]);
    expect(mergeWaitSpans([g({ at: H })], [mr({ closed_at: 4 * H })], [], 5 * H)).toEqual([{ from: H, to: 4 * H }]);
    expect(mergeWaitSpans([g({ at: H })], [mr({ closed_at: 0.5 * H })], [], 5 * H)).toEqual([]);
  });
});

const GL = "web/media-platform";
let env: TestEnv;
let pid: string;
beforeAll(async () => {
  env = await createTestEnv("slim_r4_merge_wait");
  await seedProject(env, "media-platform");
  pid = (await env.db.query("select id from project where key = 'media-platform'")).rows[0].id;
});
afterAll(() => env.cleanup());

async function openTask(iid: number) {
  seedIssue(env, iid, { title: `任务 ${iid}`, path: GL });
  await call(env, "task_open", { task: `media-platform#${iid}` }, HUMAN);
  return (await env.db.query("select id from task where code = $1", [`#${iid}`])).rows[0].id as string;
}
async function trail(t: string, sid: string, from: string, to: string) {
  await env.db.query(
    `insert into exec_trail(project_id, task_id, session_id, model, started_at, ended_at, source, reported_by) values ($1, $2, $3, 'claude-opus-5-5', $4, $5, 'manual', 'agent:x')`,
    [pid, t, sid, from, to],
  );
}
async function gate(t: string, iid: number, sha: string, at: string, rulesVersion: number | null) {
  await env.db.query(
    "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at, rules_version) values ($1, $2, $3, $4, 'pass', '[]', 'agent:x', $5, $6)",
    [pid, t, iid, sha, at, rulesVersion],
  );
}

describe("I5 任务耗时：失效绿灯不再算等人合入", () => {
  it("旧规则绿灯（rules_version null）不计等人合入，之后的时间照旧归智能体干活 / 断连空档", async () => {
    const t = await openTask(901);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:x', '2026-11-16T09:00:00Z', '2026-11-16T12:00:00Z', '2026-11-16T11:00:00Z', 'report')",
      [t],
    );
    await trail(t, "s901", "2026-11-16T09:00:00Z", "2026-11-16T10:30:00Z");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 901, $2, $3)", [pid, t, SHA("b")]);
    await gate(t, 901, SHA("b"), "2026-11-16T09:30:00Z", null);
    env.clock.now = new Date("2026-11-16T11:00:00Z");
    const sl = (await call(env, "task_get", { task: "media-platform#901", detail: "full" })).data.process.summary.slices;
    expect(sl).toMatchObject({ total_ms: 2 * H, human: { merge_wait_ms: 0 }, agent_ms: 1.5 * H, external: { gap_ms: 0.5 * H }, unclassified_ms: 0 });
  });

  it("绿灯后推了新提交：新提交之后不再算等人合入，落到智能体干活 / 断连空档", async () => {
    const t = await openTask(902);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:x', '2026-11-16T09:00:00Z', '2026-11-16T14:00:00Z', '2026-11-16T13:00:00Z', 'report')",
      [t],
    );
    await trail(t, "s902a", "2026-11-16T09:00:00Z", "2026-11-16T10:00:00Z");
    await trail(t, "s902b", "2026-11-16T11:00:00Z", "2026-11-16T12:00:00Z");
    await gate(t, 902, SHA("b"), "2026-11-16T10:00:00Z", 2);
    // 11:00 推了新提交 d（round_report 登记的头提交更新了 task_mr）
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha, updated_at) values ($1, 902, $2, $3, '2026-11-16T11:00:00Z')", [pid, t, SHA("d")]);
    env.clock.now = new Date("2026-11-16T13:00:00Z");
    const sl = (await call(env, "task_get", { task: "media-platform#902", detail: "full" })).data.process.summary.slices;
    expect(sl).toMatchObject({ total_ms: 4 * H, human: { merge_wait_ms: 1 * H }, agent_ms: 2 * H, external: { gap_ms: 1 * H }, unclassified_ms: 0 });
  });

  it("绿灯后 MR 被关闭（mr.closed 事件）→ 截到关闭时刻", async () => {
    const t = await openTask(903);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:x', '2026-11-16T09:00:00Z', '2026-11-16T14:00:00Z', '2026-11-16T12:00:00Z', 'report')",
      [t],
    );
    await trail(t, "s903", "2026-11-16T09:00:00Z", "2026-11-16T10:00:00Z");
    await gate(t, 903, SHA("b"), "2026-11-16T10:00:00Z", 2);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha, state) values ($1, 903, $2, $3, 'closed')", [pid, t, SHA("b")]);
    await env.db.query(
      "insert into event(at, actor, action, project_id, subject_type, subject_id, payload) values ('2026-11-16T11:00:00Z', 'system:reconcile', 'mr.closed', $1, 'task', $2, $3)",
      [pid, t, JSON.stringify({ task_id: t, mr_iid: 903, head_sha: SHA("b") })],
    );
    env.clock.now = new Date("2026-11-16T13:00:00Z");
    const sl = (await call(env, "task_get", { task: "media-platform#903", detail: "full" })).data.process.summary.slices;
    // 窗口：没合入、没有开着的 MR → 执行段结束 12:00；10–11 等合入，11–12 断连空档
    expect(sl).toMatchObject({ total_ms: 3 * H, human: { merge_wait_ms: 1 * H }, agent_ms: 1 * H, external: { gap_ms: 1 * H } });
  });
});
