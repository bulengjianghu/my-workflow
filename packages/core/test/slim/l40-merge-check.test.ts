import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { mergeabilityFromGitlab } from "../../src/forge/mergeability.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * L-40：合入门判门时核对能不能干净合进目标分支。GitLab 项目读合入请求的冲突状态字段（假 GitLab），
 * 冲突 → 门不过、缺项写冲突文件、提示执行端先同步目标分支；目标分支前进后旧门判过期（任务视图 stale + target_moved）。
 * 本地托管（真 git merge-tree）见 server/test/gate-conflict.test.ts。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("l40_merge_check");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, head: string) {
  const S = `sess-l40-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看", category: "manual", criteria: { text: "看过" } }] }, agent(S));
  gl().seedMr(GL, { iid, sha: head });
  gl().seedMrChanges(GL, iid, ["src/a.ts"]);
  gl().seedPipeline(GL, { id: iid * 10, sha: head, ref: `branch-${iid}`, status: "success", web_url: "", created_at: "2026-11-18T00:00:00Z", source: "push" }, [
    { id: iid * 100, name: "unit", stage: "test", status: "success", pipeline_id: iid * 10, sha: head, web_url: "", finished_at: null },
  ]);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: iid, head_sha: head }, agent(S));
  await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
}
const judge = async (iid: number) => {
  tick();
  return call(env, "gate_check", { project: P, mr_iid: iid, auto_fetch: false });
};
const view = async (iid: number) => (await call(env, "task_get", { project: P, task: `#${iid}`, detail: "full" }, HUMAN)).data;

describe("GitLab 冲突状态字段 → MrMergeability", () => {
  it("has_conflicts / detailed_merge_status / merge_status 的组合", () => {
    const f = (x: object) => mergeabilityFromGitlab({ target_branch: "main", ...x }, { target_sha: "t", files: ["a"] });
    expect(f({ has_conflicts: false, detailed_merge_status: "mergeable" })).toMatchObject({ state: "clean", files: [] });
    expect(f({ has_conflicts: true, detailed_merge_status: "conflict" })).toMatchObject({ state: "conflict", files: ["a"], target_sha: "t" });
    expect(f({ has_conflicts: null, merge_status: "cannot_be_merged" })).toMatchObject({ state: "conflict" });
    // 目标分支刚动过：GitLab 在重算，has_conflicts 还是上一次的，不能当结论
    expect(f({ has_conflicts: false, detailed_merge_status: "checking" })).toMatchObject({ state: "checking" });
    expect(f({ has_conflicts: true, merge_status: "unchecked" })).toMatchObject({ state: "checking" });
    expect(f({})).toMatchObject({ state: "unknown" });
  });
});

describe("GitLab 项目：冲突挡门、目标分支前进后门判过期", () => {
  const head = sha("1");
  beforeAll(async () => {
    await setup(701, head);
    gl().seedBranch(GL, "main", sha("a"));
  });

  it("有冲突 → 门不过；缺项 kind=merge、写冲突文件、归智能体、提示先同步目标分支；门判记下目标分支头", async () => {
    gl().seedMergeFields(GL, 701, { has_conflicts: true, detailed_merge_status: "conflict", conflict_files: ["docs/决策.md"] });
    const g = await judge(701);
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([
      expect.objectContaining({ kind: "merge", state: "conflict", who: "agent", reason: expect.stringContaining("docs/决策.md"), hint: expect.stringContaining("先同步目标分支") }),
    ]);
    expect(g.data.merge_check).toMatchObject({ state: "conflict", target_branch: "main", target_sha: sha("a"), files: ["docs/决策.md"] });
    expect(g.next.text).toContain("和 main 冲突");
    const row = (await env.db.query("select merge_check from gate_decision where mr_iid = 701 order by created_at desc limit 1")).rows[0];
    expect(row.merge_check).toMatchObject({ state: "conflict", target_sha: sha("a") });
    const v = await view(701);
    expect(v.gate).toMatchObject({ state: "fail", merge_check: { state: "conflict", files: ["docs/决策.md"] }, target_moved: null });
  });

  it("GitLab 还在算（checking）→ 不放行，归 gix", async () => {
    gl().seedMergeFields(GL, 701, { has_conflicts: false, detailed_merge_status: "checking" });
    const g = await judge(701);
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "merge", state: "checking", who: "gix" })]);
  });

  it("取冲突状态出错 → 环境异常不放行，归 gix", async () => {
    gl().failures.set("getMrMergeability", "502 Bad Gateway");
    try {
      const g = await judge(701);
      expect(g.data.missing).toEqual([expect.objectContaining({ kind: "merge", state: "env_error", who: "gix", reason: expect.stringContaining("502") })]);
    } finally {
      gl().failures.delete("getMrMergeability");
    }
  });

  it("执行端同步后能干净合入 → 门绿；之后目标分支前进 → 任务视图标过期（stale + target_moved），next 要执行端同步再判", async () => {
    gl().seedMergeFields(GL, 701, { has_conflicts: false, detailed_merge_status: "mergeable" });
    const g = await judge(701);
    expect(g.data.result).toBe("pass");
    expect(g.data.merge_check).toMatchObject({ state: "clean", target_sha: sha("a") });
    expect((await view(701)).gate).toMatchObject({ state: "pass", target_moved: null });

    gl().seedBranch(GL, "main", sha("b"));
    const v = await view(701);
    expect(v.gate).toMatchObject({ state: "stale", target_moved: { branch: "main", from: sha("a"), to: sha("b") }, label: expect.stringContaining("main 在门判后前进了") });
    expect(v.attention).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "target_moved" })]));
    expect(v.next.text).toContain("先同步 main");

    // 重判：门判记下新的目标分支头，不再过期
    const g2 = await judge(701);
    expect(g2.data.merge_check).toMatchObject({ target_sha: sha("b") });
    expect((await view(701)).gate).toMatchObject({ state: "pass", target_moved: null });
  });
});

describe("第 17 条：已合入的任务按合入前最后一次门绿说验的是哪个提交", () => {
  it("合入后头提交变了也不说「不是对最新提交判的」：trust.checks.merged + verified = 门绿那个提交；带合入提交（回退入口用）", async () => {
    const head = sha("7");
    await setup(702, head);
    expect((await judge(702)).data.result).toBe("pass");
    // 合入：任务、合入请求都标已合入；合入后 MR 头提交在 GitLab 上记成合入后的（模拟和门判时不同）
    gl().seedMr(GL, { iid: 702, sha: sha("8"), state: "merged", merge_commit_sha: sha("m"), merged_at: "2026-11-19T01:00:00Z" });
    await env.db.query("update task_mr set state = 'merged', merged_at = now() where mr_iid = 702");
    await env.db.query("update task set status = 'merged' where id = (select task_id from task_mr where mr_iid = 702)");
    const v = await view(702);
    expect(v.gate).toMatchObject({ state: "merged", judged_head_sha: head });
    expect(v.brief.trust.checks).toMatchObject({ merged: true, verified: head.slice(0, 8), passed: 1, total: 1 });
    expect(v.mr).toMatchObject({ state: "merged", merge_commit_sha: sha("m") });
  });
});
