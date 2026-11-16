import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { createCard, createVerifyChangedCard, makeTestChangedHook } from "../../src/modules/card/create.ts";
import { compareMustHave, hitRules, pathHits, ruleTierOf } from "../../src/modules/rule/match.ts";
import { missingByRule } from "../../src/modules/rule/service.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedProject } from "./helpers.ts";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w1_mainline");
  await seedProject(env);
  await call(env, "scenario_upsert", { code: "↺B-07", name: "长暂停恢复" }, HUMAN);
  await rule(env, ["src/fhls/background*"], [{ category: "iphone" }, { category: "regression", scenario: "B-07" }], "large");
});
afterAll(() => env.cleanup());

describe("命中计算（纯函数）", () => {
  const r = (paths: string[], tier: string | null, must: Array<{ category: string; scenario?: string }> = []) =>
    ({ id: paths[0], project_id: "p", paths, must_have: must, run_when: "pre_merge", tier, reason: "", source_kind: "human", source_card_id: null, status: "active", history: [], created_by: "h", created_at: "", updated_at: "" }) as never;
  it("路径与影响范围 glob 双向相交；取并集、档位取最高；缺项去重", () => {
    expect(pathHits("src/fhls/background*", "src/fhls/background.ts")).toBe(true);
    expect(pathHits("src/fhls/background*", "src/fhls/**")).toBe(true);
    expect(pathHits("src/core/fhls/**", "src/fhls/**")).toBe(false);
    expect(pathHits("src/fhls/{background,foreground}*", "src/fhls/foreground.ts")).toBe(true);
    const rules = [r(["src/core/fhls/**"], "medium", [{ category: "iphone" }]), r(["src/fhls/background*"], "large", [{ category: "iphone" }, { category: "regression", scenario: "↺b-07" }]), r(["docs/**"], "tiny")];
    const hits = hitRules(rules, ["src/core/fhls/a.ts", "src/fhls/background.ts"]);
    expect(hits).toHaveLength(2);
    expect(ruleTierOf(hits).tier).toBe("large");
    expect(ruleTierOf([]).tier).toBe("medium");
    const cmp = compareMustHave(hits, [{ code: "C1", category: "unit" }]);
    expect(cmp.missing.map((m) => m.category + (m.scenario ?? ""))).toEqual(["iphone", "regressionB-07"]);
    expect(compareMustHave(hits, [{ code: "C1", category: "regression", scenario_ref: "B-07" }]).missing.map((m) => m.category)).toEqual(["iphone"]);
  });
});

describe("线索", () => {
  it("录 / 改 / 撤回（必填理由）/ 标重复 / 按状态类型来源筛", async () => {
    const a = (await call(env, "lead_record", { kind: "defect", text: "弹幕挡字幕", source_type: "meeting" })).data;
    const b = (await call(env, "lead_record", { kind: "defect", text: "弹幕挡住字幕了", source_type: "customer_feedback", source_ref: "doc://x" }, HUMAN)).data;
    expect(a).toMatchObject({ code: "L-1", status: "pending", recorder: "agent:sess-a" });
    expect(b.recorder).toBe("human:qingkong");
    await call(env, "lead_amend", { lead: a.code, text: "弹幕层挡住字幕", decided: true });
    expect(await raw(env, "lead_withdraw", { lead: a.code })).toMatchObject({ ok: false, code: "bad_input" });
    await call(env, "lead_mark_duplicate", { lead: b.code, of: a.code });
    await call(env, "lead_withdraw", { lead: a.code, reason: "业务已改需求，弹幕下线" });
    expect(await raw(env, "lead_amend", { lead: a.code, text: "x" })).toMatchObject({ ok: false, code: "lead_not_pending" });
    const list = (await call(env, "lead_list", { status: ["withdrawn"] })).data.leads;
    expect(list).toEqual([expect.objectContaining({ code: "L-1", withdraw_reason: "业务已改需求，弹幕下线", status_label: "已撤回", decided: true })]);
    const fb = (await call(env, "lead_list", { source_type: ["customer_feedback"], kind: "defect" })).data.leads;
    expect(fb).toEqual([expect.objectContaining({ code: "L-2", marks: ["可能重复 L-1"] })]);
  });
});

