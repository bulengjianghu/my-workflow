import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { excludedExplaining, gateCheck } from "../../src/modules/gate/service.ts";
import { STATUS_RETRY_HINT } from "../../src/modules/gate/gitlab.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import type { Db } from "../../src/db/pool.ts";
import type { GlPipeline } from "../../src/ports/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { junit, sha, TEST_FILE, TEST_REF } from "../w2/seed.ts";

/**
 * Codex 审核第 3 轮（合入门 / 取证）：
 * G1 流水线非 success 只能由被排除作业的对应状态解释；G2 head_pipeline 要证明对应当前源头；
 * H1 门判与审核写入串行（同一事务读审核状态与开放意见）；H2 只有合并结果流水线时单测证据门认；
 * H5 绕过扫描读不全不记已扫描；H6 提交状态没写上回执不说已写。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r3_gate");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, mrIid: number, head: string, o: { unit?: boolean } = {}) {
  const S = `sess-r3-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  const checks = o.unit
    ? [{ name: "回前台继续播", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] } }]
    : [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }];
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks }, agent(S));
  gl().seedMr(GL, { iid: mrIid, sha: head });
  gl().seedMrChanges(GL, mrIid, ["src/a.ts"]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: mrIid, head_sha: head }, agent(S));
  if (!o.unit) await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  return S;
}

const plOf = (id: number, at: string, status: string, source = "push"): GlPipeline => ({ id, sha: at, ref: "feat", status, web_url: `https://gitlab.fake/p/${id}`, created_at: "2026-11-18T00:00:00Z", source });
/** r4 G2：合并结果流水线跑在该 MR 的合并引用上 */
const mergedOf = (id: number, at: string, status: string, mrIid: number): GlPipeline => ({ ...plOf(id, at, status, "merge_request_event"), ref: `refs/merge-requests/${mrIid}/merge` });
const pl = (id: number, at: string, status: string, jobs: Array<[string, string, boolean?]>, source?: string) =>
  gl().seedPipeline(
    GL,
    plOf(id, at, status, source),
    jobs.map(([name, st, allow], k) => ({ id: id * 100 + k, name, stage: "test", status: st, pipeline_id: id, sha: at, web_url: "", finished_at: null, allow_failure: allow ?? false })),
  );

describe("G1：流水线自身非 success，只有被排除作业的对应状态能解释才放行", () => {
  const head = sha("1");
  const judge = async () => {
    tick();
    return call(env, "gate_check", { project: P, mr_iid: 601, auto_fetch: false });
  };
  beforeAll(() => setup(601, 601, head));

  it("审核原例：canceled 流水线只含 skipped 必需作业 + 可选作业（skipped / success）→ 不放行（failed，who=agent）", async () => {
    pl(301, head, "canceled", [["unit", "skipped"], ["e2e", "skipped"], ["perf", "skipped", true], ["lint", "success", true]]);
    const g = await judge();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "failed", who: "agent", reason: expect.stringContaining("canceled") })]);
  });

  it("canceled 流水线：被排除作业 failed 解释不了取消；被排除作业 canceled 才能解释", async () => {
    pl(302, head, "canceled", [["unit", "success"], ["perf", "failed", true]]);
    expect((await judge()).data.result).toBe("fail");
    pl(303, head, "canceled", [["unit", "success"], ["gix-gate", "canceled"]]);
    expect((await judge()).data.result).toBe("pass");
  });

  it("failed 流水线：被排除作业只有 canceled / skipped → 不放行；有被排除作业 failed → 放行", async () => {
    pl(304, head, "failed", [["unit", "success"], ["gix-gate", "canceled"], ["perf", "skipped", true]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "failed" })]);
    pl(305, head, "failed", [["unit", "success"], ["gix-gate", "failed"]]);
    expect((await judge()).data.result).toBe("pass");
  });

  it("running 流水线：被排除作业 failed / success 解释不了在跑 → running；gix-gate 仍在跑 → 放行", async () => {
    pl(306, head, "running", [["unit", "success"], ["perf", "failed", true], ["gix-gate", "success"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "running", who: "agent" })]);
    pl(307, head, "running", [["unit", "success"], ["gix-gate", "pending"]]);
    expect((await judge()).data.result).toBe("pass");
  });

  it("excludedExplaining：按流水线状态逐条对应", () => {
    expect(excludedExplaining("failed", [{ name: "a", status: "canceled" }, { name: "b", status: "skipped" }])).toEqual([]);
    expect(excludedExplaining("canceled", [{ name: "a", status: "skipped" }, { name: "b", status: "success" }])).toEqual([]);
    expect(excludedExplaining("canceled", [{ name: "a", status: "canceled" }])).toEqual(["a"]);
    expect(excludedExplaining("pending", [{ name: "gix-gate", status: "running" }])).toEqual(["gix-gate"]);
    expect(excludedExplaining("manual", [{ name: "gix-gate", status: "manual" }])).toEqual([]);
  });
});

