import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { LEGACY_GATE_NOTE, normalizeGateMissing } from "../../src/modules/task/gate-legacy.ts";
import { splitCost } from "../../src/modules/trail/slices.ts";

/**
 * 精简改造 Codex 第 1 轮审核 F11–F14（任务视图 / 耗时切片 / 统计花费拆分 / 发问卡替换）。
 * F11 旧门判归一；F12 门绿等合入算到现在、过期租约按 expires_at 截断；F13 花费拆分与总额同一批窗口内会话；F14 ask_human replaces。
 */

const GL = "web/media-platform";
const H = 3600000;
let env: TestEnv;
let pid: string;
beforeAll(async () => {
  env = await createTestEnv("slim_r1_task_card");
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

describe("F11：旧规则下的门判（缺项含已取消种类 / 缺 who）", () => {
  it("纯函数：过滤 explain / review_batch / 「改过之后还没审下一轮」，其余按种类补 who；新判定不标 legacy", () => {
    const r = normalizeGateMissing([
      { kind: "explain", ref: "图解", state: "missing", reason: "还没交图解", hint: "…" },
      { kind: "review_batch", ref: "b1", reason: "没补原始输出", hint: "…" },
      { kind: "review_run", ref: "RV-1", reason: "第 1 轮交叉审核提了意见，改过之后（abcdef12）还没审第 2 轮", hint: "…" },
      { kind: "review_run", ref: "RV-2", reason: "交叉审核还在进行", hint: "…" },
      { kind: "review_run", ref: "RV-3", reason: "最近一次交叉审核没审成：额度用完", hint: "…" },
      { kind: "check", ref: "C1", state: "missing", reason: "缺证据", hint: "…" },
      { kind: "check", ref: "C2", state: "env_error", reason: "取不到", hint: "…" },
      { kind: "env", ref: "!1 改动", state: "env_error", reason: "取不到改动", hint: "…" },
      { kind: "rule", ref: "unit", state: "missing", reason: "规则要求", hint: "…" },
      { kind: "dependency", ref: "#9", reason: "依赖没合", hint: "…" },
    ]);
    expect(r.legacy).toBe(true);
    expect(r.missing.map((m) => [m.kind, m.ref, m.who])).toEqual([
      ["review_run", "RV-2", "agent"],
      ["review_run", "RV-3", "human"],
      ["check", "C1", "agent"],
      ["check", "C2", "gix"],
      ["env", "!1 改动", "gix"],
      ["rule", "unit", "agent"],
      ["dependency", "#9", "agent"],
    ]);
    const fresh = normalizeGateMissing([{ kind: "pipeline", ref: "#3", state: "env_error", reason: "x", hint: "y", who: "gix" }]);
    expect(fresh).toEqual({ legacy: false, missing: [{ kind: "pipeline", ref: "#3", state: "env_error", reason: "x", hint: "y", who: "gix" }] });
  });

  it("task_get 摘要与全量：读到旧门判 → 过滤已取消缺项、每条带 who、标 stale + 提示重跑 gate_check", async () => {
    const t = await openTask(701);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 701, $2, $3)", [pid, t, "a".repeat(40)]);
    const legacy = [
      { kind: "explain", ref: "图解 v1", state: "lint_failed", reason: "图解核对没过", hint: "改图解" },
      { kind: "review_batch", ref: "b-1", reason: "模型审核批次还没补审核者的完整原始输出", hint: "review_batch_finalize" },
      { kind: "check", ref: "C1", state: "missing", reason: "缺证据", hint: "evidence_fetch" },
      { kind: "review_run", ref: "RV-abc", reason: "最近一次交叉审核没审成：failed", hint: "重调 review_run" },
    ];
    await env.db.query(
      "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by) values ($1, $2, 701, $3, 'fail', $4, 'agent:x')",
      [pid, t, "a".repeat(40), JSON.stringify(legacy)],
    );
    const sum = (await call(env, "task_get", { task: "media-platform#701" })).data;
    expect(sum.detail).toBe("summary");
    expect(sum.gate.stale).toBe(true);
    expect(sum.gate.stale_note).toBe(LEGACY_GATE_NOTE);
    expect(sum.gate.missing.map((m: { kind: string; who: string }) => [m.kind, m.who])).toEqual([["check", "agent"], ["review_run", "human"]]);
    for (const m of sum.gate.missing) expect(["agent", "human", "gix"]).toContain(m.who);
    expect(sum.attention).toContainEqual({ kind: "gate_legacy", text: LEGACY_GATE_NOTE });

    const full = (await call(env, "task_get", { task: "media-platform#701", detail: "full" })).data;
    expect(full.gate).toMatchObject({ stale: true, stale_note: LEGACY_GATE_NOTE });
    expect(full.gate.missing.map((m: { kind: string }) => m.kind)).toEqual(["check", "review_run"]);
    expect(full.gate.missing.every((m: { who?: string }) => !!m.who)).toBe(true);

    // 新规则下重判过（rules_version 2，每条带 who、没有已取消种类）→ 不再标 stale（r2 F11：过期按 rules_version 判）
    await env.db.query(
      "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at, rules_version) values ($1, $2, 701, $3, 'fail', $4, 'agent:x', now() + interval '1 minute', 2)",
      [pid, t, "a".repeat(40), JSON.stringify([{ kind: "check", ref: "C1", state: "missing", reason: "缺证据", hint: "evidence_fetch", who: "agent" }])],
    );
    const sum2 = (await call(env, "task_get", { task: "media-platform#701" })).data;
    expect(sum2.gate.stale).toBeUndefined();
    expect(sum2.gate.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", who: "agent" })]);
    expect(sum2.attention.map((a: { kind: string }) => a.kind)).not.toContain("gate_legacy");
  });
});

describe("F12：耗时切片的统计窗口", () => {
  it("门绿后 round_report 收尾、MR 还开着 → 统计到查询时刻，之后的时间算「等人：门绿等合入」", async () => {
    const t = await openTask(702);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:s702', '2026-11-16T09:00:00Z', '2026-11-16T11:00:00Z', '2026-11-16T10:00:00Z', 'report')",
      [t],
    );
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 702, $2, $3)", [pid, t, "b".repeat(40)]);
    await env.db.query(
      "insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, missing, created_by, created_at, rules_version) values ($1, $2, 702, $3, 'pass', '[]', 'agent:x', '2026-11-16T09:50:00Z', 2)",
      [pid, t, "b".repeat(40)],
    );
    env.clock.now = new Date("2026-11-16T14:00:00Z");
    const full = (await call(env, "task_get", { task: "media-platform#702", detail: "full" })).data;
    const s = full.process.summary;
    expect(Date.parse(s.ended_at)).toBe(Date.parse("2026-11-16T14:00:00Z"));
    expect(s.duration_ms).toBe(5 * H);
    expect(s.slices.human.merge_wait_ms).toBe(4 * H + 10 * 60000);
    expect(s.slices.agent_ms + s.slices.human_ms + s.slices.external_ms + s.slices.unclassified_ms).toBe(s.slices.total_ms);
    const sum = (await call(env, "task_get", { task: "media-platform#702" })).data;
    expect(sum.time.slices.human_ms).toBe(4 * H + 10 * 60000);
  });

  it("执行段没补写 ended_at、租约已过期、没有 MR → 窗口也截到 expires_at（r2 G8：与 stats 同口径），过期之后不计", async () => {
    const t = await openTask(703);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at) values ($1, 1, 'agent:s703', '2026-11-16T09:00:00Z', '2026-11-16T10:00:00Z')",
      [t],
    );
    await env.db.query(
      `insert into exec_trail(project_id, task_id, session_id, model, started_at, ended_at, source, reported_by)
       values ($1, $2, 's703', 'claude-opus-5-5', '2026-11-16T09:00:00Z', '2026-11-16T09:30:00Z', 'manual', 'agent:s703')`,
      [pid, t],
    );
    env.clock.now = new Date("2026-11-16T14:00:00Z");
    const sl = (await call(env, "task_get", { task: "media-platform#703", detail: "full" })).data.process.summary.slices;
    expect(sl).toMatchObject({ total_ms: 1 * H, agent_ms: 0.5 * H, external: { gap_ms: 0.5 * H }, unclassified_ms: 0 });
  });
});

