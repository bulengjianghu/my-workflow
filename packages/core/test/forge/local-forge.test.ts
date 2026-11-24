import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { getProject, upsertProject } from "../../src/repo/project.ts";
import { forgeOf, LocalForge, localWorkGuide } from "../../src/forge/index.ts";
import { invokeTool } from "../../src/tools/invoke.ts";
import { mrOpen, mrMerge } from "../../src/modules/forge/index.ts";
import { evidenceFetch } from "../../src/modules/evidence/index.ts";
import { taskOpen } from "../../src/modules/task/index.ts";
import { roundReport, taskClaim } from "../../src/modules/round/index.ts";
import type { Actor } from "../../src/domain/actor.ts";

/** 本地托管端（决策 LF-D1…LF-D6）：按项目选端口、本地 issue / 合入请求 / 备注 / 提交状态、托管端设置的约束、本地没有 CI。 */

let env: TestEnv;
const REPO = "/tmp/fake-gix";
const sys: Actor = { kind: "system", id: "t" };
const agent: Actor = { kind: "agent", id: "sess-lf" };
const human: Actor = { kind: "human", id: "qk" };
const sha = (c: string) => c.repeat(40);

beforeAll(async () => {
  env = await createTestEnv("local_forge_core");
  await runWrite(env.db, sys, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: "lsst/gix/engineering/gix", default_branch: "feat/gix3", local_repo_path: REPO, forge: "local" }));
  await runWrite(env.db, sys, { action: "project.upsert" }, (w) => upsertProject(w, { key: "media-platform", gitlab_path: "lsst/mp", default_branch: "release/0.0.1", local_repo_path: REPO, local_forbidden: true }));
});
afterAll(async () => env.cleanup());

describe("按项目选托管端", () => {
  it("gix → 本地托管；media-platform → GitLab 端口", async () => {
    const gix = await getProject(env.db, "gix");
    const mp = await getProject(env.db, "media-platform");
    expect(forgeOf(env.deps, gix)).toBeInstanceOf(LocalForge);
    expect(forgeOf(env.deps, mp)).toBe(env.deps.ports.gitlab);
    expect(localWorkGuide(mp, { issue_iid: 1, no: 1 })).toBeNull();
    expect(localWorkGuide(gix, { issue_iid: 10001, no: 10001 })).toMatchObject({ branch: "gix/10001", target_branch: "feat/gix3", worktree: "/tmp/gix-wt/gix-10001" });
    // 融合 W1 收尾 G-5：分支名 = <项目 key>/<号>（这里项目 key 恰好是 gix）；建过合入请求的沿用登记的分支
    expect(localWorkGuide({ ...gix, key: "gix3" }, { issue_iid: 10001, no: 10001 })).toMatchObject({ branch: "gix3/10001", worktree: "/tmp/gix-wt/gix3-10001" });
    expect(localWorkGuide({ ...gix, key: "gix3" }, { issue_iid: 10001, no: 10001 }, "gix/10001")).toMatchObject({ branch: "gix/10001" });
  });

  it("禁止本地托管的项目不能改成 local；local 必须有本机仓库；不给 forge 时保持原设置", async () => {
    await expect(runWrite(env.db, sys, { action: "project.upsert" }, (w) => upsertProject(w, { key: "media-platform", gitlab_path: "lsst/mp", forge: "local", local_repo_path: REPO }))).rejects.toThrow(/禁止本地托管/);
    await expect(runWrite(env.db, sys, { action: "project.upsert" }, (w) => upsertProject(w, { key: "x1", gitlab_path: "a/b", forge: "local" }))).rejects.toThrow(/没登记本机仓库/);
    const p = await runWrite(env.db, sys, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: "lsst/gix/engineering/gix", default_branch: "feat/gix3", local_repo_path: REPO }));
    expect(p).toMatchObject({ forge: "local", local_forbidden: false });
    // 数据库约束兜底：直接改库也改不成
    await expect(env.db.query("update project set forge = 'local' where key = 'media-platform'")).rejects.toThrow(/project_forge_allowed/);
  });
});

