import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { runWrite, upsertProject } from "@gix3/core";
import { createApp } from "../src/app.ts";
import { httpClient } from "../../cli/src/client.ts";
import { run as cli } from "../../cli/src/run.ts";

/**
 * 场景一前半（方案页 03 节 ①–⑬），缺陷 B-1（相当于方案页的 B-17「iPhone 切后台 20 秒回来画面卡住」），全程走 HTTP / MCP / CLI：
 * ① 录 2 条线索 → ② 立项草稿合并、档位大 → ③ 立项卡 → ④ 人在对话里确认（via=chat + 原话）→ ⑤ 建 issue（假 GitLab）
 * → ⑥⑦ 领取方案轮拿接手资料 → ⑧ 复现 / 根因 → ⑨ 方案 → 方案卡（大档）→ 人用 CLI 确认锁定 → 验证设计 v1
 * → ⑩ 守下限标红缺「iPhone 真机」→ 补上 v2 → ⑪ 验证卡 → ⑫ 人用 CLI 确认锁定 → ⑬ 领取实现轮（经 MCP）拿到完整 handoff。
 */

const TOKEN = "gix3_test_token";
let env: TestEnv;
let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  env = await createTestEnv("w1_scene1");
  await runWrite(env.db, { kind: "system", id: "setup" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: "web/h5player" }));
  app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  base = await app.listen({ host: "127.0.0.1", port: 0 });
  env.deps.config.publicUrl = base;
});
afterAll(async () => {
  await app.close();
  await env.cleanup();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Env = { ok: boolean; data: any; next?: { text: string; waiting_on: string; command?: string }; code?: string; message?: string; hint?: string };
const AGENT = "agent:sess-b17";
const HUMAN = "human:qingkong";
async function api(tool: string, body: unknown, actor = AGENT): Promise<Env> {
  const r = await fetch(`${base}/api/tools/${tool}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor },
    body: JSON.stringify(body),
  });
  return (await r.json()) as Env;
}
async function ok(tool: string, body: unknown, actor = AGENT): Promise<Env> {
  const e = await api(tool, body, actor);
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e;
}
/** 人在命令行：gix3 ...（真 HTTP 客户端打到本服务） */
async function gix3(...argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await cli(argv, { client: httpClient({ baseUrl: base, token: TOKEN, actor: HUMAN }), out: (l) => lines.push(l) });
  return { code, out: lines.join("\n") };
}

const PLAN_HTML = "<!doctype html><title>B-1 方案图解</title><h1>回前台只信状态 → 改成看画面</h1>";
const VERIFY_HTML = "<!doctype html><title>B-1 验证图解</title><h1>怎么证明修好了</h1>";
const draft = (lines: string) => lines.split("|").join("\n");

describe("场景一前半 ①–⑬", () => {
  it("一个缺陷从线索走到领取实现轮", async () => {
    // 项目规则（人手写，直接生效）与回归场景
    await ok("scenario_upsert", { project: "h5player", code: "B-07", name: "长暂停恢复" }, HUMAN);
    await ok("rule_upsert", { project: "h5player", paths: ["src/fhls/background*", "src/fhls/foreground*"], must_have: [{ category: "iphone" }, { category: "regression", scenario: "B-07" }], tier: "large", reason: "后台恢复风险高" }, HUMAN);
    await ok("rule_upsert", { project: "h5player", paths: ["src/core/fhls/**"], must_have: [{ category: "iphone" }, { category: "android" }, { category: "local_smoke" }], tier: "medium", reason: "播放核心" }, HUMAN);

    // ① 录 2 条线索（原文 + 来源，不查代码）
    const l1 = await ok("lead_record", { project: "h5player", kind: "defect", text: "客户：iPhone 切到后台 20 秒再回来，画面卡住不动", source_type: "customer_feedback", source_ref: "doc://feedback/1114" });
    const l2 = await ok("lead_record", { project: "h5player", kind: "defect", text: "周会：iOS 回前台偶发黑屏 / 卡帧", source_type: "meeting" });
    expect([l1.data.code, l2.data.code]).toEqual(["L-1", "L-2"]);
    expect(l1.next?.command).toBe("在 GIX 上给线索 L-1 立项");

    // ② 立项草稿：看过代码，合并 2 条线索，档位大（规则档）
    const d = await ok("intake_draft", {
      project: "h5player",
      kind: "defect",
      title: "iPhone 切后台 20 秒回来，画面卡住",
      leads: ["L-1", "L-2"],
      duplicates: [{ lead: "L-2", of: "L-1" }],
      summary: "两条线索是同一件事：iOS Safari 切后台约 20 秒后回前台，画面停住",
      scope: { do: ["回前台后画面能继续播放"], not: ["Android 后台恢复（另立）"] },
      priority: { level: "high", reason: "严重度 高 × 频率 7/10" },
      severity: "normal",
      paths: ["src/fhls/foreground.ts"],
      issue: { mode: "create" },
      questions: [{ id: "q1", text: "Android 后台恢复要不要一起查？", options: [{ id: "no", label: "不，另立" }, { id: "yes", label: "一起查" }], suggestion: { option: "no", reason: "范围小、先保 iPhone" } }],
    });
    expect(d.data).toMatchObject({ task: "B-1", tier: "large", rule_tier: "large", skipped: false, card: "K-1" });
    expect(d.next).toMatchObject({ waiting_on: "human", command: "gix3 card K-1" });

    // ③ 待确认：立项卡（档位题预选规则档，其它题不预选）
    const ls = await gix3("cards", "--project", "h5player");
    expect(ls.code).toBe(0);
    expect(ls.out).toContain("K-1    立项卡");
    const k1 = await ok("card_get", { card: "K-1" });
    expect(k1.data.payload).toMatchObject({ merged: ["L-1", "L-2"], tier: { rule: "large", suggested: "large" }, issue: { mode: "create" } });
    expect(k1.data.questions.map((q: { id: string; preselected?: string }) => [q.id, q.preselected ?? null])).toEqual([["q1", null], ["tier", "large"]]);
    // 等人确认时不能领
    const busy = await api("task_claim", { project: "h5player", task: "B-1", sessionId: "sess-b17" });
    expect(busy).toMatchObject({ ok: false, code: "awaiting_card" });
    expect(busy.hint).toContain("K-1");

    // ④ 人在对话里确认 → 智能体 via=chat 带人原话（智能体不能走 cli）
    expect(await api("card_decide", { card: "K-1", decision: "confirm", answers: { q1: "no" }, via: "cli" })).toMatchObject({ ok: false, code: "forbidden" });
    const c1 = await ok("card_decide", { card: "K-1", decision: "confirm", answers: { q1: "no" }, via: "chat", humanQuote: "立项，Android 另立，大档没问题" });
    expect(c1.data).toMatchObject({ status: "confirmed", stage: "plan", effects: { issue: { iid: 1 } } });
    expect(c1.next).toMatchObject({ waiting_on: "agent", command: "领取 GIX 任务 B-1" });
    expect(c1.next!.text).toContain("第 1 轮（复现、根因与方案）");

    // ⑤ 建 issue（假 GitLab）
    const created = env.deps.ports.gitlab.calls.filter((c) => c.method === "createIssue");
    expect(created).toHaveLength(1);
    expect(created[0]!.args[0]).toBe("web/h5player");
    expect((created[0]!.args[1] as { title: string; description: string }).description).toContain("L-1");
    const leads = await ok("lead_list", { project: "h5player" });
    expect(leads.data.leads.map((l: { code: string; status_label: string }) => `${l.code}:${l.status_label}`)).toEqual(["L-2:已并入 B-1", "L-1:已并入 B-1"]);

    // ⑥⑦ 「领取 GIX 任务 B-1」→ 接手资料
    const r1 = await ok("task_claim", { project: "h5player", task: "B-1", sessionId: "sess-b17" });
    expect(r1.data.handoff).toMatchObject({
      round: { n: 1, kind: "plan", actor: "agent:sess-b17" },
      task: { code: "B-1", tier: "large", issues: [{ role: "main", issue_iid: 1 }] },
      plan: null,
      rules: [expect.objectContaining({ paths: ["src/fhls/background*", "src/fhls/foreground*"], tier: "large" })],
    });
    expect(r1.data.handoff.todo.join("\n")).toContain("先复现");

    // ⑧ 复现 / 根因（没根因不能写方案）
    expect(await api("plan_submit", { task: "B-1", body: "x", impact_paths: ["src/fhls/foreground.ts"] })).toMatchObject({ ok: false, code: "need_root_cause" });
    await ok("defect_update", { task: "B-1", update: { step: "reproduce", criteria: "回前台 3 秒内画面不动算卡住", result: "切后台 20 秒 ×10 → 7 次卡住", scenario: "iPhone 15 · iOS 18 · Safari · 直播流" } });
    const rc = await ok("defect_update", { task: "B-1", update: { step: "root_cause", summary: "回前台只信播放状态，没看画面是否在走", location: "src/fhls/foreground.ts:142" } });
    expect(rc.data.sub_status).toBe("root_cause");

    // ⑨ 方案（大档：先出方案卡；方案没锁不能交验证设计）
    const p = await ok("plan_submit", {
      task: "B-1",
      body: "## 根因\n回前台只信状态\n## 改法\n回前台后看画面时间是否前进，不前进就重新拉流\n## 放弃\n定时轮询（耗电）",
      impact_paths: ["src/fhls/foreground*"],
      explain_html: PLAN_HTML,
      questions: [{ id: "q1", text: "画面不动多久判卡住？", options: [{ id: "a", label: "3 秒" }, { id: "b", label: "5 秒" }], suggestion: { option: "a", reason: "复现时卡住都超过 5 秒，3 秒足够区分" } }],
    });
    expect(p.data).toMatchObject({ plan_version: 1, card: "K-2", card_type: "plan", explain_url: `${base}/explain/B-1/plan/v1` });
    expect(await api("verify_submit", { task: "B-1", checks: [{ name: "x", category: "unit", criteria: { text: "x" } }] })).toMatchObject({ ok: false, code: "plan_not_locked" });

    // 图解托管（免令牌）
    const html = await fetch(`${base}/explain/B-1/plan/v1`);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(await html.text()).toBe(PLAN_HTML);
    expect((await fetch(`${base}/explain/B-1/plan/v9`)).status).toBe(404);

    // ⑪ 方案卡 → ⑫ 人用 CLI 确认 → 锁方案 v1，进验证设计格
    const show = await gix3("card", "K-2");
    expect(show.out).toContain(`方案图解：${base}/explain/B-1/plan/v1`);
    expect(show.out).toContain("← 建议：复现时卡住都超过 5 秒");
    expect(show.out).toContain("确认后锁定方案 v1");
    const dec = await gix3("decide", "K-2", "--answer", "q1=a", "--confirm");
    expect(dec.code).toBe(0);
    expect(dec.out).toContain("K-2 → confirmed · B-1 现在在 verify_design");

    // ⑨⑩ 验证设计 v1：漏了 iPhone 真机 → 守下限标红（不拦）
    const checksV1 = [
      { name: "回前台后画面在走（单测）", category: "unit", criteria: { text: "模拟回前台、画面时间不前进 → 触发重新拉流", tests: ["foreground.resume.spec"] }, needs_red_first: true, test_draft: draft("准备：播放中|操作：切后台 20 秒再回前台，画面时间冻结|判断条件：3 秒内触发重新拉流") },
      { name: "↺B-07 长暂停恢复", category: "regression", scenario_ref: "↺B-07", required_level: "sealed", criteria: { text: "长暂停后恢复 5/5 通过" } },
    ];
    const v1 = await ok("verify_submit", { task: "B-1", checks: checksV1, explain_html: VERIFY_HTML });
    expect(v1.data).toMatchObject({ verify_version: 1, card: "K-3", card_type: "verify" });
    expect(v1.data.missing_by_rule).toEqual([expect.objectContaining({ category: "iphone", text: expect.stringContaining("iPhone 真机") })]);
    expect(v1.next!.text).toContain("规则要求缺 1 项");
    const k3 = await ok("card_get", { card: "K-3" });
    expect(k3.data.missing_by_rule).toHaveLength(1);

    // 补上 iPhone 真机 → 验证设计 v2，旧卡作废，新卡不再标红
    const v2 = await ok("verify_submit", {
      task: "B-1",
      explain_html: VERIFY_HTML,
      checks: [
        { ...checksV1[0], code: "C1" },
        { ...checksV1[1], code: "C2" },
        { name: "iPhone 切后台 20 秒 ×5", category: "iphone", required_level: "sealed", criteria: { text: "5/5 回前台 3 秒内画面在走", expect: { scenario: "bg20", runs: 5, pass: 5 } }, needs_red_first: true, test_draft: draft("准备：iPhone 15 打开直播|操作：切后台 20 秒回前台 ×5|判断条件：每次 3 秒内画面时间前进") },
      ],
    });
    expect(v2.data).toMatchObject({ verify_version: 2, card: "K-4", missing_by_rule: [] });
    expect(v2.data.checks.map((c: { code: string }) => c.code)).toEqual(["C1", "C2", "C3"]);
    expect((await ok("card_get", { card: "K-3" })).data.status).toBe("void");

    // ⑪ 验证卡（0 题）→ ⑫ 人用 CLI 确认 → 锁验证设计 v2、检查项落库、进实现
    const k4 = await gix3("card", "K-4");
    expect(k4.out).toContain("C3 iPhone 切后台 20 秒 ×5 · iPhone 真机 · sealed · 规则 · 测试草稿 3 行");
    expect(k4.out).toContain("确认后锁定验证设计 v2 · 方案 v1 · 已锁定");
    expect(k4.out).not.toContain("✕");
    const dec2 = await gix3("decide", "K-4", "--confirm");
    expect(dec2.out).toContain("B-1 现在在 implement");
    expect(dec2.out).toContain("下一步：已确认 K-4 · 智能体在做：B-1 第 1 轮（agent:sess-b17）"); // 方案轮还没汇报

    // 方案轮汇报（结束本轮）
    await ok("round_report", { task: "B-1", sessionId: "sess-b17", done: "复现 7/10、根因 foreground.ts:142、方案 v1 与验证设计 v2 已确认", decisions: ["卡住判据 3 秒"], remaining: "实现" });

    // 任务详情：八格、锁定三行、图解摘要、拍板记录、下一步
    const g = await ok("task_get", { task: "B-1" });
    expect(g.data.grid.map((x: { key: string; state: string; gate: string | null }) => `${x.key}:${x.state}:${x.gate ?? "-"}`)).toEqual([
      "lead:done:-", "intake:done:passed", "plan:done:passed", "verify_design:done:passed", "implement:current:-", "review_verify:todo:-", "merge:todo:-", "accept:todo:-",
    ]);
    expect(g.data.lock).toMatchObject({ plan: expect.stringMatching(/^方案 v1 · \d\d-\d\d 锁定$/), verify: expect.stringMatching(/^验证设计 v2 · /), test: "等实现轮第一次红" });
    expect(g.data.explain.plan).toMatchObject({ version: 1, status: expect.stringMatching(/^已确认/), url: `${base}/explain/B-1/plan/v1` });
    expect(g.data.explain.verify).toMatchObject({ version: 2, url: `${base}/explain/B-1/verify/v2` });
    expect(g.data.explain.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ card: "K-1", question_id: "tier", answer: "大档", via: "chat", quote: "立项，Android 另立，大档没问题" }),
        expect.objectContaining({ card: "K-2", question: "画面不动多久判卡住？", answer: "3 秒", via: "cli", by: HUMAN }),
      ]),
    );
    expect(g.data.gates.cards).toMatchObject({ passed: 3, total: 3 });
    expect(g.data.next).toMatchObject({ waiting_on: "agent", command: "领取 GIX 任务 B-1" });
    expect(g.data.next.text).toContain("第 2 轮（修复）");

    // updates：方案轮的智能体看到人确认了 K-2、K-4
    const up = await ok("updates", { sessionId: "sess-b17" });
    const texts = up.data.events.map((e: { text: string }) => e.text);
    expect(texts).toEqual(expect.arrayContaining(["K-2 已确认（human:qingkong）", "K-4 已确认（human:qingkong）"]));

    // ⑬ 新会话经 MCP 领取实现轮（MCP 不带会话头，入参带 sessionId）→ 完整 handoff
    const client = new Client({ name: "w1-scene1", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
    try {
      const res = await client.callTool({ name: "task_claim", arguments: { project: "h5player", task: "B-1", sessionId: "sess-impl" } });
      expect(res.isError).toBe(false);
      const h = (res.structuredContent as Env).data.handoff;
      expect(h.round).toMatchObject({ n: 2, kind: "fix", actor: "agent:sess-impl", renew_every_minutes: 30 });
      expect(h.goal).toContain("B-1 iPhone 切后台 20 秒回来，画面卡住");
      expect(h.plan).toMatchObject({ version: 1, impact_paths: ["src/fhls/foreground*"], explain_url: `${base}/explain/B-1/plan/v1` });
      expect(h.plan.body).toContain("回前台只信状态");
      expect(h.verify_design).toMatchObject({ version: 2, explain_url: `${base}/explain/B-1/verify/v2` });
      expect(h.checks.map((c: { code: string; category: string; from_rule: boolean }) => `${c.code}:${c.category}:${c.from_rule}`)).toEqual(["C1:unit:false", "C2:regression:true", "C3:iphone:true"]);
      expect(h.checks[2]).toMatchObject({ required_level: "sealed", needs_red_first: true, criteria: { expect: { runs: 5 } }, test_draft: expect.stringContaining("判断条件") });
      expect(h.rules[0].must_have).toEqual([{ category: "iphone" }, { category: "regression", scenario: "B-07" }]);
      expect(h.missing_by_rule).toEqual([]);
      expect(h.last_round).toMatchObject({ n: 1, kind: "plan", end_kind: "report", abnormal: false, report: { decisions: ["卡住判据 3 秒"] } });
      expect(h.open_review_findings).toEqual([]);
      expect(h.dependencies).toEqual([]);
      expect(h.defect_steps.map((s: { step: string }) => s.step)).toEqual(["reproduce", "root_cause"]);
      expect(h.decisions.map((c: { code: string }) => c.code)).toEqual(["K-1", "K-2", "K-4"]);
      expect(h.todo.join("\n")).toContain("先推测试");
    } finally {
      await client.close();
    }
    const ev = await env.db.query("select actor from event where action = 'round.claim' order by id");
    expect(ev.rows.map((r) => r.actor)).toEqual(["agent:sess-b17", "agent:sess-impl"]);
  });
});
