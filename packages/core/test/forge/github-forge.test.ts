import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { parseIssueRef } from "../../src/modules/task/repo.ts";
import { forgeHasCi, forgeName, githubWorkGuide, GITHUB_CI_HINT, LOCAL_CI_HINT, mergeWhere, mrRef } from "../../src/forge/index.ts";

/**
 * GitHub 托管（GH-D1…GH-D6）：项目的 issue / 合入请求 / 评论 / 提交状态都走 GitHub 适配器（这里用假 GitLab 的实例顶），
 * 没有接 CI 取证，单测类检查项靠本机 runner。适配器自己对 GitHub REST 的映射在 server/test/github-http.test.ts。
 */

const P = "archdeck";
const REPO = "o/archdeck";
const HEAD = sha("a1");
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("gh_forge");
  await runWrite(env.db, { kind: "system", id: "test" }, { action: "project.upsert" }, (w) =>
    upsertProject(w, { key: P, gitlab_path: REPO, forge: "github", default_branch: "main", local_repo_path: "/tmp/repos/archdeck" }),
  );
});
afterAll(() => env.cleanup());

const gh = () => env.deps.ports.github;
const gl = () => env.deps.ports.gitlab;
const project = async () => (await env.db.query("select * from project where key = $1", [P])).rows[0];
/** 写到 GitHub 的提交状态（按调用顺序；假实现的 statusesOf 只留每个名字最新的一条） */
const statusWrites = (head: string) => gh().calls.filter((c) => c.method === "setCommitStatus" && c.args[0] === REPO && c.args[1] === head).map((c) => c.args[2] as { state: string; description: string });

/** 一条 issue → 任务（领任务时的返回里带任务包）+ 一个人工检查项 */
async function openTask(iid: number, title = `issue ${iid}`) {
  gh().seedIssue(REPO, { iid, title });
  const S = `sess-${iid}`;
  const r = await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }] }, agent(S));
  return { S, A: agent(S), task: `${P}#${iid}`, created: r.data.created as boolean, pkg: r.data.package as Record<string, unknown> };
}

describe("登记 GitHub 托管的项目", () => {
  it("forge = github；路径必须是 owner/repo", async () => {
    expect(await project()).toMatchObject({ key: P, forge: "github", gitlab_path: REPO });
    const e = await raw(env, "project_register", { key: "bad", gitlab_path: "not/owner/repo/shape/x", forge: "github" }, HUMAN);
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    if (!e.ok) expect(e.message).toMatch(/owner\/repo/);
    expect(await project()).toMatchObject({ key: P, forge: "github" });
  });

  it("forgeName / mrRef / mergeWhere / forgeHasCi 按托管端", async () => {
    const p = { forge: "github" } as const;
    expect(forgeName(p)).toBe("GitHub");
    expect(mrRef(p, 307)).toBe("#307");
    expect(mrRef({ forge: "gitlab" }, 307)).toBe("!307");
    expect(mergeWhere({ ...p, key: P }, 307)).toBe("在 GitHub 点合入");
    expect(forgeHasCi(p)).toBe(false);
    expect(forgeHasCi({ forge: "local" })).toBe(false);
    expect(forgeHasCi({ forge: "gitlab" })).toBe(true);
  });

  it("任务参数认 GitHub 的 issue 链接；PR 链接不是任务", () => {
    expect(parseIssueRef("https://github.com/o/archdeck/issues/12")).toEqual({ gitlabPath: "o/archdeck", iid: 12 });
    expect(parseIssueRef("https://github.com/o/archdeck/issues/12#issuecomment-1")).toEqual({ gitlabPath: "o/archdeck", iid: 12 });
    expect(parseIssueRef("https://ghe.example.com/team/proj/issues/7")).toEqual({ gitlabPath: "team/proj", iid: 7 });
    expect(parseIssueRef("https://github.com/o/archdeck/pull/12")).toBeNull();
    // GitLab 的形状照旧
    expect(parseIssueRef("https://gitlab.iptco.me/lsst/lss/frontend/h5player/-/issues/104")).toEqual({ gitlabPath: "lsst/lss/frontend/h5player", iid: 104 });
    expect(parseIssueRef("archdeck#12")).toEqual({ projectKey: "archdeck", iid: 12 });
  });
});

