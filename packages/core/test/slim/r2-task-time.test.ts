import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { GATE_RULES_VERSION, isLegacyGate, LEGACY_GATE_NOTE } from "../../src/modules/task/gate-legacy.ts";
import { GATE_RULES_VERSION as GATE_WRITES } from "../../src/modules/gate/service.ts";

/**
 * 精简改造 Codex 第 2 轮审核：F11（读取侧：按 gate_decision.rules_version 判旧规则门判）、
 * G7（作废发问卡保留已产生的等人时间与时间线记录）、G8（审阅页与统计页共用耗时窗口）。
 */

const GL = "web/media-platform";
const H = 3600000;
let env: TestEnv;
let pid: string;
beforeAll(async () => {
  env = await createTestEnv("slim_r2_task_time");
  await seedProject(env, "media-platform");
  pid = (await env.db.query("select id from project where key = 'media-platform'")).rows[0].id;
});
afterAll(() => env.cleanup());

const tid = async (code: string) => (await env.db.query("select id from task where code = $1", [code])).rows[0].id as string;
async function openTask(iid: number) {
  seedIssue(env, iid, { title: `任务 ${iid}`, path: GL });
  await call(env, "task_open", { task: `media-platform#${iid}` }, HUMAN);
  return tid(`#${iid}`);
}
const SHA = (c: string) => c.repeat(40);

async function gateRow(t: string, iid: number, result: "pass" | "fail", missing: unknown[], rulesVersion: number | null, at: string) {
  await env.db.query(
    "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at, rules_version) values ($1, $2, $3, $4, $5, $6, 'agent:x', $7, $8)",
    [pid, t, iid, SHA("c"), result, JSON.stringify(missing), at, rulesVersion],
  );
}

describe("F11：旧规则门判按 rules_version 判定（摘要 / 全量 / next / 列表一致）", () => {
  it("纯函数：rules_version null / 小于当前版本 → 旧；当前版本且缺项都是新格式 → 不旧", () => {
    expect(GATE_RULES_VERSION).toBe(2);
    expect(GATE_RULES_VERSION).toBe(GATE_WRITES); // 读取侧与 gate/service.ts 写入的版本一致
    expect(isLegacyGate({ rules_version: null, missing: [] })).toBe(true);
    expect(isLegacyGate({ rules_version: 1, missing: [] })).toBe(true);
    expect(isLegacyGate({ rules_version: 2, missing: [] })).toBe(false);
    expect(isLegacyGate({ rules_version: 2, missing: [{ kind: "check", ref: "C1", who: "agent" }] })).toBe(false);
  });

  it("旧绿灯（missing=[]、rules_version null）：不显示「可以合」、标 stale、next 让智能体重跑 gate_check 不提示人合入", async () => {
    const t = await openTask(801);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 801, $2, $3)", [pid, t, SHA("c")]);
    await gateRow(t, 801, "pass", [], null, "2026-11-16T09:00:00Z");

    const sum = (await call(env, "task_get", { task: "media-platform#801" })).data;
    expect(sum.gate.state).not.toBe("pass");
    expect(sum.gate.label).not.toBe("可以合");
    expect(sum.gate).toMatchObject({ state: "stale", stale: true, stale_note: LEGACY_GATE_NOTE });
    expect(sum.attention).toContainEqual({ kind: "gate_legacy", text: LEGACY_GATE_NOTE });
    expect(sum.attention.map((a: { kind: string }) => a.kind)).not.toContain("new_commits");
    expect(sum.next.waiting_on).toBe("agent");
    expect(sum.next.text).toContain("gate_check");
    expect(sum.next.text).not.toContain("合入，等人");
    expect(sum.next.text).not.toContain("GitLab 合入");

    const full = (await call(env, "task_get", { task: "media-platform#801", detail: "full" })).data;
    expect(full.gate).toMatchObject({ state: "stale", stale: true, stale_note: LEGACY_GATE_NOTE });
    expect(full.gate.label).toBe(sum.gate.label);
    expect(full.next).toMatchObject({ waiting_on: "agent", text: sum.next.text });
    expect(full.process.timeline.find((x: { kind: string }) => x.kind === "gate")).toMatchObject({ result: "pass", legacy_rules: true });

    const row = (await call(env, "task_list", { project: "media-platform" }, HUMAN)).data.tasks.find((x: { ref: string }) => x.ref === "media-platform#801");
    expect(row.gate).toMatchObject({ result: "pass", stale: true });
    expect(row.next.text).toBe(sum.next.text);
  });

  it("旧红灯（rules_version 1）：照旧 fail + 归一缺项 + stale；next 同样提示重跑 gate_check", async () => {
    const t = await openTask(802);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 802, $2, $3)", [pid, t, SHA("c")]);
    await gateRow(t, 802, "fail", [
      { kind: "explain", ref: "图解 v1", state: "lint_failed", reason: "图解核对没过", hint: "改图解" },
      { kind: "check", ref: "C1", state: "missing", reason: "缺证据", hint: "evidence_fetch", who: "agent" },
    ], 1, "2026-11-16T09:00:00Z");
    const sum = (await call(env, "task_get", { task: "media-platform#802" })).data;
    expect(sum.gate).toMatchObject({ state: "fail", stale: true, stale_note: LEGACY_GATE_NOTE });
    expect(sum.gate.missing.map((m: { kind: string; who: string }) => [m.kind, m.who])).toEqual([["check", "agent"]]);
    expect(sum.next).toMatchObject({ waiting_on: "agent" });
    expect(sum.next.text).toContain("gate_check");
    const full = (await call(env, "task_get", { task: "media-platform#802", detail: "full" })).data;
    expect(full.gate).toMatchObject({ state: "fail", stale: true });
    expect(full.next.text).toBe(sum.next.text);
  });

  it("新规则下的绿灯（rules_version 2）：可以合、不标 stale、next 等人合入；之后又来一条旧绿灯的不算（只看最近一次）", async () => {
    const t = await openTask(803);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 803, $2, $3)", [pid, t, SHA("c")]);
    await gateRow(t, 803, "pass", [], null, "2026-11-16T09:00:00Z");
    await gateRow(t, 803, "pass", [], GATE_RULES_VERSION, "2026-11-16T10:00:00Z");
    const sum = (await call(env, "task_get", { task: "media-platform#803" })).data;
    expect(sum.gate).toMatchObject({ state: "pass", label: "可以合" });
    expect(sum.gate.stale).toBeUndefined();
    expect(sum.attention.map((a: { kind: string }) => a.kind)).not.toContain("gate_legacy");
    expect(sum.next.waiting_on).toBe("human");
    const full = (await call(env, "task_get", { task: "media-platform#803", detail: "full" })).data;
    expect(full.gate.state).toBe("pass");
    expect(full.gate.stale).toBeUndefined();
    expect(full.next.waiting_on).toBe("human");
  });
});

