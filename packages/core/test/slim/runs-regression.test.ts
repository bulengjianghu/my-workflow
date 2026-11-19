import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { headRunOf, mentionsCheck, regressionOf, type RunRec } from "../../src/modules/task/runs.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * 原型定稿验收项（codex）：检查结果按「提交 + 运行 + 检查项」绑到实际运行记录；当前头提交没结果写运行中 / 尚无验证记录，
 * 旧记录保留自己的提交号和真实结果（失败之后推新提交，不把失败说成通过）；回归（以前通过或审核时修过、当前提交失败）贯穿到 brief。
 */

const run = (commit: string | null, outcome: RunRec["outcome"], at: string, id = `${commit}-${outcome}`): RunRec => ({ evidence_id: id, commit, run: "流水线 #1", outcome, at, source: "ci" });

describe("纯函数", () => {
  it("当前提交有记录按记录；没有 → 在跑说 running，否则 none（不拿旧提交顶替）", () => {
    const rs = [run("b", "fail", "2"), run("a", "pass", "1")];
    expect(headRunOf(rs, "b", false)).toMatchObject({ status: "fail", commit: "b", evidence_id: "b-fail" });
    expect(headRunOf(rs, "c", false)).toMatchObject({ status: "none", commit: "c", evidence_id: null });
    expect(headRunOf(rs, "c", true)).toMatchObject({ status: "running", commit: "c" });
  });
  it("回归：当前失败 + 以前别的提交通过过 / 审核修过；当前没结果不算回归", () => {
    const c = { code: "C3", name: "并入后任务页看得到追加范围" };
    const rs = [run("b", "fail", "2"), run("a", "pass", "1")];
    expect(regressionOf(c, rs, headRunOf(rs, "b", false), [])).toMatchObject({ passed_commit: "a", head: "b", fail_evidence: "b-fail", fixed: null });
    const f = [{ id: "f1", text: "C3 并入后看不到范围", conclusion: "fixed", conclusion_detail: null, fix_commit: "3c1d9e4" }];
    expect(regressionOf(c, [run("b", "fail", "2")], headRunOf([run("b", "fail", "2")], "b", false), f)).toMatchObject({ passed_commit: null, fixed: { finding: "f1", commit: "3c1d9e4" } });
    expect(regressionOf(c, rs, headRunOf(rs, "c", false), f)).toBeNull();
    expect(regressionOf(c, [run("b", "fail", "1")], headRunOf([run("b", "fail", "1")], "b", false), [])).toBeNull();
    expect(mentionsCheck("见 C31", "C3")).toBe(false);
    expect(mentionsCheck("C3：x", "C3")).toBe(true);
  });
});

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("runs_regression");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

describe("任务视图：按头提交绑运行记录、回归进 brief", () => {
  const S = "sess-rr";
  const iid = 801;
  const report = async (head: string) => {
    env.deps.ports.gitlab.seedMr(GL, { iid, sha: head });
    await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S)).catch(() => null);
    await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "改", mr_iid: iid, head_sha: head }, agent(S));
  };
  const ev = (outcome: string) => (void (env.clock.now = new Date(env.clock.now.getTime() + 60000)), call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome }, HUMAN));
  const c1 = async () => {
    const v = (await call(env, "task_get", { project: P, task: `#${iid}`, detail: "full" }, HUMAN)).data;
    return { v, c: [...v.checks.rule, ...v.checks.agent].find((x: { code: string }) => x.code === "C1") };
  };
  beforeAll(async () => {
    seedIssue(env, iid, { title: "回归", path: GL });
    await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
    await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "并入后任务页看得到追加范围", category: "manual", criteria: { text: "看得到" } }] }, agent(S));
    env.deps.ports.gitlab.seedMrChanges(GL, iid, ["src/a.ts"]);
    await report(sha("1"));
  });

  it("头提交 1 通过 → head_run pass；推了提交 2 → 当前提交尚无验证记录，旧记录保留提交 1 的真实结果", async () => {
    await ev("pass");
    expect((await c1()).c.head_run).toMatchObject({ status: "pass", commit: sha("1") });
    await report(sha("2"));
    const { c } = await c1();
    expect(c.head_run).toMatchObject({ status: "none", commit: sha("2"), evidence_id: null });
    expect(c.runs[0]).toMatchObject({ commit: sha("1"), outcome: "pass", run: "人工" });
  });

  it("提交 2 失败 → 回归（提交 1 通过过）；审核修过的意见提到 C1 → 回归带上「修过」", async () => {
    await ev("fail");
    let { v, c } = await c1();
    expect(c.head_run).toMatchObject({ status: "fail", commit: sha("2") });
    expect(c.regression).toMatchObject({ check: "C1", passed_commit: sha("1"), head: sha("2"), fixed: null });
    expect(v.brief.regressions).toEqual([expect.objectContaining({ check: "C1", name: "并入后任务页看得到追加范围" })]);
    const t = (await env.db.query("select task_id from task_mr where mr_iid = $1", [iid])).rows[0].task_id;
    await env.db.query("insert into review_finding(task_id, text, by_kind, by, conclusion, fix_commit, concluded_at) values ($1, 'C1 并入后看不到追加范围', 'human', 'human:qk', 'fixed', $2, now())", [t, sha("f")]);
    ({ v, c } = await c1());
    expect(c.regression.fixed).toMatchObject({ commit: sha("f") });
  });

  it("失败之后推了提交 3：当前提交尚无验证记录；提交 2 的记录仍是「未通过」，不会说成通过；不再算回归", async () => {
    await report(sha("3"));
    const { v, c } = await c1();
    expect(c.head_run).toMatchObject({ status: "none", commit: sha("3") });
    expect(c.runs[0]).toMatchObject({ commit: sha("2"), outcome: "fail" });
    expect(c.regression).toBeNull();
    expect(v.brief.regressions).toEqual([]);
  });
});