describe("G2：head_pipeline 必须证明对应当前源头", () => {
  it("审核原例：当前头 A、MR 详情 head_pipeline 是旧头 B 的普通绿流水线、A 上的流水线红 → 不放行（按 A 的流水线判）", async () => {
    const A = sha("a");
    const B = sha("b");
    await setup(602, 602, A);
    pl(401, B, "success", [["unit", "success"]], "merge_request_event");
    pl(402, A, "failed", [["unit", "failed"]], "merge_request_event");
    gl().seedMr(GL, { iid: 602, sha: A, head_pipeline: plOf(401, B, "success", "merge_request_event") });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 602, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 402, via: "sha", state: "failed", head_pipeline_skipped: expect.stringContaining("401") });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "failed" })]);
  });

  it("head_pipeline 在别的提交上、其父提交里没有头提交（不是由它合出来的合并结果）→ 不用；父提交里有头提交 → 用（合并结果）", async () => {
    const A = sha("c");
    const M = sha("d");
    await setup(603, 603, A);
    pl(403, A, "success", [["unit", "success"]]);
    gl().seedPipeline(GL, mergedOf(404, M, "failed", 603), [{ id: 40400, name: "unit", stage: "test", status: "failed", pipeline_id: 404, sha: M, web_url: "", finished_at: null }]);
    gl().seedMr(GL, { iid: 603, sha: A, head_pipeline: mergedOf(404, M, "failed", 603) });
    gl().seedCommit(GL, { id: M, parent_ids: [sha("e"), sha("9")] });
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 603, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 403, via: "sha" });
    expect(g.data.result).toBe("pass");
    gl().seedCommit(GL, { id: M, parent_ids: [sha("e"), A] });
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 603, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 404, via: "head_pipeline", pipeline_sha: M, state: "failed" });
    expect(g.data.result).toBe("fail");
  });

  it("判流水线时重读 MR 详情：实时 sha 已不是门绑定的头提交 → 不用这次的 head_pipeline，按绑定头提交列流水线", async () => {
    const A = sha("6");
    const A2 = sha("7");
    await setup(604, 604, A);
    pl(405, A, "success", [["unit", "success"]]);
    pl(406, A2, "failed", [["unit", "failed"]]);
    // 第一次 getMr（定头提交）返回 A；之后（判流水线前重读）返回 A2 + A2 的 head_pipeline
    const orig = gl().getMr.bind(gl());
    let n = 0;
    gl().getMr = async (path: string, iid: number) => {
      const m = await orig(path, iid);
      if (iid === 604 && m && n++ > 0) return { ...m, sha: A2, head_pipeline: plOf(406, A2, "failed") };
      return m;
    };
    try {
      tick();
      const g = await call(env, "gate_check", { project: P, mr_iid: 604, auto_fetch: false });
      expect(g.data.head_sha).toBe(A);
      expect(g.data.pipeline).toMatchObject({ pipeline_id: 405, via: "sha", head_pipeline_skipped: expect.stringContaining("不是门绑定的") });
    } finally {
      gl().getMr = orig;
    }
  });
});

