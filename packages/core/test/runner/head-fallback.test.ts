import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { checkRun } from "../../src/modules/runner/index.ts";
import { checkStatus } from "../../src/modules/verdict/index.ts";
import { gateCheckTool } from "../../src/modules/gate/index.ts";
import { taskGet } from "../../src/modules/task/index.ts";
import type { Actor } from "../../src/domain/actor.ts";
import { GL_PATH, seedTask, sha } from "../w2/seed.ts";

/** R-D12：GitLab 不通（假 GitLab 模拟 Cloudflare 403）时 runner 与合入门退回 GIX 记录的头提交，来源记进证据 / 门判。 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("head_fallback");
});
afterAll(async () => env.cleanup());
afterEach(() => {
  env.deps.ports.gitlab.failures.clear();
  env.deps.ports.runner.reset();
});

const agent: Actor = { kind: "agent", id: "sess-fb" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (def: any, input: unknown, actor: Actor = agent): Promise<any> => {
  const r = await invokeTool(def, env.ctx(actor), input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const callRaw = (def: any, input: unknown, actor: Actor = agent) => invokeTool(def, env.ctx(actor), input);

const REPO = "/repo/h5player";
const CF = "被 Cloudflare 拦截（403，环境异常）：切到内网 / 公司出口后再取";
const GITLAB_DOWN = ["getMr", "getMrChanges", "getMrDiffStat", "setCommitStatus", "addMrNote", "updateMrNote", "listMrNotes", "getIssue", "addIssueNote", "updateIssueNote", "listPipelines", "listPipelineJobs", "getJob", "getFileMeta"];
const gitlabDown = () => GITLAB_DOWN.forEach((m) => env.deps.ports.gitlab.failures.set(m, CF));
let tick = 0;
const later = () => (env.clock.now = new Date(Date.parse("2026-11-16T09:00:00.000Z") + ++tick * 60_000));

async function setup(task: string, mrIid: number, o: { reported?: string | null; local?: string[] } = {}) {
  const s = await seedTask(env, { task, mrIid, checks: [{ code: "C1", category: "unit", criteria: { text: "单测", run: { commands: ["npm test"] } } }] });
  await env.db.query(`update project set local_repo_path = $2 where id = $1`, [s.projectId, REPO]);
  if (o.reported !== null) await env.db.query(`update task_mr set head_sha = $3, state = 'opened' where project_id = $1 and mr_iid = $2`, [s.projectId, mrIid, o.reported ?? sha("1")]);
  for (const c of o.local ?? [o.reported ?? sha("1")]) if (c) env.deps.ports.gitLocal.repo(REPO).refs.set(c, c);
  return s;
}

describe("runner：GitLab 不通时退回 GIX 记录的头提交", () => {
  it("没有门判记录 → 用 round_report 登记的头提交；证据与执行记下来源和原因", async () => {
    await setup("B-301", 701, { reported: sha("1") });
    gitlabDown();
    later();
    const r = await call(checkRun, { project: "h5player", task: "B-301", check: "C1", wait_seconds: 30 });
    expect(r.data).toMatchObject({ status: "done", outcome: "pass", commit: sha("1") });
    expect(r.data.head_source).toMatchObject({ source: "gix_record", record: "task_mr", reason: CF, local_present: true });
    expect(env.deps.ports.runner.calls[0]!.commit).toBe(sha("1"));
    const ev = (await env.db.query(`select facts, commit_sha from evidence where id = $1`, [r.data.evidence_id])).rows[0];
    expect(ev.commit_sha).toBe(sha("1"));
    expect(ev.facts.head_source).toMatchObject({ source: "gix_record", record: "task_mr" });
    expect(ev.facts.summary).toMatch(/头提交未经 GitLab 实时核对/);
    // GitLab 不通时 check_status 也不卡死（用登记的头提交）
    const st = await call(checkStatus, { project: "h5player", task: "B-301", check: "C1" });
    expect(st.data.checks[0]).toMatchObject({ state: "pass", subject_ref: sha("1") });
    const tl = (await call(taskGet, { project: "h5player", task: "B-301", detail: "full" })).data.process.timeline as Array<{ kind: string; text: string; head_unverified?: boolean }>;
    // D3：时间线不再每条拼「头提交未经 GitLab 实时核对」，改为标记（门那里说一次）
    expect(tl.find((x) => x.kind === "runner_run")!.head_unverified).toBe(true);
  });

  it("有从 GitLab 实时核对过的门判 → 优先用它（登记的头提交不同时一并记下）", async () => {
    await setup("B-302", 702, { reported: sha("3"), local: [sha("2"), sha("3")] });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 702, sha: sha("2"), source_branch: "fix/302" });
    later();
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 702, auto_fetch: false });
    expect(g.data.head_source).toBeNull();
    gitlabDown();
    later();
    const r = await call(checkRun, { project: "h5player", task: "B-302", check: "C1", wait_seconds: 30 });
    expect(r.data.commit).toBe(sha("2"));
    expect(r.data.head_source).toMatchObject({ source: "gix_record", record: "gate_decision", other_record: { record: "task_mr", sha: sha("3") } });
  });

  it("回退的提交本机仓库里没有 → 环境异常；GIX 也没记头提交 → port_error；GitLab 明说没有这个 MR → 不回退；调用方不能传提交号", async () => {
    await setup("B-303", 703, { reported: sha("4"), local: [] });
    gitlabDown();
    expect(await callRaw(checkRun, { project: "h5player", task: "B-303", check: "C1" })).toMatchObject({ ok: false, code: "env_error" });
    await setup("B-304", 704, { reported: null });
    expect(await callRaw(checkRun, { project: "h5player", task: "B-304", check: "C1" })).toMatchObject({ ok: false, code: "port_error" });
    env.deps.ports.gitlab.failures.clear();
    await setup("B-305", 705, { reported: sha("5") }); // GitLab 通、MR 不存在
    expect(await callRaw(checkRun, { project: "h5player", task: "B-305", check: "C1" })).toMatchObject({ ok: false, code: "not_found" });
    for (const extra of [{ commit: sha("5") }, { head_sha: sha("5") }])
      expect(await callRaw(checkRun, { project: "h5player", task: "B-305", check: "C1", ...extra })).toMatchObject({ ok: false, code: "bad_input" });
    expect(env.deps.ports.runner.calls).toHaveLength(0);
  });
});

describe("合入门：GitLab 不通时按回退的头提交判定", () => {
  it("判定照常、改动文件改用本机 git diff；门判标明未经 GitLab 实时核对；流水线取不到 → 缺项 pipeline（who=gix）；回写 GitLab 失败照报不改判定；审阅页看得到", async () => {
    await setup("B-306", 706, { reported: sha("6") });
    env.deps.ports.gitLocal.repo(REPO).changed.set(`origin/main..${sha("6")}`, ["src/a.ts"]);
    gitlabDown();
    later();
    const r = await call(checkRun, { project: "h5player", task: "B-306", check: "C1", wait_seconds: 30 });
    expect(r.data.outcome).toBe("pass");
    later();
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 706, auto_fetch: false });
    expect(g.data).toMatchObject({ head_sha: sha("6"), head_source: { source: "gix_record", record: "task_mr", changes_from: "local" } });
    expect(g.data.head_note).toMatch(/头提交未经 GitLab 实时核对/);
    expect(g.data.missing.filter((m: { kind: string }) => m.kind === "env")).toEqual([]);
    // 精简改造 D1：GitLab 不通读不到 MR 流水线 → 只缺这一项，归 GIX / 环境
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix" })]);
    expect(g.data.result).toBe("fail");
    expect(g.next.text).toMatch(/^【头提交未经 GitLab 实时核对/);
    expect(g.data.gitlab.status.ok).toBe(false);
    const row = (await env.db.query(`select head_source from gate_decision where id = $1`, [g.data.gate_decision_id])).rows[0];
    expect(row.head_source).toMatchObject({ source: "gix_record", reason: CF });

    const v = (await call(taskGet, { project: "h5player", task: "B-306", detail: "full" })).data;
    expect(v.gate.head_note).toMatch(/头提交未经 GitLab 实时核对/);
    expect(v.attention.some((a: { kind: string }) => a.kind === "head_unverified")).toBe(true);
    expect((v.process.timeline as Array<{ kind: string; head_unverified?: boolean }>).filter((x) => x.kind === "gate").at(-1)!.head_unverified).toBe(true);

    // 回退判过的门判不算「GitLab 核对过」：之后再回退仍用 task_mr，不用它
    await env.db.query(`update task_mr set head_sha = $1 where mr_iid = 706 and task_id = (select id from task where code = 'B-306')`, [sha("7")]);
    env.deps.ports.gitLocal.repo(REPO).refs.set(sha("7"), sha("7"));
    later();
    const r2 = await call(checkRun, { project: "h5player", task: "B-306", check: "C1", wait_seconds: 30 });
    expect(r2.data.head_source.record).toBe("task_mr");
    expect(r2.data.commit).toBe(sha("7"));
  });
});

describe("Codex 审核 r2 G3：只有读 MR 失败、其他 GitLab 接口恢复了，也不按回退的旧头提交读流水线", () => {
  it("头提交来自回退记录 → 缺项 pipeline env_error（who=gix），不调 listPipelines；能实时读 MR 后按真头提交判", async () => {
    await setup("B-308", 708, { reported: sha("8") });
    const gl = env.deps.ports.gitlab;
    gl.seedMr(GL_PATH, { iid: 708, sha: sha("8") });
    gl.seedMrChanges(GL_PATH, 708, ["src/a.ts"]);
    gl.seedPipeline(GL_PATH, { id: 7081, sha: sha("8"), ref: "feat", status: "success", web_url: "", created_at: "", source: "push" }, [
      { id: 708100, name: "unit", stage: "test", status: "success", pipeline_id: 7081, sha: sha("8"), web_url: "", finished_at: null },
    ]);
    gl.failures.set("getMr", CF);
    later();
    const before = gl.calls.filter((c) => c.method === "listPipelines").length;
    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 708, auto_fetch: false });
    expect(g.data.head_source).toMatchObject({ source: "gix_record" });
    expect(g.data.missing).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix", reason: expect.stringContaining("实时核对") })]));
    expect(g.data.result).toBe("fail");
    expect(gl.calls.filter((c) => c.method === "listPipelines").length).toBe(before);
    expect(g.data.pipeline).toMatchObject({ state: "unknown", pipeline_id: null, via: null });

    gl.failures.clear();
    later();
    const g2 = await call(gateCheckTool, { project: "h5player", mr_iid: 708, auto_fetch: false });
    expect(g2.data.head_source).toBeNull();
    expect(g2.data.missing.filter((m: { kind: string }) => m.kind === "pipeline")).toEqual([]);
    expect(g2.data.pipeline).toMatchObject({ pipeline_id: 7081, via: "sha", state: "success" });
  });
});