describe("F13：统计里的花费拆分与总额同一批窗口内会话", () => {
  it("窗口外的会话不进拆分", async () => {
    const t = await openTask(704);
    await env.db.query(
      "insert into round(task_id, n, actor, claimed_at, expires_at, ended_at, end_kind) values ($1, 1, 'agent:s704', '2026-11-10T09:00:00Z', '2026-11-10T11:00:00Z', '2026-11-16T12:00:00Z', 'report')",
      [t],
    );
    await env.db.query(
      `insert into exec_trail(project_id, task_id, session_id, model, started_at, ended_at, input_tokens, output_tokens, source, reported_by) values
         ($1, $2, 's704-old', 'claude-opus-5-5', '2026-11-10T09:00:00Z', '2026-11-10T10:00:00Z', 2000000, 100000, 'manual', 'agent:s704'),
         ($1, $2, 's704-new', 'claude-opus-5-5', '2026-11-16T10:00:00Z', '2026-11-16T11:00:00Z', 1000000, 0, 'manual', 'agent:s704')`,
      [pid, t],
    );
    const s = await call(env, "stats", { project: "media-platform", since: "2026-11-16T00:00:00Z", until: "2026-11-17T00:00:00Z" }, HUMAN);
    const item = s.data.cost_distribution.items.find((x: { task: string }) => x.task === "#704");
    expect(item.sessions).toBe(1);
    expect(item.tokens.input).toBe(1000000);
    const expected = splitCost([{ model: "claude-opus-5-5", detail: null, input_tokens: 1000000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }])!;
    expect(item.cost_split).toEqual(expected);
    expect(item.cost_split.write).toBe(0);
  });
});