let cardNo = 9000;
async function askCard(t: string, o: { at: string; status?: string; decidedAt?: string; mode?: string; replacedBy?: string }) {
  const no = ++cardNo;
  const code = `K-${no}`;
  const r = await env.db.query(
    `insert into card(project_id, task_id, no, code, type, subject_type, title, questions, status, payload, decided_by, decided_at, via, created_by, created_at)
     values ($1, $2, $3, $4, 'ask', 'ask', $5, '[]', $6, $7, $8, $9, $10, 'agent:x', $11) returning id`,
    [
      pid, t, no, code, `问题 ${code}`, o.status ?? "pending",
      JSON.stringify({ mode: o.mode ?? "blocking", ...(o.replacedBy ? { replaced_by: o.replacedBy } : {}) }),
      o.decidedAt ? "human:qingkong" : null, o.decidedAt ?? null, o.decidedAt ? "ui" : null, o.at,
    ],
  );
  return { id: r.rows[0].id as string, code };
}
const voidEvent = (cardId: string, code: string, t: string, at: string, why: string) =>
  env.db.query(
    "insert into event(at, actor, action, project_id, subject_type, subject_id, payload) values ($1, 'agent:x', 'card.void', $2, 'card', $3, $4)",
    [at, pid, cardId, JSON.stringify({ card: code, task_id: t, why })],
  );

describe("G7：作废的发问卡保留已经产生的等人时间", () => {
  it("被替换的卡从发问算到作废、被常驻授权作废的同意卡同理；查不到作废时间的不计；时间线留发问与作废，待答只剩新卡", async () => {
    const t = await openTask(811);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:s811', '2026-11-16T09:00:00Z', '2026-11-16T15:00:00Z', '2026-11-16T14:00:00Z', 'report')",
      [t],
    );
    // K-a 10:00 发问，12:00 被 K-b 替换；K-b 13:00 答了
    const b = await askCard(t, { at: "2026-11-16T12:00:00Z", status: "confirmed", decidedAt: "2026-11-16T13:00:00Z" });
    const a = await askCard(t, { at: "2026-11-16T10:00:00Z", status: "void", replacedBy: b.code });
    await voidEvent(a.id, a.code, t, "2026-11-16T12:00:00Z", `被 ${b.code} 替换`);
    // runner 同意卡 13:15 发出，13:45 被常驻授权作废
    const c = await askCard(t, { at: "2026-11-16T13:15:00Z", status: "void" });
    await voidEvent(c.id, c.code, t, "2026-11-16T13:45:00Z", "副作用已被常驻授权 G-1 覆盖");
    // 没有任何作废痕迹的老作废卡：不猜，不计
    await askCard(t, { at: "2026-11-16T13:50:00Z", status: "void" });
    // 替换时没记事件、只记了 replaced_by：退到新卡发出时间（11:00 → 12:00 的 K-b，与 K-a 重叠不重复计）
    await askCard(t, { at: "2026-11-16T11:00:00Z", status: "void", replacedBy: b.code });

    env.clock.now = new Date("2026-11-16T16:00:00Z");
    const full = (await call(env, "task_get", { task: "media-platform#811", detail: "full" })).data;
    const sl = full.process.summary.slices;
    expect(full.process.summary.duration_ms).toBe(5 * H);
    expect(sl.human.ask_ms).toBe(3 * H + 0.5 * H);
    expect(sl.agent_ms + sl.human_ms + sl.external_ms + sl.unclassified_ms).toBe(sl.total_ms);

    const tl = full.process.timeline as Array<{ kind: string; card?: string; at: string; void?: boolean; text: string }>;
    expect(tl.find((x) => x.kind === "ask" && x.card === a.code)).toMatchObject({ void: true });
    expect(Date.parse(tl.find((x) => x.kind === "ask_void" && x.card === a.code)!.at)).toBe(Date.parse("2026-11-16T12:00:00Z"));
    expect(tl.find((x) => x.kind === "ask_void" && x.card === c.code)!.text).toContain("常驻授权");
    // 当前待答 / 发问列表里没有作废卡
    expect(full.process.asks.map((x: { code: string }) => x.code)).toEqual([b.code]);
    const sum = (await call(env, "task_get", { task: "media-platform#811" })).data;
    expect(sum.asks_open).toEqual([]);
    expect(sum.time.slices.human_ms).toBe(3.5 * H);
  });
});

