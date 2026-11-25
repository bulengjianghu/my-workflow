import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { compareMustHave, hitRules, pathHits } from "../../src/modules/rule/match.ts";
import { missingByRule } from "../../src/modules/rule/service.ts";
import { parseIssueRef } from "../../src/modules/task/repo.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedIssue, seedProject } from "./helpers.ts";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("w1_mainline");
  await seedProject(env);
  await call(env, "scenario_upsert", { code: "↺B-07", name: "长暂停恢复" }, HUMAN);
  await rule(env, ["src/fhls/background*"], [{ category: "iphone" }, { category: "regression", scenario: "B-07" }]);
});
afterAll(() => env.cleanup());

describe("命中计算（纯函数）", () => {
  const r = (paths: string[], must: Array<{ category: string; scenario?: string }> = []) =>
    ({ id: paths[0], project_id: "p", paths, must_have: must, run_when: "pre_merge", reason: "", source_kind: "human", source_card_id: null, status: "active", history: [], created_by: "h", created_at: "", updated_at: "" }) as never;
  it("路径与影响范围 glob 双向相交；取并集；缺项去重", () => {
    expect(pathHits("src/fhls/background*", "src/fhls/background.ts")).toBe(true);
    expect(pathHits("src/fhls/background*", "src/fhls/**")).toBe(true);
    expect(pathHits("src/core/fhls/**", "src/fhls/**")).toBe(false);
    expect(pathHits("src/fhls/{background,foreground}*", "src/fhls/foreground.ts")).toBe(true);
    const rules = [r(["src/core/fhls/**"], [{ category: "iphone" }]), r(["src/fhls/background*"], [{ category: "iphone" }, { category: "regression", scenario: "↺b-07" }]), r(["docs/**"])];
    const hits = hitRules(rules, ["src/core/fhls/a.ts", "src/fhls/background.ts"]);
    expect(hits).toHaveLength(2);
    const cmp = compareMustHave(hits, [{ code: "C1", category: "unit" }]);
    expect(cmp.missing.map((m) => m.category + (m.scenario ?? ""))).toEqual(["iphone", "regressionB-07"]);
    expect(compareMustHave(hits, [{ code: "C1", category: "regression", scenario_ref: "B-07" }]).missing.map((m) => m.category)).toEqual(["iphone"]);
  });

  it("任务引用：项目#号 / #号 / 号 / issue 链接", () => {
    expect(parseIssueRef("media-platform#104")).toEqual({ projectKey: "media-platform", iid: 104 });
    expect(parseIssueRef("#104")).toEqual({ iid: 104 });
    expect(parseIssueRef("104")).toEqual({ iid: 104 });
    expect(parseIssueRef("https://gitlab.iptco.me/lsst/media-platform/-/issues/104")).toEqual({ gitlabPath: "lsst/media-platform", iid: 104 });
    expect(parseIssueRef("L-3")).toBeNull();
  });
});

describe("线索", () => {
  it("录 / 改 / 撤回（必填理由）/ 标重复 / 按状态类型来源筛", async () => {
    const a = (await call(env, "lead_record", { kind: "defect", text: "弹幕挡字幕", source_type: "meeting" })).data;
    const b = (await call(env, "lead_record", { kind: "defect", text: "弹幕挡住字幕了", source_type: "customer_feedback", source_ref: "doc://x" }, HUMAN)).data;
    expect(a).toMatchObject({ code: "L-1", status: "pending", recorder: "agent:sess-a" });
    expect(b.recorder).toBe("human:qingkong");
    await call(env, "lead_amend", { lead: a.code, text: "弹幕层挡住字幕", decided: true, decided_quote: "这个做" });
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

describe("拍板入口（G7）", () => {
  it("智能体只能 via=chat 且必须附人原话；系统不能拍板；已拍板的不能再拍", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "x", source_type: "conversation" })).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [l] })).data;
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "ui" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "chat" })).toMatchObject({ ok: false, code: "need_human_quote" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "chat", humanQuote: "立项" }, { kind: "system", id: "cron" })).toMatchObject({ ok: false, code: "forbidden" });
    const ok = await call(env, "card_decide", { card: d.card, decision: "confirm", via: "chat", humanQuote: "可以，立项" });
    expect(ok.data.status).toBe("confirmed");
    const got = (await call(env, "card_get", { card: d.card })).data;
    expect(got.decided).toMatchObject({ via: "chat", quote: "可以，立项", by: "agent:sess-a" });
    expect(await raw(env, "card_decide", { card: d.card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "card_not_pending" });
  });
});

