import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, TEST_REF, hex64, junit, putRemoteRunsAs, seedCi, sha } from "../../core/test/w2/seed.ts";
import { reconcileAll } from "@gix3/core";
import { HUMAN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * 接线后的完整场景一 ①–㉑（W1 + W2 跨模块，全程真 HTTP + CLI，假 GitLab / 假 Remote）：
 * 线索 → 立项 → 方案 / 验证锁定 → 实现轮 → CI 首次红锁指纹 → 测试文件再改出「测试有改动」卡（接线：W2 → W1 出卡）
 * → 人确认后冲突解除 → Remote 证据（round_report 后 GIX 自动去取，接线：W1 → W2）→ gate_check 通过写备注（守下限用 W1 正式规则）。
 */

let t: W3App;
const AGENT = "agent:sess-b1";
const HEAD_TEST = sha("1");
const HEAD_FIX = sha("2");
const FP = REMOTE_REG.fingerprint;
const RUNS = [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`);

beforeAll(async () => {
  t = await startW3("w3_scene1", { gitlabPath: GL_PATH, agent: AGENT });
});
afterAll(async () => t.close());

describe("完整场景一 ①–㉑（接线后）", () => {
  it("线索走到合入门通过", async () => {
    const { ok, api, gix3, env } = t;
    // 规则（人手写）：后台恢复改动必须有 iPhone 真机 + ↺B-07
    await ok("scenario_upsert", { project: "h5player", code: "B-07", name: "长暂停恢复" }, HUMAN);
    await ok("rule_upsert", { project: "h5player", paths: ["src/fhls/background*", "src/fhls/foreground*"], must_have: [{ category: "iphone" }, { category: "regression", scenario: "B-07" }], tier: "large", reason: "后台恢复风险高" }, HUMAN);

    // ①–⑤ 线索 → 立项草稿 → 立项卡 → 人在对话里确认 → 建 issue
    await ok("lead_record", { project: "h5player", kind: "defect", text: "客户：iPhone 切到后台 20 秒再回来，画面卡住不动", source_type: "customer_feedback" });
    const d = await ok("intake_draft", {
      project: "h5player", kind: "defect", title: "iPhone 切后台 20 秒回来，画面卡住", leads: ["L-1"],
      summary: "iOS Safari 切后台约 20 秒后回前台，画面停住", scope: { do: ["回前台后画面继续播放"], not: ["Android"] },
      priority: { level: "high", reason: "客户在催" }, severity: "normal", paths: ["src/fhls/foreground.ts"], issue: { mode: "create" },
    });
    expect(d.data).toMatchObject({ task: "B-1", tier: "large", card: "K-1" });
    await ok("card_decide", { card: "K-1", decision: "confirm", via: "chat", humanQuote: "立项，大档" });

    // ⑥–⑧ 领方案轮、复现、根因
    await ok("task_claim", { task: "B-1", sessionId: "sess-b1" });
    await ok("defect_update", { task: "B-1", update: { step: "reproduce", criteria: "回前台 3 秒内画面不动算卡住", result: "×10 → 7 次卡住", scenario: "iPhone 15 · Safari" } });
    await ok("defect_update", { task: "B-1", update: { step: "root_cause", summary: "回前台只信播放状态", location: "src/fhls/foreground.ts:142" } });

    // ⑨–⑫ 方案卡、验证卡（人用 CLI 确认）
    const p = await ok("plan_submit", { task: "B-1", body: "回前台后看画面时间是否前进", impact_paths: ["src/fhls/foreground*"], explain_html: "<h1>方案</h1>" });
    expect((await gix3("decide", p.data.card, "--confirm")).code).toBe(0);
    const v = await ok("verify_submit", {
      task: "B-1",
      explain_html: "<h1>验证</h1>",
      checks: [
        { name: "回前台后画面在走（单测）", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] }, needs_red_first: true, test_draft: "准备\n操作\n判断条件" },
        { name: "↺B-07 长暂停恢复", category: "regression", scenario_ref: "↺B-07", criteria: { text: "长暂停后恢复" } },
        { name: "iPhone 切后台 20 秒 ×5", category: "iphone", criteria: { text: "5/5 恢复", expect: { assertions: REMOTE_REG.assertions, min_runs: 5 } } },
      ],
    });
    expect(v.data.missing_by_rule).toEqual([]);
    expect((await gix3("decide", v.data.card, "--confirm")).code).toBe(0);
    await ok("round_report", { task: "B-1", sessionId: "sess-b1", done: "复现、根因、方案 v1、验证设计 v1 已确认" });

    // ⑬ 新会话领实现轮
    const r2 = await ok("task_claim", { task: "B-1", sessionId: "sess-impl" });
    expect(r2.data.handoff.round).toMatchObject({ n: 2, kind: "fix" });

    // ⑭⑮ 先推测试：CI 红在断言上 → 锁测试指纹
    seedCi(env, { mrIid: 307, head: HEAD_TEST, pipelineId: 44361, jobId: 90001, junit: junit("assertion"), testFileSha: hex64("7") });
    const f1 = await ok("evidence_fetch", { project: "h5player", task: "B-1", source: "ci", mr_iid: 307 }, "agent:sess-impl");
    expect(f1.data.locked).toEqual([expect.objectContaining({ check: "C1", commit: HEAD_TEST })]);
    const lockedFp = f1.data.locked[0].fingerprint as string;

    // 推修复时顺手改了测试文件 → 接线：W2 发现指纹变 → W1 出「测试有改动」验证卡，任务回验证设计格
    seedCi(env, { mrIid: 307, head: HEAD_FIX, pipelineId: 44362, jobId: 90002, junit: junit("pass"), testFileSha: hex64("8") });
    const f2 = await ok("evidence_fetch", { project: "h5player", task: "B-1", source: "ci", mr_iid: 307 }, "agent:sess-impl");
    expect(f2.data.test_changed).toEqual([expect.objectContaining({ check: "C1", old: lockedFp })]);
    const cards = await ok("card_list", { project: "h5player" }, HUMAN);
    const tc = cards.data.cards.find((c: { reason: string }) => c.reason === "test_changed");
    expect(tc).toBeTruthy();
    const g0 = await ok("task_get", { task: "B-1" });
    expect(g0.data.stage).toBe("verify_design");
    expect(g0.data.next.waiting_on).toBe("human");
    // 合入前关口按六状态：C1 冲突
    expect(g0.data.gates.pre_merge.checks.find((c: { code: string }) => c.code === "C1")).toMatchObject({ state: "conflict" });
    expect(g0.data.gates.pre_merge.summary.state).toBe("conflict");

    // 人确认测试改动（CLI）→ 指纹改写、冲突解除、回实现格
    const dec = await gix3("decide", tc.code, "--confirm");
    expect(dec.code).toBe(0);
    const fp = await env.db.query(`select test_fingerprint from "check" c join task t on t.id = c.task_id where t.code = 'B-1' and c.code = 'C1'`);
    expect(fp.rows[0].test_fingerprint).toBe(f2.data.test_changed[0].new);
    const st = await ok("check_status", { project: "h5player", task: "B-1", check: "C1", mr_iid: 307 });
    expect(st.data.checks[0]).toMatchObject({ state: "pass" });

    // ⑯⑰ 真机前登记（C3 iPhone、C2 回归场景），Remote 跑 5 次封存
    const reg3 = await ok("verify_register", { project: "h5player", task: "B-1", check: "C3", package_fingerprint: FP, commit: HEAD_FIX, min_runs: 5 }, "agent:sess-impl");
    const reg2 = await ok("verify_register", { project: "h5player", task: "B-1", check: "C2", package_fingerprint: FP, commit: HEAD_FIX, assertions: REMOTE_REG.assertions, min_runs: 5 }, "agent:sess-impl");
    const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
    for (const id of RUNS) env.deps.ports.remote.put(id, readFileSync(path.join(REMOTE_DIR, "runs", `${id}.json`), "utf8"), { report });
    const RUNS2 = putRemoteRunsAs(env, "run-b1-c2"); // F2-3：一次运行只挂一个登记，C2 另跑一组

    // ⑱⑲ 汇报（只给作业号）→ 接线：GIX 汇报后自动去取，5/5 通过
    const rep = await ok("round_report", {
      task: "B-1", sessionId: "sess-impl", done: "先推测试再推修复；iPhone 跑 5 次", mr_iid: 307, head_sha: HEAD_FIX,
      evidence: ["ci:mr/307", `remote:${reg3.data.registration}:dbg-b17:${RUNS.join(",")}`, { source: "remote", registration: reg2.data.registration, run_ids: RUNS2, debug_id: "dbg-b17" }],
    });
    expect(rep.data.stage).toBe("review_verify");
    expect(rep.data.auto_fetch.errors).toEqual([]);
    expect(rep.data.auto_fetch.fetched.map((f: { check: string; outcome: string }) => `${f.check}:${f.outcome}`).sort()).toEqual(["C2:pass", "C3:pass"]);

    // ⑳㉑ 合入门通过（规则缺项用 W1 正式守下限）→ MR 备注
    const g = await ok("gate_check", { project: "h5player", mr_iid: 307 });
    expect(g.data).toMatchObject({ result: "pass", head_sha: HEAD_FIX, version: FP.slice(0, 8), missing: [] });
    expect(env.deps.ports.gitlab.notesOf(GL_PATH, 307).map((n) => n.body)).toEqual([`GIX 通过 · 版本 ${FP.slice(0, 8)}`]);
    const g1 = await ok("task_get", { task: "B-1" });
    // F1-6：门判通过只记判定，不推进阶段（门判过 ≠ 合入）
    expect(g1.data.stage).toBe("review_verify");
    expect(g1.data.gates.pre_merge).toMatchObject({ result: "pass", summary: { state: "pass", total: 3, passed: 3 } });

    // F1-8：按门判时的头提交合入 → 对账同步到已合入 → merge；没有合入后验收项 → accept → done
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 307, sha: HEAD_FIX, state: "merged", merged_at: "2026-11-16T10:00:00.000Z" });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    const stages = await env.db.query(`select payload->>'to' as to from event where action = 'task.stage' and subject_id = (select id::text from task where code = 'B-1') order by id`);
    expect(stages.rows.map((r) => r.to).slice(-3)).toEqual(["merge", "accept", "done"]);
    expect(await api("task_claim", { task: "B-1", sessionId: "sess-x" })).toMatchObject({ ok: false, code: "not_claimable" });
  });

  it("汇报后取证失败不影响汇报结果，记事件 round.report_fetch_failed", async () => {
    const { env, ok } = t;
    const p = await env.db.query(`select id from project where key = 'h5player'`);
    const tk = await env.db.query(`insert into task(project_id, no, code, kind, title, stage, created_by) values ($1, 9, 'R-9', 'requirement', '试汇报', 'implement', 'human:qingkong') returning id`, [p.rows[0].id]);
    await env.db.query(`insert into round(task_id, n, kind, actor, expires_at) values ($1, 1, 'implement', 'agent:sess-z', now() + interval '2 hours')`, [tk.rows[0].id]);
    const r = await ok("round_report", { task: "R-9", sessionId: "sess-z", done: "做完了", evidence: ["remote:V-deadbeef:-:run-x"] });
    expect(r.data.auto_fetch.errors).toHaveLength(1);
    const ev = await env.db.query(`select payload from event where action = 'round.report_fetch_failed'`);
    expect(ev.rows[0].payload).toMatchObject({ task: "R-9", n: 1 });
    const rd = await env.db.query(`select end_kind from round where task_id = $1`, [tk.rows[0].id]);
    expect(rd.rows[0].end_kind).toBe("report");
  });
});