async function implementTask(title: string) {
  const l = (await call(env, "lead_record", { kind: "requirement", text: title, source_type: "conversation", decided: true })).data.code;
  const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title, leads: [l], paths: ["src/abr/x.ts"] })).data;
  await call(env, "plan_submit", { task: d.task, body: "方案", impact_paths: ["src/abr/**"] });
  const v = (await call(env, "verify_submit", { task: d.task, checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }] })).data;
  await call(env, "card_decide", { card: v.card, decision: "confirm", via: "cli" }, HUMAN);
  return d.task as string;
}

describe("拍板入口（G7）", () => {
  it("智能体只能 via=chat 且必须附人原话；系统不能拍板；已拍板的不能再拍", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "x", source_type: "conversation" })).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [l] })).data;
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "ui" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "chat" })).toMatchObject({ ok: false, code: "need_human_quote" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "chat", humanQuote: "立项" }, { kind: "system", id: "cron" })).toMatchObject({ ok: false, code: "forbidden" });
    const ok = await call(env, "card_decide", { card: d.card, decision: "confirm", via: "chat", humanQuote: "可以，立项，中档" });
    expect(ok.data.status).toBe("confirmed");
    const got = (await call(env, "card_get", { card: d.card })).data;
    expect(got.decided).toMatchObject({ via: "chat", quote: "可以，立项，中档", by: "agent:sess-a" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "card_not_pending" });
  });

  it("建议不预选：除立项卡档位题外带 preselected 的问题被拒", async () => {
    await expect(
      runWrite(env.db, HUMAN, { action: "t" }, async (w) => {
        const p = (await w.tx.query("select id from project limit 1")).rows[0].id;
        return createCard(w, { projectId: p, type: "plan", subjectType: "plan_version", title: "x", questions: [{ id: "q1", text: "?", options: [{ id: "a", label: "A" }], preselected: "a" }] });
      }),
    ).rejects.toThrow("不能预选");
  });
});

describe("规则：人改直接生效留历史；智能体出审批卡", () => {
  it("审批卡确认后规则生效，source_card 记卡", async () => {
    const r = await call(env, "rule_upsert", { paths: ["src/stats/**"], must_have: [{ category: "unit" }, { category: "iphone" }], tier: "medium", reason: "B-10 归因" });
    expect(r.data).toMatchObject({ applied: false, card: expect.stringMatching(/^K-/) });
    expect(r.next.waiting_on).toBe("human");
    const before = (await call(env, "rule_list", {})).data.rules.length;
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const rules = (await call(env, "rule_list", {})).data.rules;
    expect(rules.length).toBe(before + 1);
    const created = rules.find((x: { paths: string[] }) => x.paths[0] === "src/stats/**");
    expect(created.history[0]).toMatchObject({ op: "create", card_id: expect.any(String) });
    // 人直接改：留历史
    const u = await call(env, "rule_upsert", { id: created.id, tier: "large", reason: "提档" }, HUMAN);
    expect(u.data.rule.history.map((h: { op: string }) => h.op)).toEqual(["create", "update"]);
    expect(u.data.rule.history[1]).toMatchObject({ before: { tier: "medium" }, after: { tier: "large" }, by: "human:qingkong" });
    const m = await call(env, "rule_match", { paths: ["src/stats/a.ts"] });
    expect(m.data.rule_tier).toBe("large");
  });
});