describe("GitHub 项目：issue → 任务", () => {
  it("按 issue 建任务读的是 GitHub，issue 评论写到 GitHub；GitLab 一次都没碰", async () => {
    const { created } = await openTask(12, "标题栏漏改");
    expect(created).toBe(true);
    expect(gl().calls).toHaveLength(0);
    expect(gh().calls.map((c) => c.method)).toContain("getIssue");
    expect(gh().issueNotesOf(REPO, 12)).toHaveLength(1);
    expect(gh().issueNotesOf(REPO, 12)[0]!.body).toContain(`http://127.0.0.1:7331/ui/#/tasks/archdeck-12`);
    const row = (await env.db.query("select code, issue_url from task where issue_iid = 12")).rows[0];
    expect(row).toMatchObject({ code: "#12", issue_url: `https://gitlab.fake/${REPO}/-/issues/12` }); // 假实现给的地址，形状不重要
  });

  it("任务参数可以直接写 GitHub 链接", async () => {
    const r = await call(env, "task_get", { task: "https://github.com/o/archdeck/issues/12", detail: "full" });
    expect(r.data).toMatchObject({ project: P, code: "#12", issue_iid: 12, forge: "github" });
  });

  it("GitHub 上没有这个 issue → not_found，不建任务；已关闭的不建", async () => {
    const e = await raw(env, "task_open", { project: P, task: "#999" }, agent("s9"));
    expect(e).toMatchObject({ ok: false, code: "not_found" });
    gh().seedIssue(REPO, { iid: 13, state: "closed" });
    const closed = await raw(env, "task_open", { project: P, task: "#13" }, agent("s9"));
    expect(closed).toMatchObject({ ok: false, code: "bad_input" });
    if (!closed.ok) expect(closed.hint).toMatch(/先在 GitHub 上重开/);
  });

  it("任务包里带 GitHub 的做法约定：分支、worktree、推送", async () => {
    const { pkg } = await openTask(14);
    expect(pkg.forge).toMatchObject({ kind: "github", target_branch: "main", branch: "archdeck/14", worktree: "/tmp/repos/gix-wt/archdeck-14" });
    const f = pkg.forge as { setup?: string | null; push?: string };
    expect(f.setup).toContain("worktree add");
    expect(f.push).toBe("git push -u origin archdeck/14");
    // 没登记本机仓库：仍能领任务，只是没有 worktree 命令
    expect(githubWorkGuide({ ...(await project()), forge: "github", local_repo_path: null }, { issue_iid: 3, no: 3 })).toMatchObject({ kind: "github", repo: null, worktree: null, setup: null, branch: "archdeck/3" });
    expect(githubWorkGuide({ ...(await project()), forge: "gitlab" }, { issue_iid: 3, no: 3 })).toBeNull();
  });
});

