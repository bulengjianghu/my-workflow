import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedProject } from "./helpers.ts";

/** 中 / 小 / 极小档卡序（G1）+ 档位只升不降 + 方案有改动（G2）。大档见 server/test/w1-scene1.test.ts。 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w1_tiers");
  await seedProject(env);
  await rule(env, ["src/abr/**"], [{ category: "unit" }, { category: "iphone" }, { category: "android" }], "medium");
  await rule(env, ["src/ui/**"], [{ category: "unit" }, { category: "manual" }], "small");
  await rule(env, ["docs/**"], [], "tiny");
  await rule(env, ["src/fhls/background*"], [{ category: "iphone" }], "large");
});
afterAll(() => env.cleanup());

const lead = async (text: string, extra: Record<string, unknown> = {}) =>
  (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", ...extra })).data.code as string;
const checks = (cats: string[]) => cats.map((c, i) => ({ name: `检查 ${i + 1}`, category: c, criteria: { text: "判据" }, test_draft: c === "manual" ? undefined : "准备\n操作\n判断条件" }));
const pendingTypes = async (task: string) => (await call(env, "card_list", { task })).data.cards.map((c: { type: string }) => c.type);
const confirm = (card: string, answers: Record<string, string> = {}) => call(env, "card_decide", { card, decision: "confirm", answers, via: "cli" }, HUMAN);

describe("中档（默认）：立项卡 → 方案与验证卡", () => {
  it("卡序与锁定", async () => {
    const l = await lead("弱网下首帧更快");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "弱网首帧", leads: [l], paths: ["src/abr/select.ts"] });
    expect(d.data).toMatchObject({ tier: "medium", rule_tier: "medium", skipped: false });
    const intakeCard = d.data.card;
    expect(await pendingTypes(d.data.task)).toEqual(["intake"]);
    const k = await call(env, "card_get", { card: intakeCard });
    expect(k.data.questions.find((q: { id: string }) => q.id === "tier")).toMatchObject({ preselected: "medium" });
    await confirm(intakeCard);
    const task = d.data.task;
    const p = await call(env, "plan_submit", { task, body: "方案", impact_paths: ["src/abr/**"], questions: [{ id: "q1", text: "要不要一起做点播", options: [{ id: "a", label: "不" }, { id: "b", label: "一起" }], suggestion: { option: "a", reason: "下个任务" } }] });
    expect(p.data.card).toBeNull();
    expect(p.next).toMatchObject({ waiting_on: "agent" });
    expect(p.next.text).toContain("verify_submit");
    const v = await call(env, "verify_submit", { task, checks: checks(["unit", "iphone", "android"]) });
    expect(v.data.card_type).toBe("plan_verify");
    expect(v.data.missing_by_rule).toEqual([]);
    expect(await pendingTypes(task)).toEqual(["plan_verify"]);
    // 有题没答不能确认；建议不预选
    expect(await raw(env, "card_decide", { card: v.data.card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_answer" });
    const c = await confirm(v.data.card, { q1: "a" });
    expect(c.data.stage).toBe("implement");
    expect(c.next.command).toBe(`领取 GIX 任务 ${task}`);
    const g = await call(env, "task_get", { task });
    expect(g.data.lock.plan).toMatch(/^方案 v1 · .* 锁定$/);
    expect(g.data.lock.verify).toMatch(/^验证设计 v1 /);
    expect(g.data.lock.test).toBe("等实现轮第一次红");
    expect(g.data.checks.map((x: { code: string }) => x.code)).toEqual(["C1", "C2", "C3"]);
    expect(g.data.gates.cards).toMatchObject({ passed: 2, total: 2 });

    // 方案有改动：回方案格，出「方案有改动」的方案与验证卡；确认后回实现
    const p2 = await call(env, "plan_submit", { task, body: "方案 v2", impact_paths: ["src/abr/**"] });
    expect(p2.data).toMatchObject({ plan_version: 2, card_type: "plan_verify", stage: "plan" });
    const k2 = await call(env, "card_get", { card: p2.data.card });
    expect(k2.data).toMatchObject({ reason: "plan_changed", reason_text: "方案有改动" });
    expect(k2.data.questions).toEqual([]);
    const c2 = await confirm(p2.data.card);
    expect(c2.data.stage).toBe("implement");
    const g2 = await call(env, "task_get", { task });
    expect(g2.data.lock.plan).toMatch(/^方案 v2 /);
    expect(g2.data.checks).toHaveLength(3); // 验证设计没变，检查项保留
  });

  it("档位只升不降：建议档低于规则档被拒；影响范围命中大档规则自动上调、改出方案卡", async () => {
    const l = await lead("后台预加载");
    expect(await raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [l], paths: ["src/abr/a.ts"], tier_suggested: "small" })).toMatchObject({ ok: false, code: "tier_below_rule" });
    expect(await raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [l], paths: ["src/abr/a.ts"], tier_suggested: "large" })).toMatchObject({ ok: false, code: "bad_input" });
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "后台预加载", leads: [l], paths: ["src/abr/a.ts"] });
    await confirm(d.data.card);
    const p = await call(env, "plan_submit", { task: d.data.task, body: "方案", impact_paths: ["src/abr/**", "src/fhls/background.ts"] });
    expect(p.data).toMatchObject({ tier: "large", card_type: "plan" });
    expect(p.data.tier_reason).toContain("大");
  });

  it("立项卡上调档位要理由；「不做」必填理由，「先放着」线索变先放着", async () => {
    const l1 = await lead("A");
    const d1 = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "A", leads: [l1], paths: ["src/abr/a.ts"] });
    expect(await raw(env, "card_decide", { card: d1.data.card, decision: "confirm", answers: { tier: "large" }, via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "card_decide", { card: d1.data.card, decision: "confirm", answers: { tier: "small" }, via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" }); // F3-D3：档位题不再列低于规则档的选项
    expect(await raw(env, "card_decide", { card: d1.data.card, decision: "reject", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_reason" });
    const r = await call(env, "card_decide", { card: d1.data.card, decision: "confirm", answers: { tier: "large" }, reason: "涉及后台恢复", via: "cli" }, HUMAN);
    expect(r.data.stage).toBe("plan");
    expect((await call(env, "task_get", { task: d1.data.task })).data).toMatchObject({ tier: "large", tier_source: "raised", tier_reason: "涉及后台恢复" });

    const l2 = await lead("B");
    const d2 = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "B", leads: [l2], paths: [] });
    await call(env, "card_decide", { card: d2.data.card, decision: "shelve", via: "cli" }, HUMAN);
    expect((await call(env, "task_get", { task: d2.data.task })).data.stage).toBe("shelved");
    const ll = await call(env, "lead_list", { status: ["parked"] });
    expect(ll.data.leads.map((x: { code: string }) => x.code)).toContain(l2);
  });
});

describe("小档：立项卡 → 验证卡（不出方案卡）", () => {
  it("方案自动锁定、只出验证卡", async () => {
    const l = await lead("按钮文字");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "改按钮文字", leads: [l], paths: ["src/ui/button.ts"] });
    expect(d.data).toMatchObject({ tier: "small", skipped: false });
    await confirm(d.data.card);
    const p = await call(env, "plan_submit", { task: d.data.task, body: "简写方案", impact_paths: ["src/ui/**"] });
    expect(p.data).toMatchObject({ card: null, plan_status: "locked" });
    const v = await call(env, "verify_submit", { task: d.data.task, checks: checks(["unit"]) });
    expect(v.data.card_type).toBe("verify");
    expect(v.data.missing_by_rule.map((m: { category: string }) => m.category)).toEqual(["manual"]);
    expect(v.next.text).toContain("规则要求缺 1 项");
    const c = await confirm(v.data.card);
    expect(c.data.stage).toBe("implement");
    const g = await call(env, "task_get", { task: d.data.task });
    expect(g.data.grid.find((x: { key: string }) => x.key === "plan")).toMatchObject({ gate: "skipped", note: "不出方案" });
    expect(g.data.missing_by_rule).toHaveLength(1); // 不补就一直在，合入门计缺证据
  });
});

describe("极小档：免确认（立项也免）", () => {
  it("不出任何卡，验证设计自动锁定进实现", async () => {
    const l = await lead("改文档错字");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "文档错字", leads: [l], paths: ["docs/guide.md"] });
    expect(d.data).toMatchObject({ tier: "tiny", skipped: true, card: null, stage: "plan" });
    expect(d.data.skipped_reason).toContain("极小档");
    expect(d.data.issue).toMatchObject({ iid: expect.any(Number) });
    const v = await call(env, "verify_submit", { task: d.data.task, checks: checks(["local_smoke"]) });
    expect(v.data).toMatchObject({ card: null, verify_status: "locked", stage: "implement" });
    expect(await pendingTypes(d.data.task)).toEqual([]);
    const cl = await call(env, "task_claim", { task: d.data.task, sessionId: "sess-t" }, agent("anonymous"));
    expect(cl.data.handoff.round).toMatchObject({ kind: "implement", actor: "agent:sess-t" });
  });
});

describe("G1 跳过立项卡", () => {
  it("线索已决定做 / 线上回归 / 已排期 issue", async () => {
    const l1 = await lead("人说就做", { decided: true });
    const a = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "就做", leads: [l1], paths: [] });
    expect(a.data).toMatchObject({ skipped: true, stage: "plan" });
    expect(a.data.skipped_reason).toContain(`线索 ${l1} 已决定做`);

    const l2 = await call(env, "lead_record", { kind: "defect", text: "线上回归", source_type: "customer_feedback" });
    const b = await call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "线上回归", leads: [l2.data.code], severity: "online_regression" });
    expect(b.data).toMatchObject({ skipped: true, skipped_reason: "线上回归缺陷" });

    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 512, title: "已排期", milestone: "5.2.9" });
    const l3 = await call(env, "lead_record", { kind: "defect", text: "#512", source_type: "gitlab_issue" });
    const c = await call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "排期的", leads: [l3.data.code], issue: { mode: "link", main: 512, related: [513] } });
    expect(c.data.skipped_reason).toContain("已排期 issue #512");
    expect((await call(env, "task_get", { task: c.data.task })).data.issues).toEqual([
      { role: "main", issue_iid: 512, issue_url: expect.any(String) },
      { role: "related", issue_iid: 513, issue_url: null },
    ]);
  });
});
