import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { GATE_RULES_VERSION } from "../../src/modules/gate/service.ts";
import type { GlBridge, GlPipeline } from "../../src/ports/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * Codex 审核第 2 轮（合入门）：F2 必需 manual 优先于在跑；G1 流水线非终态 + 作业为空不放行、下游触发作业；
 * G2 合并结果流水线（MR 详情 head_pipeline）；G4 绕过扫描按时间戳比；F11 门判写规则版本。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r2_gate");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, mrIid: number, head: string) {
  const S = `sess-r2-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }] }, agent(S));
  gl().seedMr(GL, { iid: mrIid, sha: head });
  gl().seedMrChanges(GL, mrIid, ["src/a.ts"]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: mrIid, head_sha: head }, agent(S));
  await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
}

const plOf = (id: number, at: string, status: string, source = "push"): GlPipeline => ({ id, sha: at, ref: "feat", status, web_url: `https://gitlab.fake/p/${id}`, created_at: "2026-11-18T00:00:00Z", source });
const pl = (id: number, at: string, status: string, jobs: Array<[string, string, boolean?]>, source?: string) =>
  gl().seedPipeline(
    GL,
    plOf(id, at, status, source),
    jobs.map(([name, st, allow], k) => ({ id: id * 100 + k, name, stage: "test", status: st, pipeline_id: id, sha: at, web_url: "", finished_at: null, allow_failure: allow ?? false })),
  );
const bridge = (id: number, pipelineId: number, name: string, status: string, down: { id: number; status: string } | null, allow = false): GlBridge => ({
  id,
  name,
  stage: "downstream",
  status,
  pipeline_id: pipelineId,
  sha: "",
  web_url: "",
  finished_at: null,
  allow_failure: allow,
  downstream_pipeline: down ? { ...down, web_url: `https://gitlab.fake/p/${down.id}` } : null,
});

describe("F2 / G1：流水线作业判定顺序、非终态、下游触发作业", () => {
  const head = sha("1");
  const judge = async () => {
    tick();
    return call(env, "gate_check", { project: P, mr_iid: 501, auto_fetch: false });
  };
  beforeAll(() => setup(501, 501, head));

  it("F2：必需 manual 后面还有 created 作业 → blocked（who=human），不是 running", async () => {
    pl(101, head, "manual", [["unit", "success"], ["approve-deploy", "manual"], ["deploy", "created"]]);
    const g = await judge();
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "blocked", who: "human", reason: expect.stringContaining("approve-deploy") })]);
    expect(g.next).toMatchObject({ waiting_on: "human" });
  });

  it("F2：failed 仍最优先（同时有 manual / running）", async () => {
    pl(102, head, "failed", [["unit", "failed"], ["approve-deploy", "manual"], ["deploy", "created"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "failed", who: "agent", reason: expect.stringContaining("unit") })]);
  });

  it("G1：流水线 running、普通作业列表为空 → 不能判过，按流水线自身状态 running（who=agent）", async () => {
    pl(103, head, "running", []);
    const g = await judge();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "running", who: "agent" })]);
    expect(g.data.pipeline).toMatchObject({ id: 103, state: "running" });
  });

  it("G1：必需作业都过了、流水线仍 running，没有被排除的作业拖着 → running；只剩 gix-gate / allow_failure 没完 → 过", async () => {
    pl(104, head, "running", [["unit", "success"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "running", who: "agent" })]);
    pl(105, head, "running", [["unit", "success"], ["gix-gate", "running"]]);
    expect((await judge()).data.result).toBe("pass");
    pl(106, head, "running", [["unit", "success"], ["perf", "pending", true]]);
    expect((await judge()).data.result).toBe("pass");
    // 流水线自身 failed、找不到哪个作业失败 → failed；是上一次 gix-gate 失败拖的 → 过
    pl(107, head, "failed", [["unit", "success"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "failed", who: "agent" })]);
    pl(108, head, "failed", [["unit", "success"], ["gix-gate", "failed"]]);
    expect((await judge()).data.result).toBe("pass");
  });

  it("G1：下游触发作业按普通作业同规则判；下游流水线不是 success 按它的状态判；allow_failure 的触发作业不算", async () => {
    pl(110, head, "running", [["unit", "success"]]);
    gl().seedBridges(GL, 110, [bridge(11001, 110, "trigger-e2e", "running", { id: 9001, status: "running" })]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "running", reason: expect.stringContaining("trigger-e2e") })]);

    pl(111, head, "failed", [["unit", "success"]]);
    gl().seedBridges(GL, 111, [bridge(11101, 111, "trigger-e2e", "success", { id: 9002, status: "failed" })]);
    const g = await judge();
    expect(g.data.missing).toEqual([expect.objectContaining({ state: "failed", who: "agent", reason: expect.stringContaining("下游流水线 #9002") })]);
    expect(g.data.pipeline.failed_jobs).toEqual(["trigger-e2e（下游流水线 #9002）"]);

    pl(112, head, "success", [["unit", "success"]]);
    gl().seedBridges(GL, 112, [bridge(11201, 112, "trigger-e2e", "success", { id: 9003, status: "success" }), bridge(11202, 112, "trigger-perf", "failed", { id: 9004, status: "failed" }, true)]);
    expect((await judge()).data.result).toBe("pass");

    pl(113, head, "running", [["unit", "success"]]);
    gl().seedBridges(GL, 113, [bridge(11301, 113, "trigger-e2e", "success", { id: 9005, status: "running" })]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "running" })]);
  });

  it("G1：下游触发作业列表读不到 → env_error（who=gix）", async () => {
    pl(114, head, "success", [["unit", "success"]]);
    gl().failures.set("listPipelineBridges", "GET bridges → 404");
    const g = await judge();
    gl().failures.clear();
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix" })]);
  });
});

