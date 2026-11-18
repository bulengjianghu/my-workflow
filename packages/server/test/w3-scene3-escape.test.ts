import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GL_PATH, TEST_REF, hex64, junit, seedCi, sha } from "../../core/test/w2/seed.ts";
import { HUMAN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * 场景三 · 漏网回流（G11）：线上回归缺陷 → 根因 src/fhls/foreground.ts:142 → trace（blame → 提交 → !250 → 当时的任务 R-22 → 当时的检查项只有单测）
 * → 建议「漏写检查项」→ 审批卡 · 规则变更（K1：归因卡并入审批卡，归因与溯源链就是「为什么」；默认挂回归场景 ↺#<缺陷 issue 号>）→ 人批 → 补场景、规则生效
 * → 之后另一个任务改同一路径：GIX 自动补「规则要求」检查项，缺证据，合入门拦下。另测「原本就有 / 外部变化」直接入档。
 */

let t: W3App;
const AGENT = "agent:sess-b30";
const FILE = "src/fhls/foreground.ts";
let projectId = "";

beforeAll(async () => {
  t = await startW3("w3_scene3", { gitlabPath: GL_PATH, agent: AGENT });
  projectId = (await t.env.db.query("select id from project")).rows[0].id;
  const db = t.env.db;
  // 历史：R-22 经 GIX 合入 !250，当时只有单测
  const r22 = await db.query(
    `insert into task(project_id, no, code, kind, title, status, impact_paths, created_by) values ($1, 22, 'R-22', 'requirement', '回前台自动恢复', 'done', '{src/fhls/foreground*}', 'human:qingkong') returning id`,
    [projectId],
  );
  await db.query(`insert into "check"(task_id, code, name, category) values ($1, 'C1', '回前台恢复单测', 'unit')`, [r22.rows[0].id]);
  await db.query(`insert into task_mr(project_id, mr_iid, task_id, head_sha, state) values ($1, 250, $2, $3, 'merged')`, [projectId, r22.rows[0].id, sha("e")]);
  const gl = t.env.deps.ports.gitlab;
  gl.seedMr(GL_PATH, { iid: 250, sha: sha("e"), state: "merged", merged_at: "2026-10-01T00:00:00Z", title: "R-22 回前台自动恢复" });
  const commit = gl.seedCommit(GL_PATH, { id: sha("e"), title: "回前台只看 readyState" }, [250]);
  gl.seedBlame(GL_PATH, FILE, "main", [{ commit, start: 120, end: 160 }]);
});
afterAll(async () => t.close());

describe("场景三：漏网回流", () => {
  it("trace → 审批卡 · 规则变更（带归因）→ 人批 → 补回归场景、规则生效 → 同路径改动自动补规则要求项、合入门拦下", async () => {
    const { ok, api, gix3, env } = t;
    const l1 = await ok("lead_record", { project: "h5player", kind: "defect", text: "线上：iPhone 回前台黑屏", source_type: "customer_feedback" });
    const d = await ok("intake_draft", {
      project: "h5player", kind: "defect", title: "iPhone 回前台黑屏", leads: [l1.data.code], summary: "5.2.7 后回前台黑屏", scope: { do: ["修复"], not: [] },
      priority: { level: "high", reason: "线上" }, severity: "online_regression", paths: [FILE], issue: { mode: "create" },
    });
    expect(d.data).toMatchObject({ card: null, skipped_reason: "线上回归缺陷" });
    const B = d.data.task as string;
    const code = `#${B.split("#")[1]}`;
    await ok("task_claim", { task: B, sessionId: "sess-b30" });
    await ok("milestone", { task: B, sessionId: "sess-b30", name: "复现", note: "×10 → 6 次" });

    // trace：blame → 提交 → !250 → R-22 → 当时的检查项；记一个节点「查来源」
    const tr = await ok("trace", { task: B, file: FILE, line: 142 });
    expect(tr.data.chain.map((s: { kind: string }) => s.kind)).toEqual(["line", "commit", "mr", "task", "checks"]);
    expect(tr.data).toMatchObject({ origin_task: "R-22", mr_iid: 250, commit: sha("e") });
    expect(tr.data.origin_checks).toEqual([expect.objectContaining({ code: "C1", category: "unit" })]);
    expect((await ok("task_get", { task: B, detail: "full" })).data.process.milestones.map((m: { name: string }) => m.name)).toEqual(["复现", "查来源"]);

    // 建议「漏写检查项」→ 直接出审批卡 · 规则变更（不出归因卡）
    const ap = await ok("attribution_propose", { task: B, category: "missing_check", note: "R-22 只有单测，没要求 iPhone 真机", rule: { paths: ["src/fhls/foreground*"], must_have: [{ category: "iphone" }] } });
    const k = ap.data.card as string;
    expect(ap.next).toMatchObject({ waiting_on: "human", command: `gix3 card ${k}` });
    const card = await ok("card_get", { card: k }, HUMAN);
    expect(card.data).toMatchObject({ type: "approval", reason_text: expect.stringContaining("漏写检查项") });
    expect(card.data.payload).toMatchObject({
      source_kind: "attribution",
      attribution: { category: "missing_check", origin_task: "R-22", file: FILE, line: 142, chain: expect.any(Array) },
      change: { op: "create", paths: ["src/fhls/foreground*"], must_have: [{ category: "iphone" }, { category: "regression", scenario: code }] },
    });
    expect(await api("attribution_propose", { task: B, category: "missing_check", note: "再提一次" })).toMatchObject({ ok: false, code: "awaiting_card" });
    expect((await ok("rule_list", {}, HUMAN)).data.rules).toHaveLength(0);

    // 人批（CLI）→ 归类入档、补回归场景、规则生效
    expect((await gix3("decide", k, "--confirm")).code).toBe(0);
    const trow = await env.db.query("select category from trace where task_id = (select id from task where code = $1)", [code]);
    expect(trow.rows[0].category).toBe("missing_check");
    const rules = await ok("rule_list", {}, HUMAN);
    expect(rules.data.rules).toEqual([expect.objectContaining({ paths: ["src/fhls/foreground*"], source_kind: "attribution" })]);
    expect(rules.data.scenarios.map((s: { code: string }) => s.code)).toEqual([code]);

    // 之后另一个任务改同一路径：GIX 自动补规则要求项；合入门拦下
    const l2 = await ok("lead_record", { project: "h5player", kind: "requirement", text: "回前台加日志", source_type: "conversation" });
    const d2 = await ok("intake_draft", {
      project: "h5player", kind: "requirement", title: "回前台加日志", leads: [l2.data.code], summary: "加日志", scope: { do: ["加日志"], not: [] },
      priority: { level: "low", reason: "排查用" }, paths: [FILE], issue: { mode: "create" }, decided_reason: "就做",
    });
    const R = d2.data.task as string;
    await ok("task_claim", { task: R, sessionId: "sess-r31" }, "agent:sess-r31");
    const p = await ok("plan_submit", { task: R, body: "回前台打一行日志", impact_paths: [FILE], explain_html: "<h1>方案</h1>" }, "agent:sess-r31");
    expect(p.data.rule_added).toHaveLength(2);
    await ok("checks_upsert", { task: R, checks: [{ name: "日志单测", category: "unit", criteria: { text: "打日志", tests: [TEST_REF] } }] }, "agent:sess-r31");
    seedCi(env, { mrIid: 331, head: sha("3"), pipelineId: 5001, jobId: 6001, junit: junit("pass"), testFileSha: hex64("9") });
    await ok("round_report", { task: R, sessionId: "sess-r31", done: "加了日志", mr_iid: 331, evidence: ["ci:mr/331"] }, "agent:sess-r31");
    const g = await ok("gate_check", { project: "h5player", mr_iid: 331 }, "agent:sess-r31");
    expect(g.data.result).toBe("fail");
    expect(g.data.checks.map((c: { code: string; category: string; state: string }) => `${c.category}:${c.state}`).sort()).toEqual(["iphone:missing", "regression:missing", "unit:pass"]);
  });

  it("「原本就有」直接入档并自动补回归场景；「外部变化」直接入档；都不出卡", async () => {
    const { ok, env } = t;
    const codes: string[] = [];
    for (const title of ["旧版就有的花屏", "iOS 18.2 后音画不同步"]) {
      const l = await ok("lead_record", { project: "h5player", kind: "defect", text: title, source_type: "meeting" });
      const d = await ok("intake_draft", {
        project: "h5player", kind: "defect", title, leads: [l.data.code], summary: title, scope: { do: ["修"], not: [] },
        priority: { level: "medium", reason: "x" }, severity: "severe", paths: [FILE], issue: { mode: "create" },
      });
      codes.push(d.data.task);
    }
    const [P, X] = codes as [string, string];
    const before = (await env.db.query("select count(*)::int as n from card")).rows[0].n;
    await ok("trace", { task: P, file: "src/unknown.ts", line: 1 });
    const a = await ok("attribution_propose", { task: P, category: "preexisting", note: "blame 到 GIX 之前的历史", scenario: { name: "旧版花屏" } });
    expect(a.data).toMatchObject({ card: null, archived: { category: "preexisting", scenario: `#${P.split("#")[1]}` } });
    await ok("trace", { task: X, file: FILE, line: 130 });
    const b = await ok("attribution_propose", { task: X, category: "external", note: "iOS 18.2 改了音频会话" });
    expect(b.data).toMatchObject({ card: null, archived: { category: "external", scenario: null } });
    expect((await env.db.query("select count(*)::int as n from card")).rows[0].n).toBe(before);
    const sc = await env.db.query("select code, name from regression_scenario order by code");
    expect(sc.rows).toEqual(expect.arrayContaining([{ code: `#${P.split("#")[1]}`, name: "旧版花屏" }]));
    // 漏网统计：第一个缺陷漏写检查项、P 原本就有、X 外部变化
    const st = await ok("stats", { project: "h5player", since: "2000-01-01T00:00:00Z", until: "2100-01-01T00:00:00Z" });
    expect(st.data.escapes).toMatchObject({ total: 3, by_category: { missing_check: 1, preexisting: 1, external: 1, pending: 0 } });
  });
});
