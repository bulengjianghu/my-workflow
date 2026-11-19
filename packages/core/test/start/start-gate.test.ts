import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, seedPlanWithExplain, type TestEnv } from "../../src/testing/index.ts";
import { missingByRule } from "../../src/modules/rule/service.ts";
import { checksDiffOf } from "../../src/modules/plan/start.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedIssue, seedProject } from "../w1/helpers.ts";

/** 开始门服务端（S1 / S2 / S3 / S4 / S6，计划「接口约定」第 1–4 条） */

let env: TestEnv;
const tick = (min: number) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));

const intent = (o: { readiness?: "ready" | "needs_alignment"; inferred?: boolean; goal?: string } = {}) => ({
  statements: [
    { part: "now", text: "切后台 20 秒回来黑屏", source: { kind: "issue", ref: "#1 原文" } },
    { part: "goal", text: o.goal ?? "切回来 1 秒内恢复播放", source: o.inferred ? { kind: "inferred" } : { kind: "issue", ref: "#1 原文" } },
    { part: "done", text: "iPhone 切后台 20 秒 ×5 都恢复", source: { kind: "rule", ref: "规则 fhls" } },
  ],
  readiness: o.readiness ?? "ready",
  reason: "每条都有出处",
});

const taskId = async (iid: number) => (await env.db.query("select id from task where issue_iid = $1", [iid])).rows[0]!.id as string;

beforeAll(async () => {
  env = await createTestEnv("start_gate");
  await seedProject(env);
  await rule(env, ["src/fhls/background*"], [{ category: "iphone" }]);
});
afterAll(() => env.cleanup());

