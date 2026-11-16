import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { w2 } from "@gix3/core";
import { HUMAN, startW3, type W3App } from "./w3-helpers.ts";

/**
 * 场景二 · 5.2.8 发版（BRIEF 8.6）：圈定 6 个任务 → 阻塞 7（5 个未合入 + 1 个豁免待批 + 版本级检查 ↺B-14 缺证据）
 * → 人批豁免剩 6 → 移出 R-40 / B-17 / B-16、R-38 / B-15 合入剩 1 → 智能体领取「5.2.8 版本级检查」在候选包上补跑 ↺B-14 → 0 阻塞 → 人标记可发。
 */

let t: W3App;
const AGENT = "agent:sess-rel";
const sha = (c: string) => c.repeat(40).slice(0, 40);
const ARTIFACTS = [
  { path: "h5player.js", sha256: "a".repeat(64) },
  { path: "h5player.wasm", sha256: "b".repeat(64) },
];
const CANDIDATE = w2.buildHashOf(ARTIFACTS);
const l3 = (cases: Array<[string, string]>, artifacts = ARTIFACTS) => ({
  schema: "l3-report/v1",
  runId: `l3-${cases.map((c) => c[0]).join("-")}`,
  sdk: { artifacts, sdkCommit: sha("c") },
  demo: { commit: "d0", dirty: false },
  cases: cases.map(([caseId, status]) => ({ caseId, status, revision: "r1" })),
  stats: {},
  environment: { environmentClass: "local", browser: "chrome", os: "macOS" },
  owner: { name: "l3" },
});

let projectId = "";
async function seedTask(code: string, stage: string, checks: Array<{ code: string; category: string; run_when?: string }>) {
  const db = t.env.db;
  const r = await db.query(
    `insert into task(project_id, no, code, kind, title, stage, created_by) values ($1,$2,$3,$4,$5,$6,'human:qingkong') returning id`,
    [projectId, Number(code.split("-")[1]), code, code.startsWith("B") ? "defect" : "requirement", `${code} 的标题`, stage],
  );
  for (const c of checks)
    await db.query(`insert into "check"(task_id, code, name, category, run_when, required_level) values ($1,$2,$3,$4,$5,'independent')`, [r.rows[0].id, c.code, `${c.code} ${c.category}`, c.category, c.run_when ?? "pre_merge"]);
  return r.rows[0].id as string;
}
/** 模拟合入：MR 合入、阶段 merge；gatePass = 合入门判过这个头提交 */
async function merge(code: string, mr: number, head: string, o: { gatePass: boolean; ciPass?: string[] }) {
  const db = t.env.db;
  const id = (await db.query("select id from task where code = $1", [code])).rows[0].id;
  await db.query(`insert into task_mr(project_id, mr_iid, task_id, head_sha, state, merged_at) values ($1,$2,$3,$4,'merged',now())`, [projectId, mr, id, head]);
  await db.query("update task set stage = 'merge' where id = $1", [id]);
  if (o.gatePass) await db.query(`insert into gate_decision(project_id, task_id, mr_iid, head_sha, result, created_by) values ($1,$2,$3,$4,'pass','agent:x')`, [projectId, id, mr, head]);
  for (const c of o.ciPass ?? []) {
    const ck = await db.query(`select * from "check" where task_id = $1 and code = $2`, [id, c]);
    // F1-4：证据要带取证时的判据哈希才算数
    await db.query(`insert into evidence(check_id, source, level, commit_sha, criteria_hash, outcome, created_by) values ($1,'ci','independent',$2,$3,'pass','agent:x')`, [ck.rows[0].id, head, w2.criteriaHashOfRow(ck.rows[0])]);
  }
}

beforeAll(async () => {
  t = await startW3("w3_scene2", { gitlabPath: "web/h5player", agent: AGENT });
  projectId = (await t.env.db.query("select id from project")).rows[0].id;
});
afterAll(async () => t.close());