describe("G8：审阅页与统计页同一个耗时窗口（同一夹具断言总耗时与分类）", () => {
  const trail = (t: string, s: string, f: string, to: string) =>
    env.db.query(
      `insert into exec_trail(project_id, task_id, session_id, model, started_at, ended_at, source, reported_by) values ($1, $2, $3, 'claude-opus-5-5', $4, $5, 'manual', 'agent:x')`,
      [pid, t, s, f, to],
    );
  it("无 MR 租约到期未补 ended_at / MR 开着 / 已合入：审阅页与 stats 的 duration、各类切片相等", async () => {
    // 无 MR：09:00 领、10:00 到期、没补 ended_at，14:00 查 → 1 小时
    const t1 = await openTask(821);
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at) values ($1, 1, 'agent:s821', '2026-11-17T09:00:00Z', '2026-11-17T10:00:00Z')", [t1]);
    await trail(t1, "s821", "2026-11-17T09:00:00Z", "2026-11-17T09:30:00Z");
    // MR 开着：门绿后收尾 → 算到现在
    const t2 = await openTask(822);
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:s822', '2026-11-17T09:00:00Z', '2026-11-17T11:00:00Z', '2026-11-17T10:00:00Z', 'report')", [t2]);
    await trail(t2, "s822", "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 822, $2, $3)", [pid, t2, SHA("d")]);
    await env.db.query(
      "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at, rules_version) values ($1, $2, 822, $3, 'pass', '[]', 'agent:x', '2026-11-17T09:50:00Z', 2)",
      [pid, t2, SHA("d")],
    );
    // 已合入：算到合入
    const t3 = await openTask(823);
    await env.db.query("insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:s823', '2026-11-17T09:00:00Z', '2026-11-17T11:00:00Z', '2026-11-17T10:00:00Z', 'report')", [t3]);
    await trail(t3, "s823", "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha, state, merged_at) values ($1, 823, $2, $3, 'merged', '2026-11-17T12:00:00Z')", [pid, t3, SHA("e")]);

    env.clock.now = new Date("2026-11-17T14:00:00Z");
    // 窗口末在「现在」之后：stats 也只算到现在
    const st = (await call(env, "stats", { project: "media-platform", since: "2026-11-17T00:00:00Z", until: "2026-11-17T18:00:00Z" }, HUMAN)).data.cost_distribution;
    const expected: Record<number, number> = { 821: 1 * H, 822: 5 * H, 823: 3 * H };
    for (const iid of [821, 822, 823]) {
      const v = (await call(env, "task_get", { task: `media-platform#${iid}`, detail: "full" })).data.process.summary;
      const item = st.items.find((x: { task: string }) => x.task === `#${iid}`);
      expect(v.duration_ms).toBe(expected[iid]);
      expect(item.duration_ms).toBe(v.duration_ms);
      const pick = (s: Record<string, unknown>) => ({ agent_ms: s.agent_ms, human_ms: s.human_ms, external_ms: s.external_ms, unclassified_ms: s.unclassified_ms, human: s.human, external: s.external });
      expect(item.slices).toEqual(pick(v.slices));
    }
    const v1 = (await call(env, "task_get", { task: "media-platform#821", detail: "full" })).data.process.summary.slices;
    expect(v1).toMatchObject({ total_ms: 1 * H, agent_ms: 0.5 * H, external: { gap_ms: 0.5 * H }, unclassified_ms: 0 });
  });
});