describe("测试有改动卡（给 W2）与 missingByRule（给 W2 合入门）", () => {
  it("出卡 → 回验证设计格、不能领 → 确认后回实现并记事件", async () => {
    const task = await implementTask("测试改动样例");
    const t = (await env.db.query("select id from task where code = $1", [task])).rows[0];
    const card = await runWrite(env.db, { kind: "system", id: "w2" }, { action: "evidence.test_changed" }, (w) => createVerifyChangedCard(w, env.deps.config, t.id, "C1 测试文件哈希变了", { checkIds: ["c1"] }));
    expect(card).toMatchObject({ type: "verify", reason: "test_changed", questions: [] });
    const again = await runWrite(env.db, { kind: "system", id: "w2" }, { action: "x" }, (w) => createVerifyChangedCard(w, env.deps.config, t.id, "又变了"));
    expect(again.code).toBe(card.code);
    const g = (await call(env, "task_get", { task })).data;
    expect(g.stage).toBe("verify_design");
    expect(g.grid.find((x: { key: string }) => x.key === "verify_design").gate).toBe("waiting_human");
    expect(await raw(env, "task_claim", { task, sessionId: "s2" })).toMatchObject({ ok: false, code: "awaiting_card", message: expect.stringContaining(card.code) });
    const d = await call(env, "card_decide", { card: card.code, decision: "confirm", via: "cli" }, HUMAN);
    expect(d.data.stage).toBe("implement");
    const ev = await env.db.query("select payload from event where action = 'verify.test_change_confirmed'");
    expect(ev.rows[0].payload).toMatchObject({ card: card.code, check_ids: ["c1"] });
  });

  it("W2 钩子 onTestChanged → 出卡（同任务并入）→ 确认后 check.test_fingerprint 改写成新指纹", async () => {
    const task = await implementTask("指纹改写样例");
    const t = (await env.db.query("select id, project_id from task where code = $1", [task])).rows[0];
    const ck = (await env.db.query(`update "check" set test_fingerprint = 'old111', fingerprint_locked_at = now() where task_id = $1 returning id, code`, [t.id])).rows[0];
    const hook = makeTestChangedHook(env.deps.config);
    const info = { projectId: t.project_id, taskId: t.id, checkId: ck.id, checkCode: ck.code, oldFingerprint: "old111", newFingerprint: "new222", commit: "c3d4e5f6a7", files: [] };
    await runWrite(env.db, { kind: "system", id: "w2" }, { action: "evidence.test_changed" }, (w) => hook(w, info));
    await runWrite(env.db, { kind: "system", id: "w2" }, { action: "evidence.test_changed" }, (w) => hook(w, { ...info, newFingerprint: "new333" }));
    const cards = (await call(env, "card_list", { task })).data.cards;
    expect(cards).toHaveLength(1);
    const k = (await call(env, "card_get", { card: cards[0].code })).data;
    expect(k.payload.fingerprints).toEqual([expect.objectContaining({ checkId: ck.id, newFingerprint: "new333" })]);
    await call(env, "card_decide", { card: k.code, decision: "confirm", via: "cli" }, HUMAN);
    const after = (await env.db.query(`select test_fingerprint from "check" where id = $1`, [ck.id])).rows[0];
    expect(after.test_fingerprint).toBe("new333");
    expect((await call(env, "task_get", { task })).data).toMatchObject({ stage: "implement", lock: { test: expect.stringMatching(/^测试 new333 · /) } });
  });

  it("required_level 不填按类别默认：真机 / 冒烟 / 回归 = sealed，单测 / 人工看 = independent", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "lv", source_type: "conversation", decided: true })).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "lv", leads: [l], paths: ["src/abr/x.ts"] })).data;
    await call(env, "plan_submit", { task: d.task, body: "方案", impact_paths: ["src/abr/**"] });
    const cats = ["unit", "manual", "iphone", "android", "local_smoke", "regression"];
    const v = (await call(env, "verify_submit", { task: d.task, checks: cats.map((c) => ({ name: c, category: c, criteria: { text: "x" }, ...(c === "regression" ? { scenario_ref: "B-07" } : {}) })).concat([{ name: "显式", category: "iphone", criteria: { text: "x" }, required_level: "independent" } as never]) })).data;
    await call(env, "card_decide", { card: v.card, decision: "confirm", via: "cli" }, HUMAN);
    const rows = (await env.db.query(`select name, required_level from "check" c join task t on t.id = c.task_id where t.code = $1 order by c.code`, [d.task])).rows;
    expect(Object.fromEntries(rows.map((r) => [r.name, r.required_level]))).toEqual({ unit: "independent", manual: "independent", iphone: "sealed", android: "sealed", local_smoke: "sealed", regression: "sealed", 显式: "independent" });
  });

  it("missingByRule 按改动路径 ∪ 影响范围对照有效检查项", async () => {
    const task = await implementTask("缺项样例");
    const t = (await env.db.query("select id from task where code = $1", [task])).rows[0];
    expect(await missingByRule(env.db, t.id)).toEqual([]);
    const miss = await missingByRule(env.db, t.id, { changedPaths: ["src/fhls/background.ts"] });
    expect(miss.map((m) => `${m.category}${m.scenario ?? ""}`)).toEqual(["iphone", "regressionB-07"]);
    expect(miss[1]!.text).toContain("↺B-07");
  });
});