describe("F14：ask_human replaces 替换没答的发问卡", () => {
  const A = agent("s705");
  const base = { task: "media-platform#705", sessionId: "s705", why_human: "产品取舍", mode: "blocking" as const };
  it("缺字段的 blocking 卡：hint 叫带 replaces 重发；重发后旧卡作废、新卡替它等人", async () => {
    seedIssue(env, 705, { title: "回看入口", path: GL });
    await call(env, "task_claim", { task: "media-platform#705", sessionId: "s705" }, A);
    const first = await call(env, "ask_human", { ...base, question: "入口放哪？", options: [{ id: "a", label: "播放器" }, { id: "b", label: "节目单" }] }, A);
    expect(first.data.hint).toContain(`replaces: "${first.data.card}"`);
    expect(first.data.hint).not.toContain("旧卡不用撤");

    const second = await call(env, "ask_human", {
      ...base,
      question: "入口放哪？",
      context: "用户想看错过的直播片段。",
      options: [
        { id: "a", label: "播放器", effect: "进度条能往回拖", change_cost: "改播放器，2 天" },
        { id: "b", label: "节目单", effect: "多一个回看按钮", change_cost: "改节目单，半天" },
      ],
      reversible: { can: true },
      replaces: first.data.card,
    }, A);
    expect(second.data.hint).toBeUndefined();
    expect(second.data.replaced).toBe(first.data.card);
    const old = (await env.db.query("select status, payload from card where code = $1", [first.data.card])).rows[0];
    expect(old.status).toBe("void");
    expect(old.payload.replaced_by).toBe(second.data.card);
    const nw = (await call(env, "card_get", { card: second.data.card, project: "media-platform" }, HUMAN)).data;
    expect(nw.status).toBe("pending");
    expect(nw.payload.replaces).toBe(first.data.card);
    const ev = await env.db.query("select payload from event where action = 'card.void' and payload->>'card' = $1", [first.data.card]);
    expect(ev.rows[0].payload).toMatchObject({ replaced_by: second.data.card });

    // 等人列表、任务摘要、next 都只剩新卡
    const pending = (await call(env, "card_list", { project: "media-platform", task: "media-platform#705" }, HUMAN)).data.cards.map((c: { code: string }) => c.code);
    expect(pending).toEqual([second.data.card]);
    const sum = (await call(env, "task_get", { task: "media-platform#705" })).data;
    expect(sum.asks_open.map((a: { code: string }) => a.code)).toEqual([second.data.card]);
    expect(sum.next.text).toContain(second.data.card);
    expect(sum.next.text).not.toContain(`${first.data.card}：`);

    // 回答新卡后不再等人
    await call(env, "card_decide", { project: "media-platform", card: second.data.card, decision: "confirm", answers: { q: "a" }, via: "ui" }, HUMAN);
    const after = (await call(env, "task_get", { task: "media-platform#705" })).data;
    expect(after.asks_open).toEqual([]);
    expect(after.next.waiting_on).not.toBe("human");
  });

  it("只能替换同任务、还没答的发问卡：已答 / 已作废 / 别的任务 / 不存在 → bad_input，且不留下新卡", async () => {
    const answered = (await env.db.query("select code from card where task_id = $1 and status = 'confirmed' order by no desc limit 1", [await tid("#705")])).rows[0].code;
    const voided = (await env.db.query("select code from card where task_id = $1 and status = 'void' order by no limit 1", [await tid("#705")])).rows[0].code;
    seedIssue(env, 706, { title: "别的任务", path: GL });
    await call(env, "task_claim", { task: "media-platform#706", sessionId: "s706" }, agent("s706"));
    const other = await call(env, "ask_human", { task: "media-platform#706", sessionId: "s706", why_human: "x", mode: "blocking", question: "别的问题" }, agent("s706"));
    const before = Number((await env.db.query("select count(*)::int as n from card")).rows[0].n);
    for (const replaces of [answered, voided, other.data.card, "K-9999"]) {
      const r = await raw(env, "ask_human", { ...base, question: "再问", replaces }, A);
      expect(r).toMatchObject({ ok: false, code: "bad_input" });
    }
    expect(await raw(env, "ask_human", { ...base, question: "再问", replaces: "C1" }, A)).toMatchObject({ ok: false });
    expect(Number((await env.db.query("select count(*)::int as n from card")).rows[0].n)).toBe(before);
    expect((await env.db.query("select status from card where code = $1", [other.data.card])).rows[0].status).toBe("pending");
  });
});