describe("H2：只有合并结果流水线时，单测证据按源头 SHA 落账、门认", () => {
  it("门自动取证走合并结果流水线：证据 commit_sha = 源头头提交、tested_sha = 临时合并提交；单测项通过、门绿", async () => {
    const A = sha("2");
    const M = sha("3");
    await setup(605, 605, A, { unit: true });
    gl().seedPipeline(GL, mergedOf(501, M, "success", 605), [
      { id: 50101, name: "test", stage: "test", status: "success", pipeline_id: 501, sha: M, web_url: "", finished_at: "2026-11-18T00:05:00Z", failure_reason: null },
    ]);
    gl().seedArtifact(GL, 50101, "reports/junit.xml", junit("pass"));
    gl().seedFile(GL, A, TEST_FILE, "f".repeat(64));
    gl().seedCommit(GL, { id: M, parent_ids: [sha("8"), A] });
    gl().seedMr(GL, { iid: 605, sha: A, head_pipeline: mergedOf(501, M, "success", 605) });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 605 });
    expect(g.data.auto_fetch_errors).toEqual([]);
    expect(g.data.checks).toEqual([expect.objectContaining({ code: "C1", state: "pass" })]);
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 501, via: "head_pipeline", pipeline_sha: M });
    expect(g.data.result).toBe("pass");
    const ev = (await env.db.query(`select e.commit_sha, e.tested_sha, e.facts from evidence e join "check" c on c.id = e.check_id join task t on t.id = c.task_id where t.issue_iid = 605 and e.source = 'ci'`)).rows;
    expect(ev).toEqual([expect.objectContaining({ commit_sha: A, tested_sha: M, facts: expect.objectContaining({ merged_result: true, source_sha: A, tested_sha: M, pipeline_via: "head_pipeline" }) })]);
  });

  it("显式给合并结果流水线的 pipeline_id：由 MR 头提交合出来 → 源头记头提交；无关的流水线 → 源头记它自己的 sha（门不认）", async () => {
    const A = sha("4");
    const M = sha("5");
    const X = sha("0");
    await setup(606, 606, A, { unit: true });
    gl().seedPipeline(GL, mergedOf(502, M, "success", 606), [
      { id: 50201, name: "test", stage: "test", status: "success", pipeline_id: 502, sha: M, web_url: "", finished_at: null, failure_reason: null },
    ]);
    gl().seedArtifact(GL, 50201, "reports/junit.xml", junit("pass"));
    gl().seedCommit(GL, { id: M, parent_ids: [sha("8"), A] });
    gl().seedPipeline(GL, plOf(503, X, "success"), [{ id: 50301, name: "test", stage: "test", status: "success", pipeline_id: 503, sha: X, web_url: "", finished_at: null, failure_reason: null }]);
    gl().seedArtifact(GL, 50301, "reports/junit.xml", junit("pass"));
    tick();
    await call(env, "evidence_fetch", { project: P, task: `#606`, source: "ci", check: "C1", pipeline_id: 503 }, agent("sess-r3-606"));
    await call(env, "evidence_fetch", { project: P, task: `#606`, source: "ci", check: "C1", pipeline_id: 502 }, agent("sess-r3-606"));
    const ev = (await env.db.query(`select e.commit_sha, e.tested_sha from evidence e join "check" c on c.id = e.check_id join task t on t.id = c.task_id where t.issue_iid = 606 order by e.fetched_at, e.id`)).rows;
    expect(ev).toEqual(expect.arrayContaining([{ commit_sha: X, tested_sha: X }, { commit_sha: A, tested_sha: M }]));
  });
});

/** 代理 db：pool.query 与 connect() 出来的事务连接上的 query 都经过 hook（第一次 match 的查询返回后跑一次） */
function racyDb(db: Db, match: (text: string) => boolean, hook: () => Promise<void>) {
  const st = { raced: false };
  const wrapQuery = (q: (text: string, params?: unknown[]) => Promise<unknown>) => async (text: string, params?: unknown[]) => {
    const r = await q(text, params);
    if (!st.raced && typeof text === "string" && match(text)) {
      st.raced = true;
      await hook();
    }
    return r;
  };
  const proxied = new Proxy(db, {
    get(target, prop, recv) {
      if (prop === "query") return wrapQuery((t, p) => target.query(t, p as never[]));
      if (prop === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, { get: (c, k, r) => (k === "query" ? wrapQuery((t, p) => c.query(t, p as never[])) : Reflect.get(c, k, r)) });
        };
      return Reflect.get(target, prop, recv);
    },
  });
  return { st, db: proxied as Db };
}