describe("规则：人改直接生效留历史；智能体出审批卡", () => {
  it("审批卡确认后规则生效，source_card 记卡", async () => {
    const r = await call(env, "rule_upsert", { paths: ["src/stats/**"], must_have: [{ category: "unit" }, { category: "iphone" }], reason: "B-10 归因" });
    expect(r.data).toMatchObject({ applied: false, card: expect.stringMatching(/^K-/) });
    expect(r.next.waiting_on).toBe("human");
    const before = (await call(env, "rule_list", {})).data.rules.length;
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const rules = (await call(env, "rule_list", {})).data.rules;
    expect(rules.length).toBe(before + 1);
    const created = rules.find((x: { paths: string[] }) => x.paths[0] === "src/stats/**");
    expect(created.history[0]).toMatchObject({ op: "create", card_id: expect.any(String) });
    expect(created.tier).toBeUndefined();
    const u = await call(env, "rule_upsert", { id: created.id, run_when: "post_merge", reason: "改成合入后验" }, HUMAN);
    expect(u.data.rule.history.map((h: { op: string }) => h.op)).toEqual(["create", "update"]);
    expect(u.data.rule.history[1]).toMatchObject({ before: { run_when: "pre_merge" }, after: { run_when: "post_merge" }, by: "human:qingkong" });
  });
});

