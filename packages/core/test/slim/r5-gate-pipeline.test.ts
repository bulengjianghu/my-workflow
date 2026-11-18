import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import type { GlBridge, GlJob, GlPipeline } from "../../src/ports/index.ts";
import { gateStatusMarker, publishGate, statusDescription, STATUS_DESCRIPTION_MAX } from "../../src/modules/gate/gitlab.ts";
import { ciEvidencePipelineId, judgeCheck } from "../../src/modules/verdict/service.ts";
import { listChecks } from "../../src/modules/evidence/repo.ts";
import { getProject } from "../../src/repo/project.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { junit, sha, TEST_FILE, TEST_REF } from "../w2/seed.ts";

/**
 * Codex 审核第 5 轮（合入门 / 流水线 / CI）：
 * G2 head_pipeline 与 MR 流水线列表项都没 ref → 没有归属证明，不认作合并结果；
 * H2 门判的 CI 证据还要来自本次所选流水线（重跑 = 新流水线 id、受测 SHA 不变）；
 * I2 同毫秒落库的两条门判 created_at 也严格递增，发布顺序反转时旧绿不覆盖新红；
 * J1 gix/gate 描述带身份标记，deploy/ci/gix-gate.mjs 只认这次作业的；
 * J2 下游流水线按流水线分类，整条 skipped 不放行。
 */

const GL = "web/media-platform";
const P = "media-platform";
const CI_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../deploy/ci/gix-gate.mjs");
type CiLib = {
  parseGateMarker: (d: string) => { mr: number; pipeline: number | null; tested: string | null } | null;
  markerMismatch: (d: string, job: { mrIid: string; pipelineId: string; commitSha: string }) => string | null;
};

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("slim_r5_gate_pipeline");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, head: string, o: { unit?: boolean } = {}) {
  const S = `sess-r5-${iid}`;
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
const bridge = (id: number, pipelineId: number, name: string, status: string, down: { id: number; status: string } | null): GlBridge => ({
  id,
  name,
  stage: "downstream",
  status,
  pipeline_id: pipelineId,
  sha: "",
  web_url: "",
  finished_at: null,
  allow_failure: false,
  downstream_pipeline: down ? { ...down, web_url: `https://gitlab.fake/p/${down.id}` } : null,
});

describe("G2：head_pipeline 与 MR 流水线列表项都没 ref → 不认作合并结果", () => {
  it("审核反例：旧普通流水线（两边都没 ref、在 MR 流水线列表里、父提交恰是当前头、绿）不覆盖当前头上的红流水线", async () => {
    const A = sha("1a");
    const X = sha("1b");
    await setup(1101, A);
    gl().seedPipeline(GL, plOf(951, X, "success", { ref: "" }), [job(95101, 951, X, "unit", "success")]);
    gl().seedPipeline(GL, plOf(952, A, "failed"), [job(95201, 952, A, "unit", "failed")]);
    gl().seedCommit(GL, { id: X, parent_ids: [A] });
    gl().seedMrPipelines(GL, 1101, [951]);
    gl().seedMr(GL, { iid: 1101, sha: A, head_pipeline: plOf(951, X, "success", { ref: "" }) });
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 1101, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 952, via: "sha", state: "failed", head_pipeline_skipped: expect.stringContaining("证明不了是该 MR 的合并结果流水线") });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "failed" })]);
  });
});