describe("H1：门判与审核写入串行，审核状态与开放意见同一快照", () => {
  it("门读开放意见之后、审核者（锁 review_run 行）记首条意见并收尾成 done → 门不会拿「空意见 + done」放行", async () => {
    const head = sha("b");
    const S = await setup(607, 607, head);
    pl(601, head, "success", [["unit", "success"]]);
    const taskId = (await env.db.query(`select id from task where issue_iid = 607`)).rows[0].id as string;
    const projectId = (await env.db.query(`select id from project where key = $1`, [P])).rows[0].id as string;
    const run = (
      await env.db.query(
        `insert into review_run(project_id, task_id, n, reviewer, session_id, mr_iid, commit_sha, prompt, status, requested_by) values ($1,$2,1,'codex','rv-607',607,$3,'审',$4,'agent:x') returning id`,
        [projectId, taskId, head, "running"],
      )
    ).rows[0].id as string;
    // 审核者一侧：同 review/session.ts 约定，先 for update 锁这次审核，再记意见、交回执、收尾 done
    let reviewerDone = false;
    const reviewer = async () => {
      const c = await env.db.connect();
      try {
        await c.query("begin");
        await c.query("select 1 from review_run where id = $1 for update", [run]);
        await c.query(`insert into review_finding(task_id, text, by_kind, by) values ($1, '空指针', 'model', 'agent:rv-607')`, [taskId]);
        await c.query(`update review_run set status = 'done', receipt_at = now(), receipt_findings = 1, findings = 1, finished_at = now() where id = $1`, [run]);
        await c.query("commit");
        reviewerDone = true;
      } catch (e) {
        await c.query("rollback").catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    };
    let pending: Promise<void> | null = null;
    let doneWithinGate: boolean | null = null;
    const { st, db } = racyDb(
      env.deps.db,
      (t) => t.includes("from review_finding") && t.includes("conclusion = 'open'"),
      async () => {
        pending = reviewer();
        await Promise.race([pending, new Promise((r) => setTimeout(r, 300))]);
        doneWithinGate = reviewerDone;
      },
    );
    tick();
    const g = await gateCheck({ deps: { ...env.deps, db }, actor: agent(S), requestId: null }, { project: P, mr_iid: 607, auto_fetch: false });
    await pending;
    expect(st.raced).toBe(true);
    // 审核者的写入被门判事务挡住，等门判提交后才落
    expect(doneWithinGate).toBe(false);
    expect(reviewerDone).toBe(true);
    // 门看到的是一致的「还在审」，不放行
    expect(g.decision.result).toBe("fail");
    expect(g.missing).toEqual([expect.objectContaining({ kind: "review_run", state: "running" })]);
    // 之后再判：done + 一条未结论意见 → 仍不放行
    tick();
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 607, auto_fetch: false });
    expect(g2.data.result).toBe("fail");
    expect(g2.data.missing).toEqual([expect.objectContaining({ kind: "review_finding" })]);
  });
});

describe("H6：提交状态没写上，回执不说已写", () => {
  it("setCommitStatus 抛 PortError（GitLab 404）→ gitlab.status.ok=false + 重试提示；门绿的 next 说没写上、要重跑", async () => {
    const head = sha("ab");
    await setup(608, 608, head);
    pl(701, head, "success", [["unit", "success"]]);
    gl().failures.set("setCommitStatus", "POST /projects/x/statuses/… → 404（项目 / 提交不存在或令牌无权写提交状态），提交状态没写上");
    try {
      tick();
      const g = await call(env, "gate_check", { project: P, mr_iid: 608, auto_fetch: false });
      expect(g.data.result).toBe("pass");
      expect(g.data.gitlab.status).toMatchObject({ ok: false, state: "success", error: expect.stringContaining("404"), hint: STATUS_RETRY_HINT });
      expect(g.data.gitlab.pending).toMatchObject({ ok: false });
      expect(g.next.text).toContain("没写上");
      expect(g.next.text).not.toContain("已给头提交写");
      expect(gl().statusesOf(GL, head)).toEqual([]);
      const row = (await env.db.query(`select gitlab_sync from gate_decision where id = $1`, [g.data.gate_decision_id])).rows[0];
      expect(row.gitlab_sync.status).toMatchObject({ ok: false, hint: STATUS_RETRY_HINT });
      const ev = (await env.db.query(`select action from event where subject_id = $1 and action like 'gate.gitlab%'`, [g.data.gate_decision_id])).rows;
      expect(ev).toEqual([{ action: "gate.gitlab_failed" }]);
    } finally {
      gl().failures.clear();
    }
  });
});

describe("H5：绕过扫描读不全 → 扫描失败，不记已扫描", () => {
  it("listMergedMrs 抛 PortError → 对账报 gate_bypass 错误、不写 reconcile.bypass_scan；恢复后扫描才记", async () => {
    await call(env, "gate_enforce", { project: P, at: "2026-11-01T00:00:00Z" }, HUMAN);
    const scans = async () => Number((await env.db.query(`select count(*)::int as n from event where action = 'reconcile.bypass_scan'`)).rows[0].n);
    const n0 = await scans();
    gl().failures.set("listMergedMrs", "GET /projects/x/merge_requests → 404（项目不存在或令牌无权读取），不当作「没有」");
    let r;
    try {
      r = await reconcileAll(env.deps, {}, { project: P, forceBypass: true });
    } finally {
      gl().failures.clear();
    }
    expect(r[0]!.errors).toEqual(expect.arrayContaining([expect.objectContaining({ what: "gate_bypass", message: expect.stringContaining("404") })]));
    expect(r[0]!.bypass_scan).toBeNull();
    expect(await scans()).toBe(n0);
    // 不强制时也会重扫（没有「已扫描」记录挡着）
    const r2 = await reconcileAll(env.deps, {}, { project: P });
    expect(r2[0]!.errors.filter((e) => e.what === "gate_bypass")).toEqual([]);
    expect(await scans()).toBe(n0 + 1);
  });
});