describe("检查项随时上报，规则下限 GIX 补（X4）", () => {
  it("checks_upsert 增 / 改 / 删；方案影响范围命中规则 → 自动补「规则要求」检查项，删不掉、改不了类别", async () => {
    seedIssue(env, 301, { title: "检查项样例" });
    await call(env, "task_open", { task: "#301" });
    const a = await call(env, "checks_upsert", { task: "#301", checks: [{ name: "单测", category: "unit", criteria: { text: "x" } }, { name: "看", category: "manual", criteria: { text: "y" } }] });
    expect(a.data).toMatchObject({ added: ["C1", "C2"], rule_added: [] });
    const p = await call(env, "plan_submit", { task: "#301", body: "方案", impact_paths: ["src/fhls/background*"] });
    expect(p.data.rule_added).toEqual(["C3", "C4"]);
    const rows = (await env.db.query(`select c.code, c.name, c.category, c.source from "check" c join task t on t.id = c.task_id where t.code = '#301' and c.status = 'active' order by c.code`)).rows;
    expect(rows.map((r) => `${r.code}:${r.category}:${r.source}`)).toEqual(["C1:unit:agent", "C2:manual:agent", "C3:iphone:rule", "C4:regression:rule"]);
    expect(await raw(env, "checks_upsert", { task: "#301", remove: ["C3"] })).toMatchObject({ ok: false, code: "rule_required" });
    expect(await raw(env, "checks_upsert", { task: "#301", checks: [{ code: "C3", name: "改成单测", category: "unit", criteria: { text: "x" } }] })).toMatchObject({ ok: false, code: "rule_required" });
    const u = await call(env, "checks_upsert", { task: "#301", checks: [{ code: "C3", name: "iPhone 切后台 20 秒 ×5", category: "iphone", criteria: { text: "5 次都恢复" } }], remove: ["C2"] });
    expect(u.data).toMatchObject({ updated: ["C3"], removed: ["C2"], rule_added: [] });
    expect(u.data.checks.map((c: { code: string; source: string }) => `${c.code}:${c.source}`)).toEqual(["C1:agent", "C3:rule", "C4:rule"]);
    const v = (await call(env, "task_get", { task: "#301" }, HUMAN)).data;
    expect(v.checks.rule.map((c: { code: string }) => c.code)).toEqual(["C3", "C4"]);
    expect(v.checks.agent.map((c: { code: string }) => c.code)).toEqual(["C1"]);
  });

  it("required_level 不填按类别默认：真机 / 冒烟 / 回归 = sealed，单测 / 人工看 = independent", async () => {
    seedIssue(env, 302);
    const cats = ["unit", "manual", "iphone", "android", "local_smoke", "regression"];
    await call(env, "task_open", { task: "h5player#302" });
    await call(env, "checks_upsert", { task: "h5player#302", checks: cats.map((c) => ({ name: c, category: c, criteria: { text: "x" }, ...(c === "regression" ? { scenario_ref: "B-07" } : {}) })).concat([{ name: "显式", category: "iphone", criteria: { text: "x" }, required_level: "independent" } as never]) });
    const rows = (await env.db.query(`select name, required_level from "check" c join task t on t.id = c.task_id where t.code = '#302' order by c.code`)).rows;
    expect(Object.fromEntries(rows.map((r) => [r.name, r.required_level]))).toEqual({ unit: "independent", manual: "independent", iphone: "sealed", android: "sealed", local_smoke: "sealed", regression: "sealed", 显式: "independent" });
  });

  it("missingByRule 按改动路径 ∪ 影响范围对照有效检查项", async () => {
    seedIssue(env, 303);
    await call(env, "task_open", { task: "#303" });
    await call(env, "plan_submit", { task: "#303", body: "方案", impact_paths: ["src/abr/**"] });
    const t = (await env.db.query("select id from task where code = '#303'")).rows[0];
    expect(await missingByRule(env.db, t.id)).toEqual([]);
    const miss = await missingByRule(env.db, t.id, { changedPaths: ["src/fhls/background.ts"] });
    expect(miss.map((m) => `${m.category}${m.scenario ?? ""}`)).toEqual(["iphone", "regressionB-07"]);
    expect(miss[1]!.text).toContain("↺B-07");
  });
});