describe("H2：CI 证据还要来自本次所选流水线", () => {
  it("重跑得到新流水线（受测 SHA 不变）、新流水线跳过测试作业 → 旧流水线的绿证据不算", async () => {
    const A = sha("2a");
    await setup(1102, A, { unit: true });
    gl().seedPipeline(GL, plOf(953, A, "success"), [{ ...job(95301, 953, A, "test", "success"), finished_at: "2026-11-18T00:05:00Z" }]);
    gl().seedArtifact(GL, 95301, "reports/junit.xml", junit("pass"));
    tick();
    let g = await call(env, "gate_check", { project: P, mr_iid: 1102 });
    expect(g.data.result).toBe("pass");

    // 重跑：同一受测 SHA A 上的新流水线 954，测试作业被跳过
    gl().seedPipeline(GL, plOf(954, A, "success"), [job(95401, 954, A, "test", "skipped"), job(95402, 954, A, "lint", "success")]);
    tick();
    g = await call(env, "gate_check", { project: P, mr_iid: 1102, auto_fetch: false });
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 954, pipeline_sha: A, state: "success" });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "missing", reason: expect.stringMatching(/流水线 #953.*不是本次门判选中的流水线 #954/) })]);

    // 直接调 judgeCheck（task 视图按最近有效门判的 pipeline_sha / pipeline_id 这样调）：字段名 ciTestedSha / ciPipelineId
    const [c] = (await listChecks(env.db, (await env.db.query(`select id from task where issue_iid = 1102`)).rows[0].id)).filter((x) => x.category === "unit");
    expect((await judgeCheck(env.db, c!, { headSha: A, packageFp: null, ciTestedSha: A, ciPipelineId: 953 })).state).toBe("pass");
    expect((await judgeCheck(env.db, c!, { headSha: A, packageFp: null, ciTestedSha: A, ciPipelineId: 954 })).state).toBe("missing");
    expect((await judgeCheck(env.db, c!, { headSha: A, packageFp: null, ciTestedSha: A, ciPipelineId: null })).state).toBe("missing");
    expect((await judgeCheck(env.db, c!, { headSha: A, packageFp: null })).state).toBe("pass");
  });

  it("证据的流水线 id：facts.pipeline_id 优先，没有时解析 job_ref", () => {
    expect(ciEvidencePipelineId({ facts: { pipeline_id: 12 }, job_ref: "ci:pipeline/99/job/1" })).toBe(12);
    expect(ciEvidencePipelineId({ facts: {}, job_ref: "ci:pipeline/99/job/1" })).toBe(99);
    expect(ciEvidencePipelineId({ facts: {}, job_ref: "ci:pipeline/77" })).toBe(77);
    expect(ciEvidencePipelineId({ facts: {}, job_ref: "ci:job/5" })).toBeNull();
    expect(ciEvidencePipelineId({ facts: null, job_ref: null })).toBeNull();
  });
});

describe("I2：同毫秒落库的门判也严格有先后", () => {
  it("两条同毫秒（时钟不动）落库：后一条 created_at 严格更大；按反序发布时旧绿被跳过，GitLab 上留新红", async () => {
    const head = sha("3a");
    await setup(1103, head);
    gl().seedPipeline(GL, plOf(955, head, "success"), [job(95501, 955, head, "unit", "success")]);
    tick();
    const g1 = await call(env, "gate_check", { project: P, mr_iid: 1103, auto_fetch: false });
    expect(g1.data.result).toBe("pass");
    // 时钟不动：流水线变红再判
    gl().seedPipeline(GL, plOf(956, head, "failed"), [job(95601, 956, head, "unit", "failed")]);
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 1103, auto_fetch: false });
    expect(g2.data.result).toBe("fail");
    const rows = (await env.db.query(`select id, created_at from gate_decision where mr_iid = 1103 and head_sha = $1 order by created_at`, [head])).rows;
    expect(rows.map((r) => r.id)).toEqual([g1.data.gate_decision_id, g2.data.gate_decision_id]);
    expect(new Date(rows[0].created_at).getTime()).toBe(env.clock.now.getTime());
    expect(new Date(rows[1].created_at).getTime()).toBe(env.clock.now.getTime() + 1);
    expect(gl().statusesOf(GL, head)).toEqual([expect.objectContaining({ state: "failed" })]);

    // 发布顺序反转：旧绿判（g1）晚于新红判（g2）再发布 → 拿锁时就发现被取代，什么都不写
    const project = await getProject(env.db, P);
    const sync = await publishGate(env.deps, project, { taskId: "x", decisionId: g1.data.gate_decision_id, mrIid: 1103, head, pass: true, version: "x", missing: [], url: "http://x" });
    expect(sync.superseded).toEqual({ by: g2.data.gate_decision_id, at: "before_status" });
    expect(gl().statusesOf(GL, head)).toEqual([expect.objectContaining({ state: "failed" })]);
    // 反过来，新红判再发布不被取代
    const sync2 = await publishGate(env.deps, project, { taskId: "x", decisionId: g2.data.gate_decision_id, mrIid: 1103, head, pass: false, version: "x", missing: [{ kind: "pipeline", ref: "p", reason: "r" }], url: "http://x" });
    expect(sync2.superseded).toBeUndefined();
  });
});