describe("plan_submit phase / intent（S1）", () => {
  it("phase=start：必须带 intent，body / impact_paths 可省；写入 phase、intent、检查项基线；正文由任务模型生成", async () => {
    seedIssue(env, 1, { title: "切后台黑屏" });
    await call(env, "task_open", { task: "#1" });
    await call(env, "checks_upsert", { task: "#1", checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }] });
    expect(await raw(env, "plan_submit", { task: "#1", phase: "start" })).toMatchObject({ ok: false, code: "bad_input" });
    const s = await call(env, "plan_submit", { task: "#1", phase: "start", intent: intent() });
    expect(s.data).toMatchObject({ version: 1, phase: "start", readiness: "ready", hint: null, summary: "切回来 1 秒内恢复播放" });
    expect(s.data.checks_baseline).toEqual([expect.objectContaining({ code: "C1", name: "单测", category: "unit", criteria: { text: "x" }, when: "pre_merge", source: "agent", required_level: "independent" })]);
    expect(s.next.text).toContain("开始档案 v1 已记");
    const row = (await env.db.query("select phase, intent, checks_baseline, body, impact_paths, created_by from plan_doc where task_id = $1", [await taskId(1)])).rows[0];
    expect(row).toMatchObject({ phase: "start", intent: intent(), impact_paths: [], created_by: "agent:sess-a" });
    expect(row.body).toContain("**做完**");
    expect(row.body).toContain("切回来 1 秒内恢复播放（issue：#1 原文）");
  });

  it("readiness=ready 却有 inferred 来源：不拒，返回 hint；needs_alignment 不提示", async () => {
    seedIssue(env, 2);
    await call(env, "task_open", { task: "#2" });
    const a = await call(env, "plan_submit", { task: "#2", phase: "start", intent: intent({ inferred: true }) });
    expect(a.data.hint).toMatch(/1 条陈述来源是 inferred/);
    expect(a.next.text).toContain("提示：");
    const b = await call(env, "plan_submit", { task: "#2", phase: "start", intent: intent({ inferred: true, readiness: "needs_alignment" }) });
    expect(b.data.hint).toBeNull();
    // P1：需要对齐出开始门卡，不再用普通发问卡
    expect(b.data.start_card).toMatch(/^K-/);
    expect(b.next.text).toContain(`已出开始门卡 ${b.data.start_card}`);
  });

  it("默认 phase=plan：仍要 body 和 impact_paths，不收 intent；新列默认 plan / null；版本号与开始档案共用一个序号", async () => {
    seedIssue(env, 3);
    await call(env, "task_open", { task: "#3" });
    expect(await raw(env, "plan_submit", { task: "#3", impact_paths: ["src/a/**"] })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "plan_submit", { task: "#3", body: "方案" })).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "plan_submit", { task: "#3", body: "方案", impact_paths: ["src/a/**"], intent: intent() })).toMatchObject({ ok: false, code: "bad_input" });
    await call(env, "plan_submit", { task: "#3", phase: "start", intent: intent() });
    const p = await call(env, "plan_submit", { task: "#3", body: "方案", impact_paths: ["src/a/**"] });
    expect(p.data).toMatchObject({ version: 2, phase: "plan", hint: null });
    expect(p.data.checks_baseline).toBeUndefined();
    const rows = (await env.db.query("select version, phase, intent, checks_baseline from plan_doc where task_id = $1 order by version", [await taskId(3)])).rows;
    expect(rows.map((r) => [r.version, r.phase])).toEqual([[1, "start"], [2, "plan"]]);
    expect(rows[1]).toMatchObject({ intent: null, checks_baseline: null });
    // 方案视图只认 phase=plan
    const v = (await call(env, "task_get", { task: "#3", detail: "full" }, HUMAN)).data;
    expect(v.plan.version).toBe(2);
    expect(v.plan_history.map((d: { version: number }) => d.version)).toEqual([2]);
    expect(v.intent).toMatchObject({ version: 1, readiness: "ready", by: "agent:sess-a" });
  });

  it("只有开始档案时：方案为空；开始档案的空影响范围不冲掉规则命中（taskPaths 只认方案档案）", async () => {
    seedIssue(env, 4);
    await call(env, "task_open", { task: "#4" });
    await call(env, "plan_submit", { task: "#4", phase: "start", intent: intent() });
    expect((await call(env, "task_get", { task: "#4", detail: "full" }, HUMAN)).data.plan).toBeNull();
    await call(env, "plan_submit", { task: "#4", body: "方案", impact_paths: ["src/fhls/background*"] });
    await call(env, "plan_submit", { task: "#4", phase: "start", intent: intent({ goal: "前提变了" }) });
    const v = (await call(env, "task_get", { task: "#4", detail: "full" }, HUMAN)).data;
    expect(v.checks.none_required).toBe(false);
    expect(v.plan.impact_paths).toEqual(["src/fhls/background*"]);
    // 规则要求项（iPhone）方案档案时已补上，再写开始档案后规则下限不缺
    expect(await missingByRule(env.db, await taskId(4))).toEqual([]);
  });

  it("旧数据兼容：迁移前的方案档案（不写 phase）读成 plan；没有开始档案时 intent / checks_diff 为 null、历史为空", async () => {
    seedIssue(env, 5);
    await call(env, "task_open", { task: "#5" });
    await seedPlanWithExplain(env.db, env.deps.config, { taskId: await taskId(5), projectKey: "h5player", slug: "5" });
    const v = (await call(env, "task_get", { task: "#5", detail: "full" }, HUMAN)).data;
    expect(v.plan.version).toBe(1);
    expect(v).toMatchObject({ intent: null, intent_history: [], checks_diff: null, deviations: [] });
    expect(v.attention.filter((a: { kind: string }) => ["intent_changed", "check_changed"].includes(a.kind))).toEqual([]);
    const s = (await call(env, "task_get", { task: "#5", detail: "summary" }, HUMAN)).data;
    expect(s.intent).toBeNull();
  });

  it("只追加：开始档案的 phase / intent / checks_baseline 改不了；开始档案缺 intent 入不了库", async () => {
    const id = await taskId(1);
    await expect(env.db.query("update plan_doc set intent = '{}'::jsonb where task_id = $1", [id])).rejects.toThrow(/只追加/);
    await expect(env.db.query("update plan_doc set phase = 'plan' where task_id = $1", [id])).rejects.toThrow(/只追加/);
    await expect(env.db.query("delete from plan_doc where task_id = $1", [id])).rejects.toThrow(/只追加/);
    await expect(
      env.db.query("insert into plan_doc(task_id, version, phase, body, created_by) values ($1, 99, 'start', 'x', 'test')", [id]),
    ).rejects.toThrow(/plan_doc_start_has_intent/);
  });
});

