import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import type { GlJob, GlPipeline } from "../../src/ports/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { junit, sha, TEST_FILE, TEST_REF } from "../w2/seed.ts";

/**
 * Codex 审核第 4 轮（流水线 / 证据匹配）：
 * G1 流水线自身 skipped 不是 success；G2 合并结果流水线要确认属于该 MR（合并引用 / MR 流水线列表）且父提交含头提交；
 * H2 门判只认受测 SHA 对得上本次选中流水线的 CI 证据；I6 自动取证只复用已完成的记录。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r4_pipeline");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, head: string, o: { unit?: boolean } = {}) {
  const S = `sess-r4-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  const checks = o.unit
    ? [{ name: "回前台继续播", category: "unit", criteria: { text: "切后台 20 秒回来画面继续走", tests: [TEST_REF] } }]
    : [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }];
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks }, agent(S));
  gl().seedMr(GL, { iid, sha: head });
  gl().seedMrChanges(GL, iid, ["src/a.ts"]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: iid, head_sha: head }, agent(S));
  if (!o.unit) await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  else gl().seedFile(GL, head, TEST_FILE, "f".repeat(64));
  return S;
}

const plOf = (id: number, at: string, status: string, o: { source?: string; ref?: string } = {}): GlPipeline => ({
  id,
  sha: at,
  ref: o.ref ?? "feat",
  status,
  web_url: `https://gitlab.fake/p/${id}`,
  created_at: "2026-11-18T00:00:00Z",
  source: o.source ?? "push",
});
const job = (id: number, pipelineId: number, at: string, name: string, status: string): GlJob => ({ id, name, stage: "test", status, pipeline_id: pipelineId, sha: at, web_url: "", finished_at: null, failure_reason: null });
const ciRows = async (iid: number) =>
  (
    await env.db.query(
      `select e.outcome, e.commit_sha, e.tested_sha, e.job_ref, e.facts->>'job_status' as job_status from evidence e join "check" c on c.id = e.check_id join task t on t.id = c.task_id
        where t.issue_iid = $1 and e.source = 'ci' order by e.fetched_at, e.id`,
      [iid],
    )
  ).rows;

describe("G1：流水线自身 skipped 不是 success", () => {
  it("整条流水线被跳过（必需作业全 skipped、流水线 skipped）→ 不放行，pipeline 缺项归 agent，原因写整条流水线被跳过", async () => {
    const head = sha("1");
    await setup(801, head);
    gl().seedPipeline(GL, plOf(901, head, "skipped"), [job(90101, 901, head, "unit", "skipped"), job(90102, 901, head, "e2e", "skipped")]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 801, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 901, state: "failed" });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "skipped", who: "agent", reason: expect.stringContaining("整条流水线被跳过") })]);
  });

  it("被排除作业（gix-gate / allow_failure）也解释不了 skipped 流水线", async () => {
    const head = sha("2");
    await setup(802, head);
    gl().seedPipeline(GL, plOf(902, head, "skipped"), [job(90201, 902, head, "unit", "skipped"), { ...job(90202, 902, head, "gix-gate", "skipped") }, { ...job(90203, 902, head, "perf", "skipped"), allow_failure: true }]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 802, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "skipped", who: "agent" })]);
  });
});

describe("G2：合并结果流水线要确认属于该 MR", () => {
  it("审核反例：head_pipeline 是旧 push 流水线（ref 是分支名），其提交的父提交只有当前头 → 不选它，按当前头上的红流水线判", async () => {
    const A = sha("a");
    const X = sha("b");
    await setup(803, A);
    gl().seedPipeline(GL, plOf(903, X, "success"), [job(90301, 903, X, "unit", "success")]);
    gl().seedPipeline(GL, plOf(904, A, "failed"), [job(90401, 904, A, "unit", "failed")]);
    gl().seedCommit(GL, { id: X, parent_ids: [A] });
    gl().seedMr(GL, { iid: 803, sha: A, head_pipeline: plOf(903, X, "success") });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 803, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 904, via: "sha", state: "failed", head_pipeline_skipped: expect.stringContaining("不是 MR !803 的合并引用") });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "failed" })]);
  });

  it("合并结果流水线 ref 是别的 MR 的合并引用 → 不用", async () => {
    const A = sha("c");
    const M = sha("d");
    await setup(804, A);
    gl().seedPipeline(GL, plOf(905, A, "failed"), [job(90501, 905, A, "unit", "failed")]);
    gl().seedPipeline(GL, plOf(906, M, "success", { source: "merge_request_event", ref: "refs/merge-requests/999/merge" }), [job(90601, 906, M, "unit", "success")]);
    gl().seedCommit(GL, { id: M, parent_ids: [sha("e"), A] });
    gl().seedMr(GL, { iid: 804, sha: A, head_pipeline: plOf(906, M, "success", { source: "merge_request_event", ref: "refs/merge-requests/999/merge" }) });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 804, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 905, via: "sha" });
    expect(g.data.result).toBe("fail");
  });

  it("head_pipeline 没带 ref：不在列表里 → 不用；在列表里但列表项也没 ref → 不用（r5 G2）；列表项 ref 是合并引用且父提交含头提交 → 用（合并结果）", async () => {
    const A = sha("6");
    const M = sha("7");
    await setup(805, A);
    gl().seedPipeline(GL, plOf(907, A, "success"), [job(90701, 907, A, "unit", "success")]);
    gl().seedPipeline(GL, plOf(908, M, "failed", { source: "merge_request_event", ref: "" }), [job(90801, 908, M, "unit", "failed")]);
    gl().seedCommit(GL, { id: M, parent_ids: [sha("e"), A] });
    gl().seedMr(GL, { iid: 805, sha: A, head_pipeline: plOf(908, M, "failed", { source: "merge_request_event", ref: "" }) });
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 805, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 907, via: "sha", head_pipeline_skipped: expect.stringContaining("不在 MR !805 的流水线列表里") });
    expect(g.data.result).toBe("pass");
    expect(gl().calls.some((c) => c.method === "listMrPipelines" && c.args[1] === 805)).toBe(true);
    // r5 G2：挂进 MR 流水线列表、但列表项也没带 ref → 没有归属证明，仍不用
    gl().seedMrPipelines(GL, 805, [908]);
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 805, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 907, via: "sha", head_pipeline_skipped: expect.stringContaining("列表里的这一项也没带 ref") });
    expect(g.data.result).toBe("pass");
    // 列表项带合并引用（head_pipeline 对象本身仍没 ref）→ 用
    gl().p(GL).pipelines.find((p) => p.id === 908)!.ref = "refs/merge-requests/805/merge";
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 805, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 908, via: "head_pipeline", pipeline_sha: M, state: "failed" });
    expect(g.data.result).toBe("fail");
  });

  it("显式给旧 push 流水线的 pipeline_id（父提交是头提交但 ref 是分支）→ 不当合并结果，源头记它自己的 sha", async () => {
    const A = sha("8");
    const X = sha("9");
    const S = await setup(806, A, { unit: true });
    gl().seedPipeline(GL, plOf(909, X, "success"), [job(90901, 909, X, "test", "success")]);
    gl().seedArtifact(GL, 90901, "reports/junit.xml", junit("pass"));
    gl().seedCommit(GL, { id: X, parent_ids: [A] });
    tick();
    await call(env, "evidence_fetch", { project: P, task: "#806", source: "ci", check: "C1", pipeline_id: 909 }, agent(S));
    expect(await ciRows(806)).toEqual([expect.objectContaining({ commit_sha: X, tested_sha: X })]);
  });
});

describe("H2：门判 CI 证据要对上本次选中流水线的受测 SHA", () => {
  it("目标分支推进：合并结果从 M1 变 M2（M2 跳过了测试作业）→ M1 上的绿证据不算，单测项不过", async () => {
    const A = sha("ab");
    const M1 = sha("ac");
    const M2 = sha("ad");
    const ref = "refs/merge-requests/807/merge";
    await setup(807, A, { unit: true });
    gl().seedPipeline(GL, plOf(910, M1, "success", { source: "merge_request_event", ref }), [{ ...job(91001, 910, M1, "test", "success"), finished_at: "2026-11-18T00:05:00Z" }]);
    gl().seedArtifact(GL, 91001, "reports/junit.xml", junit("pass"));
    gl().seedCommit(GL, { id: M1, parent_ids: [sha("e"), A] });
    gl().seedMr(GL, { iid: 807, sha: A, head_pipeline: plOf(910, M1, "success", { source: "merge_request_event", ref }) });
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 807 });
    expect(g.data.result).toBe("pass");
    expect(await ciRows(807)).toEqual([expect.objectContaining({ outcome: "pass", commit_sha: A, tested_sha: M1 })]);

    // 目标分支推进：同一源头 A，新的合并结果 M2；M2 的流水线跳过了测试作业
    gl().seedPipeline(GL, plOf(911, M2, "success", { source: "merge_request_event", ref }), [job(91101, 911, M2, "test", "skipped"), job(91102, 911, M2, "lint", "success")]);
    gl().seedCommit(GL, { id: M2, parent_ids: [sha("f"), A] });
    gl().seedMr(GL, { iid: 807, sha: A, head_pipeline: plOf(911, M2, "success", { source: "merge_request_event", ref }) });
    // 不取证：M1 证据不算 → 缺证据
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 807, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 911, pipeline_sha: M2, state: "success" });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "missing", reason: expect.stringContaining(M2.slice(0, 8)) })]);
    // 自动取证：按同一条 M2 流水线取（测试作业被跳过 → 不是通过），仍不过
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 807 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1" })]);
    expect(g.data.missing[0].state).not.toBe("pass");
    expect((await ciRows(807)).at(-1)).toMatchObject({ commit_sha: A, tested_sha: M2, job_ref: "ci:pipeline/911/job/91101" });
  });
});

describe("I6：自动取证只复用已完成的记录", () => {
  it("先运行中判门（写 incomplete）→ 作业通过后重判 → 自动取到 pass 证据、门绿", async () => {
    const A = sha("ba");
    await setup(808, A, { unit: true });
    gl().seedPipeline(GL, plOf(912, A, "running"), [job(91201, 912, A, "test", "running")]);
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 808 });
    expect(g.data.result).toBe("fail");
    expect(await ciRows(808)).toEqual([expect.objectContaining({ outcome: "incomplete", job_status: "running", job_ref: "ci:pipeline/912/job/91201" })]);

    // 作业通过、流水线成功
    gl().p(GL).pipelines.find((p) => p.id === 912)!.status = "success";
    gl().p(GL).jobs.get(91201)!.status = "success";
    gl().seedArtifact(GL, 91201, "reports/junit.xml", junit("pass"));
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 808 });
    expect(g.data.auto_fetch_errors).toEqual([]);
    expect(g.data.result).toBe("pass");
    const rows = await ciRows(808);
    expect(rows.at(-1)).toMatchObject({ outcome: "pass", job_status: "success", job_ref: "ci:pipeline/912/job/91201" });
    // 已完成的记录复用：再判不再重复取
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 808 });
    expect(g.data.result).toBe("pass");
    expect(await ciRows(808)).toHaveLength(rows.length);
  });

  it("round_report 的 CI 证据位置：作业在跑时写的 incomplete 不挡去重，作业跑完后汇报 / 判门会重取", async () => {
    const A = sha("bb");
    const S = await setup(809, A, { unit: true });
    gl().seedPipeline(GL, plOf(913, A, "running"), [job(91301, 913, A, "test", "running")]);
    tick();
    await call(env, "task_claim", { task: `${P}#809`, sessionId: S }, agent(S));
    await call(env, "round_report", { task: `${P}#809`, sessionId: S, done: "推了", mr_iid: 809, head_sha: A, evidence: ["ci:job/91301"] }, agent(S));
    expect((await ciRows(809)).map((r) => r.outcome)).toContain("incomplete");
    gl().p(GL).pipelines.find((p) => p.id === 913)!.status = "success";
    gl().p(GL).jobs.get(91301)!.status = "success";
    gl().seedArtifact(GL, 91301, "reports/junit.xml", junit("pass"));
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 809 });
    expect(g.data.result).toBe("pass");
    // 汇报里的 ci:job/91301 与门自己按流水线取的是同一作业：作业跑完后只多出完成的记录，之后不再重复
    const n = (await ciRows(809)).length;
    tick();
    await call(env, "gate_check", { project: P, mr_iid: 809 });
    expect(await ciRows(809)).toHaveLength(n);
    expect((await ciRows(809)).filter((r) => r.outcome === "pass").length).toBeGreaterThan(0);
  });
});