describe("J1：gix/gate 描述带门判身份标记，CI 脚本只认这次作业的", () => {
  it("门判写的状态描述末尾是 [gix mr=… pipeline=所选流水线 tested=受测 SHA 前 12 位]，gix-gate.mjs 解析后只与同 MR、同流水线、同受测提交的作业匹配", async () => {
    const A = sha("4a");
    await setup(1104, A);
    gl().seedPipeline(GL, plOf(957, A, "success"), [job(95701, 957, A, "unit", "success")]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 1104, auto_fetch: false });
    expect(g.data.result).toBe("pass");
    const [st] = gl().statusesOf(GL, A);
    expect(st).toMatchObject({ name: "gix/gate", state: "success" });
    expect(st!.description).toMatch(/^GIX 门：通过/);
    expect(st!.description!.endsWith(` [gix mr=1104 pipeline=957 tested=${A.slice(0, 12)}]`)).toBe(true);

    const lib = (await import(pathToFileURL(CI_SCRIPT).href)) as CiLib;
    expect(lib.parseGateMarker(st!.description!)).toEqual({ mr: 1104, pipeline: 957, tested: A.slice(0, 12) });
    expect(lib.markerMismatch(st!.description!, { mrIid: "1104", pipelineId: "957", commitSha: A })).toBeNull();
    expect(lib.markerMismatch(st!.description!, { mrIid: "1104", pipelineId: "958", commitSha: A })).toMatch(/不是本流水线 #958/);
    expect(lib.markerMismatch(st!.description!, { mrIid: "1105", pipelineId: "957", commitSha: A })).toMatch(/不是本 MR !1105/);
    expect(lib.markerMismatch(st!.description!, { mrIid: "1104", pipelineId: "957", commitSha: sha("4b") })).toMatch(/受测提交/);
    // 没选出流水线时写 "-"：CI 不认
    const none = statusDescription(true, [], "v", { mrIid: 1104, pipelineId: null, testedSha: null });
    expect(none.endsWith("[gix mr=1104 pipeline=- tested=-]")).toBe(true);
    expect(lib.markerMismatch(none, { mrIid: "1104", pipelineId: "957", commitSha: A })).toMatch(/没选出流水线/);
  });

  it("缺项很多时描述不超过 255 字符，人可读文字被截、标记完整可解析", async () => {
    const ident = { mrIid: 123456, pipelineId: 987654321, testedSha: sha("4c") };
    const missing = Array.from({ length: 40 }, (_, k) => ({ kind: "check", ref: `C${k}-很长很长的检查项名字`, reason: "r" }));
    const d = statusDescription(false, missing, "v", ident);
    expect(d.length).toBeLessThanOrEqual(STATUS_DESCRIPTION_MAX);
    expect(d.endsWith(gateStatusMarker(ident))).toBe(true);
    expect(d).toContain("…");
    const lib = (await import(pathToFileURL(CI_SCRIPT).href)) as CiLib;
    expect(lib.parseGateMarker(d)).toEqual({ mr: 123456, pipeline: 987654321, tested: sha("4c").slice(0, 12) });
  });
});

describe("J2：下游流水线按流水线分类", () => {
  it("触发作业 success、下游流水线整条 skipped → 不放行（pipeline 缺项 skipped / agent）", async () => {
    const A = sha("5a");
    await setup(1106, A);
    gl().seedPipeline(GL, plOf(958, A, "success"), [job(95801, 958, A, "unit", "success")]);
    gl().seedBridges(GL, 958, [bridge(95802, 958, "deploy-check", "success", { id: 9590, status: "skipped" })]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 1106, auto_fetch: false });
    expect(g.data.result).toBe("fail");
    expect(g.data.pipeline).toMatchObject({ pipeline_id: 958, state: "failed", failed_jobs: ["deploy-check（下游流水线 #9590）"] });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "skipped", who: "agent", reason: expect.stringContaining("下游流水线整条被跳过") })]);
    // 对照：下游流水线 success → 放行
    gl().seedBridges(GL, 958, [bridge(95802, 958, "deploy-check", "success", { id: 9590, status: "success" })]);
    tick();
    const g2 = await call(env, "gate_check", { project: P, mr_iid: 1106, auto_fetch: false });
    expect(g2.data.result).toBe("pass");
  });
});