describe("检查项基线与差异（S2）", () => {
  it("checksDiffOf：没有基线为 null", () => {
    expect(checksDiffOf(null, [])).toBeNull();
  });

  it("增 / 删 / 改判据 / 挪到合入后 → checks_diff；删除、判据改动、挪到合入后进 attention（check_changed），新增和改名不进；不影响门", async () => {
    seedIssue(env, 10, { title: "基线" });
    await call(env, "task_open", { task: "#10" });
    await call(env, "checks_upsert", {
      task: "#10",
      checks: [
        { name: "单测", category: "unit", criteria: { text: "a" } },
        { name: "人工看", category: "manual", criteria: { text: "b" } },
        { name: "冒烟", category: "local_smoke", criteria: { text: "c" } },
        { name: "旧名", category: "unit", criteria: { text: "d" } },
      ],
    });
    await call(env, "plan_submit", { task: "#10", phase: "start", intent: intent() });
    let v = (await call(env, "task_get", { task: "#10", detail: "full" }, HUMAN)).data;
    expect(v.checks_diff).toEqual({ baseline_version: 1, added: [], removed: [], changed: [] });
    tick(5);
    await call(env, "checks_upsert", {
      task: "#10",
      checks: [
        { code: "C1", name: "单测", category: "unit", criteria: { text: "a 放宽" } },
        { code: "C3", name: "冒烟", category: "local_smoke", criteria: { text: "c" }, when: "post_merge" },
        { code: "C4", name: "新名", category: "unit", criteria: { text: "d" } },
        { name: "新加的", category: "unit", criteria: { text: "e" } },
      ],
      remove: ["C2"],
    });
    v = (await call(env, "task_get", { task: "#10", detail: "full" }, HUMAN)).data;
    expect(v.checks_diff).toEqual({
      baseline_version: 1,
      added: ["C5"],
      removed: [{ code: "C2", name: "人工看" }],
      changed: [
        { code: "C1", field: "criteria", from: { text: "a" }, to: { text: "a 放宽" } },
        { code: "C3", field: "when", from: "pre_merge", to: "post_merge" },
        { code: "C4", field: "name", from: "旧名", to: "新名" },
      ],
    });
    const att = v.attention.filter((a: { kind: string }) => a.kind === "check_changed");
    expect(att.map((a: { check: string; change: string }) => [a.check, a.change])).toEqual([["C2", "removed"], ["C1", "changed"], ["C3", "changed"]]);
    expect(att[2].text).toContain("C3 从合入前挪到了合入后");
    expect(v.deviations.map((d: { kind: string; ref: string }) => [d.kind, d.ref])).toEqual([
      ["check_removed", "C2"], ["check_changed", "C1"], ["check_moved", "C3"], ["check_changed", "C4"],
    ]);
    // 只提示：门缺项里没有这些
    expect(JSON.stringify(v.gate.missing)).not.toMatch(/check_changed|intent_changed/);
    // summary 视图：attention 带上，intent 摘要
    const s = (await call(env, "task_get", { task: "#10", detail: "summary" }, HUMAN)).data;
    expect(s.attention.some((a: { kind: string }) => a.kind === "check_changed")).toBe(true);
    expect(s.intent).toEqual({ readiness: "ready", goal: "切回来 1 秒内恢复播放", inferred: 0, agent: 0 });
  });

  it("重新进入开始门：以最新一版开始档案为基线", async () => {
    tick(5);
    await call(env, "plan_submit", { task: "#10", phase: "start", intent: intent() });
    const v = (await call(env, "task_get", { task: "#10", detail: "full" }, HUMAN)).data;
    expect(v.checks_diff).toEqual({ baseline_version: 2, added: [], removed: [], changed: [] });
  });
});

describe("中途偏离（S4）与偏离清单（S6）", () => {
  it("一版开始档案不出 intent_changed；第二版出，带改前改后；deviations 汇总方案改版与先按建议做的发问", async () => {
    seedIssue(env, 20, { title: "偏离" });
    await call(env, "task_open", { task: "#20" });
    await call(env, "plan_submit", { task: "#20", phase: "start", intent: intent() });
    let v = (await call(env, "task_get", { task: "#20", detail: "full" }, HUMAN)).data;
    expect(v.attention.filter((a: { kind: string }) => a.kind === "intent_changed")).toEqual([]);
    expect(v.intent_history).toHaveLength(1);

    tick(5);
    await call(env, "plan_submit", { task: "#20", body: "方案一", impact_paths: ["src/a/**"], summary: "先改 A" });
    tick(5);
    await call(env, "plan_submit", { task: "#20", body: "方案二", impact_paths: ["src/a/**"], summary: "改成 B" });
    tick(5);
    await call(env, "ask_human", { task: "#20", question: "要不要顺手改 C？", why_human: "范围取舍", mode: "proceeding", options: [{ id: "a", label: "改" }, { id: "b", label: "不改" }], suggestion: { option: "b", reason: "范围外" } });
    tick(5);
    await call(env, "plan_submit", { task: "#20", phase: "start", intent: intent({ goal: "切回来 3 秒内恢复播放", inferred: true, readiness: "needs_alignment" }) });

    v = (await call(env, "task_get", { task: "#20", detail: "full" }, HUMAN)).data;
    const ic = v.attention.filter((a: { kind: string }) => a.kind === "intent_changed");
    expect(ic).toHaveLength(1);
    expect(ic[0]).toMatchObject({ from: { version: 1, readiness: "ready" }, to: { version: 4, readiness: "needs_alignment" }, versions: [1, 4] });
    expect(ic[0].diff.added).toEqual([{ part: "goal", text: "切回来 3 秒内恢复播放", source: { kind: "inferred" } }]);
    expect(ic[0].diff.removed).toEqual([{ part: "goal", text: "切回来 1 秒内恢复播放", source: { kind: "issue", ref: "#1 原文" } }]);
    expect(ic[0].text).toMatch(/v1 → v4.*新增 1 条（做完）.*去掉 1 条（做完）.*ready 变成 needs_alignment/);
    expect(v.intent).toMatchObject({ version: 4, readiness: "needs_alignment" });
    expect(v.intent_history.map((x: { version: number }) => x.version)).toEqual([1, 4]);
    const kinds = v.deviations.map((d: { kind: string }) => d.kind);
    expect(kinds).toEqual(["intent_changed", "plan_changed", "ask_unanswered"]);
    expect(v.deviations[1]).toMatchObject({ ref: "v3", text: "方案改到 v3：改成 B" });
    expect(v.process.timeline.filter((x: { kind: string }) => x.kind === "intent").map((x: { version: number }) => x.version)).toEqual([1, 4]);
    const s = (await call(env, "task_get", { task: "#20", detail: "summary" }, HUMAN)).data;
    expect(s.intent).toEqual({ readiness: "needs_alignment", goal: "切回来 3 秒内恢复播放", inferred: 1, agent: 0 });
  });

  it("task_claim 任务包带 intent 与 checks_baseline；没有开始档案时为 null", async () => {
    const a = (await call(env, "task_claim", { task: "h5player#20", sessionId: "S20" }, agent("anonymous"))).data.package;
    expect(a.intent).toMatchObject({ version: 4, readiness: "needs_alignment" });
    expect(a.checks_baseline).toEqual({ version: 4, checks: [] });
    expect(a.must_report[0]).toContain("phase=start");
    seedIssue(env, 21);
    const b = (await call(env, "task_claim", { task: "h5player#21", sessionId: "S21" }, agent("anonymous"))).data.package;
    expect(b).toMatchObject({ intent: null, checks_baseline: null, checks_diff: null });
  });
});