describe("GitHub 项目：建 PR", () => {
  it("mr_open：GIX 建 PR 并登记到任务；再调不重复建", async () => {
    const { A, task } = await openTask(20);
    const branch = "archdeck/20";
    gh().seedBranch(REPO, branch, HEAD);
    const r = await call(env, "mr_open", { project: P, task, source_branch: branch }, A);
    expect(r.data).toMatchObject({ project: P, source_branch: branch, target_branch: "main", head_sha: HEAD, task: `${P}#20`, state: "opened", sync_state: "remote" });
    expect(r.data.mr_iid).toBeGreaterThan(100);
    expect(r.next.text).toContain("GitHub 合入请求 #");
    const again = await call(env, "mr_open", { project: P, task, source_branch: branch }, A);
    expect(again.data).toMatchObject({ mr_iid: r.data.mr_iid });
    expect(again.data.created).toBe(false);
    expect(gh().calls.filter((c) => c.method === "createMr")).toHaveLength(1);
    const mr = (await env.db.query("select mr_iid, task_id, source_branch, head_sha from task_mr where source_branch = $1", [branch])).rows[0];
    expect(mr).toMatchObject({ mr_iid: r.data.mr_iid, source_branch: branch, head_sha: HEAD });
  });

  it("同一个分支挂到别的任务上 → conflict；源分支是目标分支 → bad_input", async () => {
    const { A, task } = await openTask(21);
    const e = await raw(env, "mr_open", { project: P, task, source_branch: "archdeck/20" }, A);
    expect(e).toMatchObject({ ok: false, code: "conflict" });
    if (!e.ok) expect(e.message).toContain("另一个任务的合入请求");
    const bad = await raw(env, "mr_open", { project: P, task, source_branch: "main" }, A);
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("GitLab 项目调 mr_open 还是 bad_input，提示去 GitLab 建", async () => {
    await runWrite(env.db, { kind: "system", id: "test" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "glproj", gitlab_path: "group/glproj" }));
    const e = await raw(env, "mr_open", { project: "glproj", task: "glproj#1", source_branch: "x" }, agent("s1"));
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    if (!e.ok) expect(e.hint).toMatch(/GitLab 上建合入请求/);
  });
});

describe("GitHub 项目：合入门与回写", () => {
  const mrIidOf = async (iid: number) => (await env.db.query<{ mr_iid: number }>("select mr_iid from task_mr m join task t on t.id = m.task_id where t.issue_iid = $1", [iid])).rows[0]!.mr_iid;

  it("CI 取证没接：evidence_fetch source=ci 说清楚原因，提示改用本机 runner", async () => {
    const { task } = await openTask(30);
    const e = await raw(env, "evidence_fetch", { project: P, task, source: "ci", check: "C1" }, HUMAN);
    expect(e).toMatchObject({ ok: false, code: "no_ci", class: "unsupported" });
    if (!e.ok) {
      expect(e.message).toBe("项目 archdeck 是 GitHub 托管，还没接 CI 取证");
      expect(e.hint).toBe(GITHUB_CI_HINT);
      expect(e.hint).not.toBe(LOCAL_CI_HINT);
    }
  });

  it("门判：没有流水线这一项；提交状态写 pending → success，描述不带只有 GitLab CI 读的标记；PR 备注说在 GitHub 合入", async () => {
    const { task } = await openTask(31, "时移事件");
    const branch = "archdeck/31";
    gh().seedBranch(REPO, branch, HEAD);
    const opened = await call(env, "mr_open", { project: P, task, source_branch: branch }, agent("s31"));
    const mrIid = opened.data.mr_iid as number;
    gh().seedMrChanges(REPO, mrIid, ["src/timeshift/controller.ts"]);
    await call(env, "evidence_fetch", { project: P, task, source: "manual", check: "C1", outcome: "pass" }, HUMAN);

    const g = await call(env, "gate_check", { project: P, mr_iid: mrIid }, HUMAN);
    expect(g.data.result).toBe("pass");
    expect(g.data.pipeline).toBeNull();
    expect((g.data.missing as unknown[])).toEqual([]);
    expect(g.data.merge_where).toBe("在 GitHub 点合入");
    expect(g.data.gitlab).toMatchObject({ status: { ok: true, state: "success", sha: HEAD }, note: { ok: true, action: "created" } });
    expect(g.next.text).toContain("等人看审阅页");

    const writes = statusWrites(HEAD);
    expect(writes.map((w) => w.state)).toEqual(["pending", "success"]);
    const desc = writes.at(-1)!.description;
    expect(desc.length).toBeLessThanOrEqual(140);
    expect(desc).toContain("在 GitHub 合入");
    expect(desc).not.toContain("[gix mr=");

    const notes = gh().notesOf(REPO, mrIid);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("合入由人在 GitHub 点");
    expect(notes[0]!.body).not.toContain("gix-gate");
    expect(gh().issueNotesOf(REPO, 31).at(-1)!.body).toContain("门：通过（#");
    // GitLab 一次都没碰
    expect(gl().calls).toHaveLength(0);
    expect(await mrIidOf(31)).toBe(mrIid);
  });

  it("门判红：状态 failed、备注列出缺项；重判改同一条备注", async () => {
    const { task } = await openTask(32);
    const branch = "archdeck/32";
    gh().seedBranch(REPO, branch, sha("b2"));
    const head = sha("b2");
    const opened = await call(env, "mr_open", { project: P, task, source_branch: branch }, agent("s32"));
    const mrIid = opened.data.mr_iid as number;
    gh().seedMrChanges(REPO, mrIid, ["src/a.ts"]);
    const red = await call(env, "gate_check", { project: P, mr_iid: mrIid }, HUMAN);
    expect(red.data.result).toBe("fail");
    expect((red.data.missing as Array<{ kind: string; ref: string }>)[0]).toMatchObject({ kind: "check", ref: "C1" });
    expect(statusWrites(head)).toHaveLength(2);
    expect(gh().statusesOf(REPO, head).at(-1)).toMatchObject({ name: "gix/gate", state: "failed" });
    // 取证之后 GIX 自动重判一次（pending → success），再显式 gate_check 又一次：自动重判对 GitHub 项目照样生效
    await call(env, "evidence_fetch", { project: P, task, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const green = await call(env, "gate_check", { project: P, mr_iid: mrIid }, HUMAN);
    expect(green.data.result).toBe("pass");
    expect(green.data.gitlab).toMatchObject({ note: { ok: true, action: "updated" } });
    expect(gh().notesOf(REPO, mrIid)).toHaveLength(1);
    expect(statusWrites(head).map((w) => w.state)).toEqual(["pending", "failed", "pending", "success", "pending", "success"]);
  });
});