describe("LocalForge", () => {
  it("issue：编号从 10001 起、未同步；备注增改；读不到的返回 null", async () => {
    const f = forgeOf(env.deps, await getProject(env.db, "gix"));
    const a = await f.createIssue("x", { title: "甲", description: "正文", labels: ["gix", "feature"] });
    const b = await f.createIssue("x", { title: "乙", description: "" });
    expect([a.iid, b.iid]).toEqual([10001, 10002]);
    expect(a.web_url).toBe(`${env.deps.config.publicUrl}/local/gix/-/issues/10001`);
    expect(await f.getIssue("x", 10001)).toMatchObject({ title: "甲", state: "opened", labels: ["gix", "feature"] });
    expect(await f.getIssue("x", 99)).toBeNull();
    const n = await f.addIssueNote("x", 10001, "一");
    expect(await f.updateIssueNote("x", 10001, n.id, "二")).toMatchObject({ body: "二" });
    expect(await f.updateIssueNote("x", 10001, 999999, "三")).toBeNull();
    await expect(f.addIssueNote("x", 424242, "无")).rejects.toThrow(/不存在/);
    const r = await env.db.query("select sync_state, remote_iid from local_issue where iid = 10001");
    expect(r.rows[0]).toEqual({ sync_state: "unsynced", remote_iid: null });
  });

  it("并发建 issue 编号不重复", async () => {
    const f = forgeOf(env.deps, await getProject(env.db, "gix"));
    const xs = await Promise.all(Array.from({ length: 8 }, (_, i) => f.createIssue("x", { title: `并发${i}`, description: "" })));
    expect(new Set(xs.map((x) => x.iid)).size).toBe(8);
  });

  it("合入请求头提交跟着源分支走；提交状态 upsert；没有 CI 流水线", async () => {
    const gix = await getProject(env.db, "gix");
    const f = forgeOf(env.deps, gix) as LocalForge;
    const g = env.deps.ports.gitLocal.repo(REPO);
    g.refs.set("refs/heads/feat/gix3", sha("0"));
    g.refs.set("refs/heads/gix/1", sha("a"));
    g.between.set(`refs/heads/feat/gix3..${sha("a")}`, [{ sha: sha("a"), title: "改", authoredAt: "2026-11-17T00:00:00Z" }]);
    g.changed.set(`refs/heads/feat/gix3..${sha("a")}`, ["docs/a.md"]);
    const issue = await f.createIssue("x", { title: "任务", description: "" });
    await env.db.query(`insert into task(project_id, no, code, kind, title, issue_iid, status, created_by) values ($1,$2,$3,'requirement','任务',$2,'open','t')`, [gix.id, issue.iid, `#${issue.iid}`]);
    const o = await invokeTool(mrOpen, env.ctx(agent), { project: "gix", task: `#${issue.iid}`, source_branch: "gix/1" });
    expect(o).toMatchObject({ ok: true, data: { created: true, head_sha: sha("a"), target_branch: "feat/gix3", commits: 1 } });
    const iid = (o as { data: { mr_iid: number } }).data.mr_iid;
    g.refs.set("refs/heads/gix/1", sha("b"));
    expect((await f.getMr("x", iid))!.sha).toBe(sha("b"));
    await f.setCommitStatus("x", sha("b"), { name: "gix/gate", state: "pending", description: "判定中" });
    await f.setCommitStatus("x", sha("b"), { name: "gix/gate", state: "success", description: "通过" });
    expect((await env.db.query("select state from local_commit_status where sha = $1", [sha("b")])).rows).toEqual([{ state: "success" }]);
    expect(await forgeOf(env.deps, gix).listPipelines("x", { sha: sha("b") })).toEqual([]);
    // 门没绿不能合入；智能体不能合入
    expect(await invokeTool(mrMerge, env.ctx(agent), { project: "gix", mr_iid: iid })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await invokeTool(mrMerge, env.ctx(human), { project: "gix", mr_iid: iid })).toMatchObject({ ok: false, code: "gate_not_passed" });
    // CI 取证：本地托管直接说没有 CI
    expect(await invokeTool(evidenceFetch, env.ctx(agent), { project: "gix", task: `#${issue.iid}`, source: "ci" })).toMatchObject({ ok: false, code: "no_ci" });
  });

  it("task_open / task_claim / round_report 用本地 issue：评论写到本地、合入请求登记到任务", async () => {
    const gix = await getProject(env.db, "gix");
    const f = forgeOf(env.deps, gix);
    const iss = await f.createIssue("x", { title: "已有本地 issue", description: "正文", labels: ["bug"] });
    const o = await invokeTool(taskOpen, env.ctx(human), { project: "gix", task: `gix#${iss.iid}` });
    expect(o).toMatchObject({ ok: true });
    const t = (await env.db.query("select kind, issue_url, issue_note_id from task where project_id = $1 and issue_iid = $2", [gix.id, iss.iid])).rows[0];
    expect(t).toMatchObject({ kind: "defect", issue_url: iss.web_url });
    const note = (await env.db.query("select body from local_note where target = 'issue' and target_iid = $1", [iss.iid])).rows[0];
    expect(note.body).toContain("GIX 任务页");
    expect(await invokeTool(taskOpen, env.ctx(human), { project: "gix", task: "gix#4040" })).toMatchObject({ ok: false, code: "not_found" });
    const c = await invokeTool(taskClaim, env.ctx(agent), { task: `gix#${iss.iid}`, sessionId: "sess-lf" });
    expect(c).toMatchObject({ ok: true, data: { package: { forge: { kind: "local", branch: `gix/${iss.iid}` }, issue: { url: iss.web_url, fetched: true } } } });
    const g = env.deps.ports.gitLocal.repo(REPO);
    g.refs.set("refs/heads/gix/rr", sha("c"));
    g.between.set(`refs/heads/feat/gix3..${sha("c")}`, [{ sha: sha("c"), title: "改", authoredAt: "2026-11-17T00:00:00Z" }]);
    const mr = await invokeTool(mrOpen, env.ctx(agent), { project: "gix", task: `gix#${iss.iid}`, source_branch: "gix/rr" });
    const mrIid = (mr as { data: { mr_iid: number } }).data.mr_iid;
    const r = await invokeTool(roundReport, env.ctx(agent), { project: "gix", task: `gix#${iss.iid}`, sessionId: "sess-lf", done: "改完", mr_iid: mrIid });
    expect(r).toMatchObject({ ok: true });
    expect((await env.db.query("select t.issue_iid from task_mr m join task t on t.id = m.task_id where m.mr_iid = $1", [mrIid])).rows[0]).toEqual({ issue_iid: iss.iid });
  });
});