describe("场景二：5.2.8 发版", () => {
  it("圈定 → 阻塞 7 → 批豁免 6 → 移出与合入 1 → 版本级检查补跑 0 → 标记可发", async () => {
    const { ok, api, gix3, env } = t;
    // 回归场景全集 3 个（B-07 已挂规则，B-11 / B-14 还没挂，也在全集里）
    await ok("scenario_upsert", { project: "h5player", code: "B-07", name: "长暂停恢复", smoke_case: { cases: ["b07-long-pause"] } }, HUMAN);
    await ok("scenario_upsert", { project: "h5player", code: "B-11", name: "首帧 1 秒内出画", smoke_case: { cases: ["b11-first-frame"] } }, HUMAN);
    await ok("scenario_upsert", { project: "h5player", code: "B-14", name: "回直播延迟不为负", smoke_case: { cases: ["b14-live-delay"] } }, HUMAN);
    await ok("rule_upsert", { project: "h5player", paths: ["src/fhls/background*"], must_have: [{ category: "regression", scenario: "B-07" }], reason: "后台" }, HUMAN);

    await seedTask("R-36", "implement", [{ code: "C1", category: "unit" }]);
    await merge("R-36", 236, sha("a"), { gatePass: true });
    await seedTask("R-38", "implement", [{ code: "C1", category: "unit" }]);
    await seedTask("B-15", "implement", [{ code: "C1", category: "unit" }, { code: "C2", category: "android" }]);
    await seedTask("R-40", "implement", [{ code: "C1", category: "unit" }]);
    await seedTask("B-17", "review_verify", [{ code: "C1", category: "unit" }]);
    const b16 = await seedTask("B-16", "implement", [{ code: "C1", category: "unit" }]);
    await env.db.query("insert into task_dependency(task_id, depends_on) values ($1, (select id from task where code = 'R-40'))", [b16]);

    // 圈定：版本号 + 候选包 + 6 个任务；GIX 建版本级检查 V1–V3（回归场景全集）+ V4 发版冒烟
    const c = await ok("release_create", { project: "h5player", version: "5.2.8", candidate_fingerprint: CANDIDATE, candidate_label: "rc2", candidate_built_at: "2026-11-15T10:40:00+08:00", tasks: ["R-38", "B-15", "R-36", "R-40", "B-17", "B-16"] });
    expect(c.data.version_checks.map((v: { code: string; name: string; category: string }) => `${v.code} ${v.name} ${v.category}`)).toEqual([
      "V1 ↺B-07 长暂停恢复 regression",
      "V2 ↺B-11 首帧 1 秒内出画 regression",
      "V3 ↺B-14 回直播延迟不为负 regression",
      "V4 发版冒烟 local_smoke",
    ]);
    expect(c.next?.command).toBe("领取 GIX 任务 5.2.8");

    // 智能体领取「5.2.8 版本级检查」（task_claim 填版本号）
    const cl = await ok("task_claim", { project: "h5player", task: "5.2.8", sessionId: "sess-rel" });
    expect(cl.data.handoff.round).toMatchObject({ n: 1, kind: "release_check", label: "版本级检查" });
    expect(cl.data.handoff.todo[0]).toBe(`V1 ↺B-07 长暂停恢复：在 5.2.8 候选包 ${CANDIDATE.slice(0, 6)} 上补跑回归场景 ↺B-07 长暂停恢复`);
    const busy = await api("task_claim", { project: "h5player", task: "5.2.8", sessionId: "sess-other" });
    expect(busy).toMatchObject({ ok: false, code: "round_busy" });

    // 先跑了 V1 / V2 / V4（一份 L3 冒烟报告，候选包指纹相符）
    env.deps.ports.localSmoke.put("/reports/rc2.json", l3([["b07-long-pause", "passed"], ["b11-first-frame", "passed"], ["smoke-play", "passed"], ["smoke-seek", "passed"]]));
    for (const v of ["V1", "V2", "V4"]) {
      const f = await ok("release_check_fetch", { project: "h5player", version: "5.2.8", check: v, source: "local_smoke", path: "/reports/rc2.json" });
      expect(f.data).toMatchObject({ level: "sealed", outcome: "pass", verdict: { state: "pass", subject_ref: CANDIDATE } });
    }
    // 包不符的报告不算数
    env.deps.ports.localSmoke.put("/reports/rc1.json", l3([["b14-live-delay", "passed"]], [{ path: "h5player.js", sha256: "e".repeat(64) }]));
    const wrong = await ok("release_check_fetch", { project: "h5player", version: "5.2.8", check: "V3", source: "local_smoke", path: "/reports/rc1.json" });
    expect(wrong.data.verdict.state).toBe("missing");

    // 豁免：B-15 不补 Android 真机 → 审批卡 · 豁免
    const wv = await ok("release_waiver_request", { project: "h5player", version: "5.2.8", task: "B-15", check: "C2", reason: "Android 真机本周不可用，B-15 只改 iOS 路径" });
    const waiverCard = wv.data.card as string;

    // 阻塞 7
    const s7 = await ok("release_status", { project: "h5player", version: "5.2.8" });
    expect(s7.data.blocker_count).toBe(7);
    expect(s7.data.summary).toBe("还有 7 项阻塞：5 个任务未合入，1 个豁免待你批，版本级检查 1 项缺证据");
    expect(s7.data.blockers.map((b: { kind: string; ref: string }) => `${b.kind}:${b.ref}`)).toEqual([
      "task_unmerged:B-15", "task_unmerged:B-16", "task_unmerged:B-17", "task_unmerged:R-38", "task_unmerged:R-40", `waiver_pending:${waiverCard}`, "version_check:V3",
    ]);
    expect(s7.data.blockers.find((b: { ref: string }) => b.ref === "B-16").reason).toContain("依赖 R-40 未合入");
    expect(s7.data.version_checks_summary).toBe("3 / 4 通过");
    expect(s7.data.version_checks.find((v: { code: string }) => v.code === "V1")).toMatchObject({ state: "pass", level: "sealed", source: "local_smoke" });
    expect(s7.data.tasks.find((x: { code: string }) => x.code === "R-36")).toMatchObject({ merged: true, accept_state: "accepted" });
    // 有阻塞不能标记可发
    expect(await api("release_mark_ready", { project: "h5player", version: "5.2.8", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "not_ready" });
    // 发版列表
    const list = await ok("release_status", { project: "h5player" });
    expect(list.data.releases[0]).toMatchObject({ version: "5.2.8", blockers: 7, version_checks: "3 / 4 通过", waivers_pending: 1 });

    // 人批豁免（CLI）→ 6
    expect((await gix3("decide", waiverCard, "--confirm")).code).toBe(0);
    const s6 = await ok("release_status", { project: "h5player", version: "5.2.8" });
    expect(s6.data.blocker_count).toBe(6);
    expect(s6.data.waivers).toEqual([expect.objectContaining({ task: "B-15", check: "C2", status: "approved", card: waiverCard })]);

    // 移出 R-40 / B-17 / B-16（到 5.2.9），R-38 过合入门合入、B-15 合入（Android 已豁免）→ 1
    await ok("release_update", { project: "h5player", version: "5.2.8", remove_tasks: ["R-40", "B-17", "B-16"], reason: "移到 5.2.9" }, HUMAN);
    await merge("R-38", 238, sha("b"), { gatePass: true });
    await merge("B-15", 215, sha("f"), { gatePass: false, ciPass: ["C1"] });
    const s1 = await ok("release_status", { project: "h5player", version: "5.2.8" });
    expect(s1.data.blockers.map((b: { kind: string; ref: string }) => `${b.kind}:${b.ref}`)).toEqual(["version_check:V3"]);
    expect(s1.data.tasks.find((x: { code: string }) => x.code === "B-15").checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "C1", state: "pass" }), expect.objectContaining({ code: "C2", state: "missing", waived: true })]),
    );
    // 任务详情的发版关口
    expect((await ok("task_get", { task: "R-38" })).data.gates.release).toEqual({ version: "5.2.8", status: "preparing" });

    // 智能体在候选包上补跑 ↺B-14，汇报（只给报告位置）→ GIX 取证 → 0 阻塞
    env.deps.ports.localSmoke.put("/reports/rc2-b14.json", l3([["b14-live-delay", "passed"]]));
    const rep = await ok("round_report", { project: "h5player", task: "5.2.8", sessionId: "sess-rel", done: "候选包 rc2 上补跑 ↺B-14", evidence: ["smoke:V3:/reports/rc2-b14.json"] });
    expect(rep.data.auto_fetch.errors).toEqual([]);
    expect(rep.data.auto_fetch.fetched[0]).toMatchObject({ check: "V3", outcome: "pass" });
    expect(rep.data.status).toMatchObject({ ready: true, blocker_count: 0 });
    expect(rep.next?.waiting_on).toBe("human");
    const s0 = await ok("release_status", { project: "h5player", version: "5.2.8" });
    expect(s0.data.summary).toBe(`0 阻塞 · 版本级检查 4 项全部通过 · 发版包指纹 ${CANDIDATE.slice(0, 6)}`);

    // 标记可发：只许人（智能体没原话、或走 cli 都不行）
    expect(await api("release_mark_ready", { project: "h5player", version: "5.2.8", via: "chat" })).toMatchObject({ ok: false, code: "need_human_quote" });
    expect(await api("release_mark_ready", { project: "h5player", version: "5.2.8", via: "cli" })).toMatchObject({ ok: false, code: "forbidden" });
    const m = await ok("release_mark_ready", { project: "h5player", version: "5.2.8", via: "cli" }, HUMAN);
    expect(m.data).toMatchObject({ status: "ready", marked_by: HUMAN, candidate_fingerprint: CANDIDATE });
    const ev = await env.db.query("select action from event where action like 'release.%' order by id");
    expect(ev.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["release.create", "release.version_checks", "release.waiver_request", "release.waiver_approved", "release.update", "release.version_check_fetch", "release.mark_ready"]));
  });
});