describe("G2：合并结果流水线按 MR 详情的 head_pipeline 取；门判记录分开留源头 SHA 与流水线 id；F11 规则版本", () => {
  const head = sha("2");
  const merge = sha("3");
  beforeAll(() => setup(502, 502, head));

  it("MR 详情 sha = 头提交且有 head_pipeline（临时合并提交上、失败）→ 按它判红，即使源头提交上另一条流水线是绿的", async () => {
    pl(201, head, "success", [["unit", "success"]]);
    // r4 G2：合并结果流水线跑在该 MR 的合并引用上
    gl().seedPipeline(GL, { ...plOf(202, merge, "failed", "merge_request_event"), ref: "refs/merge-requests/502/merge" }, [{ id: 20200, name: "unit", stage: "test", status: "failed", pipeline_id: 202, sha: merge, web_url: "", finished_at: null }]);
    gl().seedMr(GL, { iid: 502, sha: head, head_pipeline: { ...plOf(202, merge, "failed", "merge_request_event"), ref: "refs/merge-requests/502/merge" } });
    // r3 G2：合并结果流水线要证明由头提交合出来（临时合并提交的父提交里有头提交）
    gl().seedCommit(GL, { id: merge, parent_ids: [sha("f"), head] });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 502, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.head_sha).toBe(head);
    expect(g.data.pipeline).toMatchObject({ id: 202, pipeline_id: 202, via: "head_pipeline", pipeline_sha: merge, state: "failed" });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "failed", reason: expect.stringContaining("合并结果") })]);
    expect(gl().calls.filter((c) => c.method === "listPipelineJobs").at(-1)!.args[1]).toBe(202);
    const row = (await env.db.query(`select head_sha, pipeline, rules_version from gate_decision where id = $1`, [g.data.gate_decision_id])).rows[0];
    expect(row).toMatchObject({ head_sha: head, rules_version: GATE_RULES_VERSION, pipeline: { pipeline_id: 202, via: "head_pipeline", pipeline_sha: merge, state: "failed" } });
    expect(GATE_RULES_VERSION).toBe(2);
  });

  it("没有 head_pipeline（或它是 external）→ 退回按头提交 sha 列流水线（via=sha）", async () => {
    gl().seedMr(GL, { iid: 502, sha: head, head_pipeline: plOf(203, head, "success", "external") });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 502, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 201, via: "sha", state: "success" });
    expect(g.data.result).toBe("pass");
    gl().seedMr(GL, { iid: 502, sha: head, head_pipeline: null });
    tick();
    expect((await call(env, "gate_check", { project: P, mr_iid: 502, auto_fetch: false })).data.pipeline).toMatchObject({ pipeline_id: 201, via: "sha" });
  });
});

describe("G4：绕过扫描按时间戳比，起点带时区偏移不漏", () => {
  it("门自 10:00+08:00 强制、扫描起点 10:00+08:00；03:00Z 合入的 MR（晚一小时）照样扫出；发给 GitLab 的起点是 UTC ISO", async () => {
    const head = sha("4");
    await setup(503, 503, head);
    env.clock.now = new Date("2026-11-18T12:00:00Z");
    await call(env, "gate_enforce", { project: P, at: "2026-11-18T10:00:00+08:00" }, HUMAN);
    gl().seedMr(GL, { iid: 503, sha: head, state: "merged", merged_at: "2026-11-18T03:00:00Z" });
    gl().seedMr(GL, { iid: 504, sha: sha("5"), state: "merged", merged_at: "2026-11-18T01:30:00Z" }); // 强制之前合入：不算
    const r = await call(env, "gate_bypass_scan", { project: P, since: "2026-11-18T10:00:00+08:00" }, HUMAN);
    expect(r.data.gate_enforced_at).toBe("2026-11-18T02:00:00.000Z");
    expect(r.data.since).toBe("2026-11-18T02:00:00.000Z");
    expect(r.data.bypassed.map((b: { mr_iid: number }) => b.mr_iid)).toEqual([503]);
    expect(gl().calls.filter((c) => c.method === "listMergedMrs").at(-1)!.args[1]).toMatchObject({ since: "2026-11-18T02:00:00.000Z" });
  });
});
