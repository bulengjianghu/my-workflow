import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, rule, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * K1 回归用例（会后改造计划「回归用例」）：一条已有 issue 不走任何固定阶段、不出任何固定卡，只靠检查项证据就能让门变绿
 * （图解核对 K3 才加）。另覆盖：发问卡 blocking / proceeding、立项卡只在没 issue 时出、规则必有项删不掉、审阅页聚合视图。
 */

const GL = "web/media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("k1_regression");
  await seedProject(env, "media-platform");
});
afterAll(() => env.cleanup());

const S = "sess-104";
const A = agent(S);
/** 每步往后拨一分钟（过程时间线按时间排） */
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));
const cardCount = async () => (await env.db.query("select count(*)::int as n from card")).rows[0].n as number;

describe("一条已有 issue 直接成任务 → 门变绿，全程不出固定卡", () => {
  it("issue → task_claim 自动建任务拿任务包 → milestone → plan_submit + checks_upsert → 汇报 MR + 证据 → gate_check 通过", async () => {
    seedIssue(env, 104, { title: "时移事件对外通知", labels: ["feature"], path: GL });
    await rule(env, ["src/timeshift/**"], [{ category: "unit" }], "media-platform");

    // 做 media-platform#104：任务不存在 → 按 issue 建任务（不出立项卡），返回任务包 + 租约
    const c = await call(env, "task_claim", { task: "media-platform#104", sessionId: S }, A);
    expect(c.data.created).toBe(true);
    const pkg = c.data.package;
    expect(pkg).toMatchObject({
      segment: { n: 1, actor: `agent:${S}` },
      task: { ref: "media-platform#104", issue_iid: 104, title: "时移事件对外通知", kind: "requirement", state: "open" },
      issue: { iid: 104, title: "时移事件对外通知", fetched: true },
      plan: null,
      checks: [],
      capabilities: [], // K2：没登记能力 = 空数组
    });
    expect(pkg.must_report.join("\n")).toContain("plan_submit");
    // issue 上写了一条评论：任务页链接 + 一行状态
    const notes = env.deps.ports.gitlab.issueNotesOf(GL, 104);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("/ui/#/tasks/media-platform-104");
    expect(await cardCount()).toBe(0);

    tick();
    await call(env, "milestone", { task: "#104", project: "media-platform", sessionId: S, name: "看完代码", note: "事件从 timeshift/controller 发" }, A);
    tick();
    const p = await call(env, "plan_submit", {
      task: "media-platform#104", body: "在时移控制器切换点发事件", impact_paths: ["src/timeshift/**"],
      rejected: [{ option: "轮询状态", why: "延迟高" }], explain_html: minimalExplainHtml({ summary: "进入和退出时移时对外发事件。其余不变。", checks: ["C1"] }),
    }, A);
    expect(p.data).toMatchObject({ version: 1, summary: "进入和退出时移时对外发事件。", rule_added: ["C1"], explain_lint: { ok: true, size: "one_screen" } });
    const u = await call(env, "checks_upsert", { task: "media-platform#104", checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出时移各一条" } }] }, A);
    expect(u.data.checks.map((x: { code: string; source: string }) => `${x.code}:${x.source}`)).toEqual(["C1:rule", "C2:agent"]);
    tick();
    await call(env, "milestone", { task: "media-platform#104", sessionId: S, name: "实现完成" }, A);
    tick();

    // 推测试 + 修复 → MR；汇报带 MR 与证据位置
    const head = sha("a");
    const gl = env.deps.ports.gitlab;
    gl.seedMr(GL, { iid: 307, sha: head, source_branch: "feat/104-timeshift-event" });
    gl.seedMrChanges(GL, 307, ["src/timeshift/controller.ts"]);
    gl.seedPipeline(GL, { id: 9001, sha: head, ref: "refs/merge-requests/307/head", status: "success", web_url: "", created_at: "2026-11-16T09:00:00Z" }, [
      { id: 9101, name: "test", stage: "test", status: "success", pipeline_id: 9001, sha: head, web_url: "", finished_at: "2026-11-16T09:05:00Z", failure_reason: null },
    ]);
    gl.seedArtifact(GL, 9101, "reports/junit.xml", `<?xml version="1.0"?><testsuites tests="1"><testsuite name="t" tests="1"><testcase classname="src/timeshift/__tests__/event.test.ts" name="时移 &gt; 进出发事件" time="0.01"></testcase></testsuite></testsuites>`);
    gl.seedFile(GL, head, "src/timeshift/__tests__/event.test.ts", "f".repeat(64));
    await call(env, "checks_upsert", { task: "media-platform#104", checks: [{ code: "C1", name: "时移事件单测", category: "unit", criteria: { text: "进出发事件", tests: ["src/timeshift/__tests__/event.test.ts › 时移 > 进出发事件"] } }] }, A);
    const rep = await call(env, "round_report", { task: "media-platform#104", sessionId: S, done: "实现 + 单测", mr_iid: 307, head_sha: head, evidence: ["ci:mr/307"] }, A);
    expect(rep.data.auto_fetch.fetched).toEqual([expect.objectContaining({ check: "C1", outcome: "pass" })]);
    await call(env, "evidence_fetch", { project: "media-platform", task: "#104", source: "manual", check: "C2", outcome: "pass" }, HUMAN);

    const g = await call(env, "gate_check", { project: "media-platform", mr_iid: 307 });
    expect(g.data).toMatchObject({ result: "pass", task: "#104", missing: [] });
    expect(await cardCount()).toBe(0);
    expect(gl.issueNotesOf(GL, 104)).toHaveLength(1); // 同一条评论被改，不追加
    expect(gl.issueNotesOf(GL, 104)[0]!.body).toContain("门：通过");

    // 审阅页聚合视图
    const v = (await call(env, "task_get", { task: "media-platform#104" }, HUMAN)).data;
    expect(v).toMatchObject({
      ref: "media-platform#104", state: "in_review", state_label: "审阅中",
      gate: { state: "pass", label: "可以合", mr_iid: 307, head_sha: head, checks: { passed: 2, total: 2 }, explain_check: { ok: true, size: "one_screen", source: "gate", plan_version: 1 }, gitlab: { ok: true, status: { state: "success" } } },
      conclusion: "进入和退出时移时对外发事件。",
      plan: { version: 1, impact_paths: ["src/timeshift/**"], rejected: [{ option: "轮询状态", why: "延迟高" }] },
      changes: { fetched: true, files: [{ path: "src/timeshift/controller.ts", in_scope: true }] },
      attention: [],
      stats: { asked_in_plan: false, asks: 0 },
    });
    expect(v.checks.rule.map((x: { code: string; state: string }) => `${x.code}:${x.state}`)).toEqual(["C1:pass"]);
    expect(v.checks.agent.map((x: { code: string; state: string }) => `${x.code}:${x.state}`)).toEqual(["C2:pass"]);
    expect(v.process.timeline.map((e: { kind: string }) => e.kind)).toEqual(["milestone", "plan", "milestone", "gate"]);
    expect(v.next).toMatchObject({ waiting_on: "human" });

    // 门绿后又推了提交 → 要你留意「新提交待重判」；改到方案范围外 → 要你留意
    gl.seedMr(GL, { iid: 307, sha: sha("b"), source_branch: "feat/104-timeshift-event" });
    gl.seedMrChanges(GL, 307, ["src/timeshift/controller.ts", "src/player/core.ts"]);
    const v2 = (await call(env, "task_get", { task: "media-platform#104" }, HUMAN)).data;
    expect(v2.gate).toMatchObject({ state: "stale", judged_head_sha: head, head_sha: sha("b") });
    expect(v2.attention.map((x: { kind: string }) => x.kind).sort()).toEqual(["new_commits", "out_of_scope"]);
    expect(v2.attention.find((x: { kind: string }) => x.kind === "out_of_scope").files).toEqual(["src/player/core.ts"]);
  });
});

describe("发问卡（ask_human）", () => {
  it("blocking：进「等你」最前、事实态等你；人回答原话记下、进时间线；proceeding 必须给建议，没答进「要你留意」", async () => {
    seedIssue(env, 520, { title: "Safari 17 下音量记忆失效", labels: ["bug"], path: GL });
    seedIssue(env, 521, { title: "弱网下首帧更快", path: GL });
    await call(env, "task_claim", { task: "media-platform#520", sessionId: "s520" }, agent("s520"));
    await call(env, "task_claim", { task: "media-platform#521", sessionId: "s521" }, agent("s521"));
    expect(await raw(env, "ask_human", { task: "media-platform#521", sessionId: "s521", question: "低清起播用 360p 还是 480p？", options: [{ id: "a", label: "360p" }, { id: "b", label: "480p" }], why_human: "体验取舍", mode: "proceeding" }, agent("s521"))).toMatchObject({ ok: false, code: "bad_input" });
    const p = await call(env, "ask_human", {
      task: "media-platform#521", sessionId: "s521", question: "低清起播用 360p 还是 480p？", context: "弱网时先用低清起播", options: [{ id: "a", label: "360p" }, { id: "b", label: "480p" }],
      suggestion: { option: "b", reason: "480p 在多数机型上够清楚" }, why_human: "体验取舍", mode: "proceeding",
    }, agent("s521"));
    expect(p.next.waiting_on).toBe("agent");
    const b = await call(env, "ask_human", {
      task: "media-platform#520", sessionId: "s520", question: "复现不了，要不要加日志观察？", options: [{ id: "a", label: "加日志等下次出现" }, { id: "b", label: "按代码推断直接修" }],
      suggestion: { option: "a", reason: "没复现就修风险大" }, why_human: "要不要先上观测是产品取舍", mode: "blocking", explain_html: "<p>一屏图解</p>",
    }, agent("s520"));
    tick();
    expect(b.data.explain_url).toMatch(/\/explain\/media-platform\/520\/ask\/K-\d+$/);
    expect(b.next).toMatchObject({ waiting_on: "human", command: `gix3 card ${b.data.card}` });

    const queue = (await call(env, "card_list", { project: "media-platform" }, HUMAN)).data.cards;
    expect(queue.map((x: { code: string; mode: string }) => `${x.code}:${x.mode}`)).toEqual([`${b.data.card}:blocking`, `${p.data.card}:proceeding`]);
    const t520 = (await call(env, "task_get", { task: "media-platform#520" }, HUMAN)).data;
    expect(t520).toMatchObject({ state: "waiting_human", state_label: "等你", kind: "defect", stats: { asked_in_plan: true } });
    expect(t520.next).toMatchObject({ waiting_on: "human" });
    const t521 = (await call(env, "task_get", { task: "media-platform#521" }, HUMAN)).data;
    expect(t521.attention).toContainEqual(expect.objectContaining({ kind: "ask_unanswered", card: p.data.card }));
    // 必须回答点什么
    expect(await raw(env, "card_decide", { project: "media-platform", card: b.data.card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_answer" });
    // 只能 confirm（回答），不能「不做」
    expect(await raw(env, "card_decide", { project: "media-platform", card: b.data.card, decision: "reject", reason: "x", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    const ans = await call(env, "card_decide", { project: "media-platform", card: b.data.card, decision: "confirm", answers: { q: "a" }, text: "先加日志，等两天", via: "ui" }, HUMAN);
    expect(ans.next.command).toBe("继续做 media-platform#520");
    const k = (await call(env, "card_get", { project: "media-platform", card: b.data.card }, agent("s520"))).data;
    expect(k.decided).toMatchObject({ answer_label: "加日志等下次出现", text: "先加日志，等两天", quote: "先加日志，等两天", via: "ui" });
    const t520b = (await call(env, "task_get", { task: "media-platform#520" }, HUMAN)).data;
    expect(t520b.state).toBe("open");
    expect(t520b.process.timeline.map((e: { kind: string; text: string }) => `${e.kind}:${e.text}`)).toEqual(["ask:复现不了，要不要加日志观察？", "answer:先加日志，等两天"]);
    // 领取的任务包里有问答
    await call(env, "task_release", { task: "media-platform#520", sessionId: "s520", reason: "等两天" }, agent("s520"));
    const again = await call(env, "task_claim", { task: "media-platform#520", sessionId: "s520b" }, agent("s520b"));
    expect(again.data.package.asks).toEqual([expect.objectContaining({ code: b.data.card, status: "confirmed", answer: expect.objectContaining({ quote: "先加日志，等两天" }) })]);
  });
});

describe("立项卡只在没 issue 时出；已有 issue 直接成任务", () => {
  it("线索 + issue.mode=link → 直接按 issue 建任务、不出卡；线索 + create → 出立项卡", async () => {
    seedIssue(env, 512, { title: "iPad 横竖屏切换后画面拉伸", labels: ["bug"], path: GL });
    const l1 = (await call(env, "lead_record", { project: "media-platform", kind: "defect", text: "iPad 横竖屏拉伸", source_type: "gitlab_issue" })).data.code;
    const before = await cardCount();
    const d1 = await call(env, "intake_draft", { project: "media-platform", ...intakeBase, kind: "defect", title: "iPad 横竖屏", leads: [l1], issue: { mode: "link", main: 512 } });
    expect(d1.data).toMatchObject({ card: null, task: "media-platform#512" });
    expect(await cardCount()).toBe(before);
    const l2 = (await call(env, "lead_record", { project: "media-platform", kind: "requirement", text: "首帧统计口径", source_type: "during_work" })).data.code;
    const d2 = await call(env, "intake_draft", { project: "media-platform", ...intakeBase, kind: "requirement", title: "首帧统计口径", leads: [l2] });
    expect(d2.data).toMatchObject({ card: expect.stringMatching(/^K-/), task: null });
    // task_open：已有 issue 直接建；同一个 issue 再开返回原任务；关闭的 issue 不建；GitLab 上没有的 issue 报 not_found
    seedIssue(env, 600, { path: GL });
    expect((await call(env, "task_open", { project: "media-platform", task: "#600" }, HUMAN)).data).toMatchObject({ task: "media-platform#600", created: true });
    expect((await call(env, "task_open", { task: "https://gitlab.fake/web/media-platform/-/issues/600" }, HUMAN)).data).toMatchObject({ created: false });
    seedIssue(env, 601, { path: GL, state: "closed" });
    expect(await raw(env, "task_open", { task: "media-platform#601" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "task_open", { task: "media-platform#999" }, HUMAN)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("人可以把任务改成不做 / 先放着（智能体不行）；改了之后不能领", async () => {
    seedIssue(env, 610, { path: GL });
    await call(env, "task_open", { task: "media-platform#610" }, HUMAN);
    expect(await raw(env, "task_set_status", { task: "media-platform#610", status: "shelved", reason: "x" }, A)).toMatchObject({ ok: false, code: "forbidden" });
    await call(env, "task_set_status", { task: "media-platform#610", status: "shelved", reason: "下个版本再说" }, HUMAN);
    expect(await raw(env, "task_claim", { task: "media-platform#610", sessionId: "x" }, agent("x"))).toMatchObject({ ok: false, code: "not_claimable" });
    const list = (await call(env, "task_list", { project: "media-platform", state: ["shelved"] }, HUMAN)).data.tasks;
    expect(list.map((x: { ref: string }) => x.ref)).toEqual(["media-platform#610"]);
  });
});

describe("审核轮次从意见批次推导", () => {
  it("同一 batch 算一轮；round_report 一次汇报算一轮", async () => {
    seedIssue(env, 620, { path: GL });
    await call(env, "task_claim", { task: "media-platform#620", sessionId: "s620" }, agent("s620"));
    // 审核者本人经 MCP 落账（gix#10006）：带自己的 sessionId、执行端、提示词
    const f1 = await call(env, "review_finding_add", { project: "media-platform", task: "#620", text: "计时器没清", by_kind: "model", by: "gpt-x", reviewer_executor: "codex", prompt: "审核", sessionId: "rev620" }, agent("anonymous"));
    await call(env, "review_finding_add", { project: "media-platform", task: "#620", text: "命名不清楚", by_kind: "model", by: "gpt-x", batch: f1.data.batch, sessionId: "rev620" }, agent("anonymous"));
    await call(env, "review_batch_finalize", { project: "media-platform", task: "#620", batch: f1.data.batch, raw_output: "两条", sessionId: "s620" }, agent("anonymous"));
    tick();
    await call(env, "round_report", { task: "media-platform#620", sessionId: "s620", done: "改了", review_findings: [{ text: "边界没测", by_kind: "human", by: "qingkong", conclusion: "open" }] }, agent("s620"));
    const v = (await call(env, "task_get", { task: "media-platform#620" }, HUMAN)).data;
    expect(v.process.review_rounds.map((r: { n: number; findings: unknown[]; by: string }) => `${r.n}:${r.by}:${r.findings.length}`)).toEqual(["1:gpt-x:2", "2:qingkong:1"]);
    expect(v.process.summary.review_rounds).toBe(2);
  });
});