describe("执行段：领取 = 任务包 + 租约（X5）", () => {
  it("同任务同时一人；同会话重复领取返回同一段；到期后别人可领；续期 / 释放；节点", async () => {
    seedIssue(env, 304, { title: "执行段样例" });
    const task = "h5player#304";
    expect(await raw(env, "task_claim", { task }, agent("anonymous"))).toMatchObject({ ok: false, code: "need_session_id" });
    const a = await call(env, "task_claim", { task, sessionId: "A" }, agent("anonymous"));
    expect(a.data).toMatchObject({ created: true, package: { segment: { n: 1, actor: "agent:A" }, task: { ref: task, state: "open" }, capabilities: [] } });
    expect(Date.parse(a.data.package.segment.expires_at) - Date.parse(a.data.package.segment.claimed_at)).toBe(120 * 60000);
    expect((await call(env, "task_claim", { task, sessionId: "A" }, agent("anonymous"))).data.resumed).toBe(true);
    expect(await raw(env, "task_claim", { task, sessionId: "B" }, agent("anonymous"))).toMatchObject({ ok: false, code: "round_busy" });
    expect(await raw(env, "task_renew", { task, sessionId: "B" }, agent("anonymous"))).toMatchObject({ ok: false, code: "not_your_round" });
    await call(env, "milestone", { task, sessionId: "A", name: "复现完成", note: "10 次 7 次卡住" }, agent("anonymous"));
    env.clock.now = new Date(env.clock.now.getTime() + 60 * 60000);
    const rn = await call(env, "task_renew", { task, sessionId: "A" }, agent("anonymous"));
    expect(new Date(rn.data.expires_at).toISOString()).toBe(new Date(env.clock.now.getTime() + 120 * 60000).toISOString());
    env.clock.now = new Date(env.clock.now.getTime() + 121 * 60000);
    expect(await raw(env, "task_renew", { task, sessionId: "A" }, agent("anonymous"))).toMatchObject({ ok: false, code: "round_expired" });
    const b = await call(env, "task_claim", { task, sessionId: "B" }, agent("anonymous"));
    expect(b.data).toMatchObject({ expired_previous: 1, package: { segment: { n: 2 }, last_segment: { n: 1, end_kind: "expired", abnormal: true }, milestones: [expect.objectContaining({ name: "复现完成" })] } });
    await call(env, "task_release", { task, sessionId: "B", reason: "交给别人" }, agent("anonymous"));
    expect((await call(env, "task_claim", { task, sessionId: "C" }, agent("anonymous"))).data.package.last_segment).toMatchObject({ n: 2, end_kind: "release" });
    const list = (await call(env, "task_list", {}, HUMAN)).data.tasks.find((x: { ref: string }) => x.ref === task);
    expect(list.now.text).toContain("第 3 段开始");
  });

  it("updates：我做过的任务上，人回答了发问", async () => {
    seedIssue(env, 305);
    await call(env, "task_claim", { task: "#305", sessionId: "U" }, agent("anonymous"));
    const ask = await call(env, "ask_human", { task: "#305", sessionId: "U", question: "要不要顺手改设置页？", options: [{ id: "a", label: "改" }, { id: "b", label: "不改" }], suggestion: { option: "b", reason: "范围外" }, why_human: "范围要人定", mode: "blocking" }, agent("anonymous"));
    const u0 = await call(env, "updates", { sessionId: "U" }, agent("anonymous"));
    await call(env, "card_decide", { card: ask.data.card, decision: "confirm", answers: { q: "b" }, text: "不改，另开 issue", via: "cli" }, HUMAN);
    const u1 = await call(env, "updates", { sessionId: "U", since: u0.data.cursor }, agent("anonymous"));
    expect(u1.data.events.map((e: { text: string }) => e.text)).toContain(`#305 发问 ${ask.data.card} 已回答（human:qingkong）：不改，另开 issue`);
  });
});

describe("立项卡只用于没 issue 的线索（X2 / X9）", () => {
  it("要改 → 带 card 重写 → 确认后建 issue、建任务（任务号 = 新 issue 号），线索并入", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "首帧统计口径", source_type: "during_work" }, agent("U"))).data.code;
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "首帧统计口径", leads: [l] }, agent("U"))).data;
    expect(d).toMatchObject({ card: expect.stringMatching(/^K-/), task: null });
    expect((await env.db.query("select count(*)::int as n from task where title = '首帧统计口径'")).rows[0].n).toBe(0);
    await call(env, "card_decide", { card: d.card, decision: "revise", reason: "范围再收一收", via: "cli" }, HUMAN);
    expect(await raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "x", leads: [l] }, agent("U"))).toMatchObject({ ok: false, code: "lead_not_pending" });
    const d2 = (await call(env, "intake_draft", { ...intakeBase, card: d.card, kind: "requirement", title: "首帧统计口径（收窄）", leads: [l] }, agent("U"))).data;
    expect(d2.card).not.toBe(d.card);
    const c = await call(env, "card_decide", { card: d2.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(c.data.task).toMatch(/^h5player#\d+$/);
    const iid = Number(c.data.task.split("#")[1]);
    expect(env.deps.ports.gitlab.p("web/h5player").issues.get(iid)?.title).toBe("首帧统计口径（收窄）");
    expect((await call(env, "lead_list", {})).data.leads.find((x: { code: string }) => x.code === l)).toMatchObject({ status: "merged", merged_into_code: `#${iid}` });
    expect(env.deps.ports.gitlab.issueNotesOf("web/h5player", iid)[0]!.body).toContain(`/ui/#/tasks/h5player-${iid}`);
  });
});