describe("线索立项带任务模型（S3）", () => {
  it("立项卡 payload 分 authorize / intent 两块；确认后写第一版开始档案（人确认的，P1 来历改成「你确认过的」）", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "弹幕要能关", source_type: "conversation" })).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "弹幕开关", leads: [l], intent: intent({ inferred: true }) })).data;
    expect(d.intent_hint).toMatch(/inferred/);
    const card = (await call(env, "card_get", { card: d.card }, HUMAN)).data;
    expect(card.intake.authorize).toMatchObject({ leads: [{ code: l, decided: false }], priority: { level: "high", reason: "客户在催" }, severity: null });
    expect(card.intake.intent).toMatchObject({ readiness: "ready", inferred: 1, statements: intent({ inferred: true }).statements });
    expect(card.payload.authorize).toBeTruthy();

    const ok = await call(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(ok.data.effects).toMatchObject({ start_version: 1 });
    const ref = ok.data.effects.task as string;
    const v = (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data;
    const st = intent({ inferred: true }).statements;
    expect(v.intent).toMatchObject({ version: 1, readiness: "ready", by: "human:qingkong", inferred: 0, statements: [st[0], { ...st[1], source: { kind: "human", ref: `${d.card} 确认（原为推断）` } }, st[2]] });
    expect(v.start_contract).toMatchObject({ status: "confirmed", confirmed_by: "human:qingkong", card: d.card, items: st.map((x) => ({ part: x.part, text: x.text, origin: "you" })) });
    expect(v.checks_diff).toEqual({ baseline_version: 1, added: [], removed: [], changed: [] });
    expect(v.plan).toBeNull();
  });

  it("立项不带 intent：范围当条文写成开工约定（P1）；旧立项卡（没有 authorize 块）card_get 从 payload 补出 authorize", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "字幕要能调大小", source_type: "conversation" })).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "字幕大小", leads: [l] })).data;
    await env.db.query("update card set payload = payload - 'authorize' - 'intent' where code = $1", [d.card]);
    const card = (await call(env, "card_get", { card: d.card }, HUMAN)).data;
    expect(card.intake).toMatchObject({ authorize: { leads: [{ code: l }], priority: { level: "high" } }, intent: null });
    const ok = await call(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(ok.data.effects.start_version).toBe(1);
    const v = (await call(env, "task_get", { task: ok.data.effects.task, detail: "full" }, HUMAN)).data;
    expect(v.start_contract).toMatchObject({ status: "confirmed", items: [{ part: "goal", text: "做这件事", origin: "you" }, { part: "out", text: "不做那件事", origin: "you" }] });
  });

  it("不出卡直接建任务（人已明说就做）时也把任务模型写成开始档案", async () => {
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "直接做", decided_reason: "就做吧", intent: intent() })).data;
    expect(d).toMatchObject({ card: null, start_version: 1, intent_hint: null });
    const v = (await call(env, "task_get", { task: d.task, detail: "full" }, HUMAN)).data;
    expect(v.intent).toMatchObject({ version: 1, by: "system:intake" });
  });
});