describe("领取轮次（G4）", () => {
  it("同任务同时一轮；同会话重复领取返回同一轮；到期后别人可领；续期 / 释放", async () => {
    const task = await implementTask("轮次样例");
    expect(await raw(env, "task_claim", { task }, agent("anonymous"))).toMatchObject({ ok: false, code: "need_session_id" });
    const a = await call(env, "task_claim", { task, sessionId: "A" }, agent("anonymous"));
    expect(a.data.handoff.round).toMatchObject({ n: 1, kind: "implement", actor: "agent:A" });
    expect(Date.parse(a.data.handoff.round.expires_at) - Date.parse(a.data.handoff.round.claimed_at)).toBe(120 * 60000);
    expect((await call(env, "task_claim", { task, sessionId: "A" }, agent("anonymous"))).data.resumed).toBe(true);
    expect(await raw(env, "task_claim", { task, sessionId: "B" }, agent("anonymous"))).toMatchObject({ ok: false, code: "round_busy" });
    expect(await raw(env, "task_renew", { task, sessionId: "B" }, agent("anonymous"))).toMatchObject({ ok: false, code: "not_your_round" });
    env.clock.now = new Date(env.clock.now.getTime() + 60 * 60000);
    const rn = await call(env, "task_renew", { task, sessionId: "A" }, agent("anonymous"));
    expect(rn.data.expires_at).toBe(new Date(env.clock.now.getTime() + 120 * 60000).toISOString());
    env.clock.now = new Date(env.clock.now.getTime() + 121 * 60000);
    expect(await raw(env, "task_renew", { task, sessionId: "A" }, agent("anonymous"))).toMatchObject({ ok: false, code: "round_expired" });
    const b = await call(env, "task_claim", { task, sessionId: "B" }, agent("anonymous"));
    expect(b.data).toMatchObject({ expired_previous: 1, handoff: { round: { n: 2, kind: "implement" }, last_round: { n: 1, end_kind: "expired", abnormal: true } } }); // F3-D1：没登记 MR，接着做仍是实现
    await call(env, "task_release", { task, sessionId: "B", reason: "交给别人" }, agent("anonymous"));
    expect((await call(env, "task_claim", { task, sessionId: "C" }, agent("anonymous"))).data.handoff.last_round).toMatchObject({ n: 2, end_kind: "release" });
  });

  it("updates：我领过的任务上别人拍板的卡", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "upd", source_type: "conversation" }, agent("U"))).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "upd", leads: [l] }, agent("U"))).data;
    const u0 = await call(env, "updates", { sessionId: "U" }, agent("anonymous"));
    await call(env, "card_decide", { card: d.card, decision: "revise", reason: "范围再收一收", via: "cli" }, HUMAN);
    const u1 = await call(env, "updates", { sessionId: "U", since: u0.data.cursor }, agent("anonymous"));
    expect(u1.data.events.map((e: { text: string }) => e.text)).toContain(`${d.card} 要改（human:qingkong · 范围再收一收）`);
    // 要改后可领立项轮、带 task 重写草稿出新卡
    const c = await call(env, "task_claim", { task: d.task, sessionId: "U" }, agent("anonymous"));
    expect(c.data.handoff.round.kind).toBe("intake");
    const d2 = await call(env, "intake_draft", { ...intakeBase, task: d.task, kind: "requirement", title: "upd（收窄）", leads: [l] }, agent("U"));
    expect(d2.data).toMatchObject({ task: d.task, card: expect.stringMatching(/^K-/) });
  });
});
