import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { minimalExplainHtml } from "@gix3/core/testing";
import { git, HUMAN, offlineFlow, startOffline, TARGET, type OfflineApp } from "./local-forge-flow.ts";

/**
 * 本地托管端到端（决策 LF-D1…LF-D8）：GitLab 断开（真适配器连 127.0.0.1:9），gix 项目全流程走本机库与本机仓库；
 * 多智能体并发合入串行、冲突与目标分支脏时拒绝；media-platform 不能改成本地、GitLab 不通时照样报错不回退。
 */

let t: OfflineApp;
beforeAll(async () => {
  t = await startOffline("local_forge");
}, 60_000);
afterAll(async () => t?.close());

/** 快速做一个到门绿的任务（立项跳过立项卡：人已明说就做） */
async function greenTask(title: string, branch: string, files: Record<string, string>, agent: string) {
  const dr = await t.ok("intake_draft", { project: "gix", kind: "requirement", title, leads: [], summary: title, scope: { do: [title], not: [] }, priority: { level: "low", reason: "测试" }, issue: { mode: "create" }, decided_reason: "测试直接做" }, agent);
  const ref = `gix#${dr.data.issue.iid}`;
  await t.ok("task_claim", { task: ref, sessionId: agent.slice(6) }, agent);
  const file = Object.keys(files)[0]!;
  await t.ok("checks_upsert", { project: "gix", task: ref, checks: [{ name: "文件在", category: "unit", criteria: { text: `${file} 存在` }, run: { commands: [`bash test/check.sh ${file}`] } }] }, agent);
  await t.ok("plan_submit", { project: "gix", task: ref, body: title, impact_paths: ["**"], explain_html: minimalExplainHtml({ checks: ["C1"] }) }, agent);
  await t.work(branch, files, title);
  const mr = (await t.ok("mr_open", { project: "gix", task: ref, source_branch: branch }, agent)).data.mr_iid as number;
  const run = await t.ok("check_run", { project: "gix", task: ref, check: "C1", wait_seconds: 60 }, agent);
  expect(run.data.outcome).toBe("pass");
  const g = await t.ok("gate_check", { project: "gix", mr_iid: mr }, agent);
  expect(g.data.result).toBe("pass");
  return { ref, mr };
}

describe("gix 项目离线全流程", () => {
  it("立项 → 建任务 → 领任务 → 检查项 → runner 取证 → 建合入请求 → 门绿 → 本地合入，全程不碰 GitLab", async () => {
    const steps: string[] = [];
    const r = await offlineFlow(t, (s) => steps.push(`${s.ok ? "✓" : "✗"} ${s.step}`));
    expect(steps.every((s) => s.startsWith("✓"))).toBe(true);
    expect(r).toMatchObject({ iid: 10001, mrIid: 10001 });
  }, 120_000);
});

describe("并发与合入保护", () => {
  it("两个智能体各自的任务、各自分支：同时点合入串行执行，两份改动都进 feat/gix3", async () => {
    const a = await greenTask("并发 A", "gix/a", { "docs/a.md": "a\n" }, "agent:sess-x");
    const b = await greenTask("并发 B", "gix/b", { "docs/b.md": "b\n" }, "agent:sess-y");
    const [ra0, rb0] = await Promise.all([t.api("mr_merge", { project: "gix", mr_iid: a.mr }, HUMAN), t.api("mr_merge", { project: "gix", mr_iid: b.mr }, HUMAN)]);
    // 串行：先合的那个成功；后一个的门判是在目标分支前进之前判的 → L-40 过期，要重判
    expect([ra0.ok, rb0.ok].filter(Boolean)).toHaveLength(1);
    const [win, lose, loser] = ra0.ok ? [ra0, rb0, b] : [rb0, ra0, a];
    expect(lose).toMatchObject({ ok: false, code: "gate_not_passed" });
    expect(lose.message).toMatch(/目标分支前进了/);
    const v = (await t.ok("task_get", { task: loser.ref, detail: "full" }, HUMAN)).data;
    expect(v.gate).toMatchObject({ state: "stale", target_moved: { branch: TARGET, to: win.data.merge_sha } });
    // 重判：两边改的文件不同，能干净合入 → 门绿 → 合入
    const g = await t.ok("gate_check", { project: "gix", mr_iid: loser.mr }, "agent:sess-x");
    expect(g.data).toMatchObject({ result: "pass", merge_check: { state: "clean", target_sha: win.data.merge_sha } });
    const second = await t.api("mr_merge", { project: "gix", mr_iid: loser.mr }, HUMAN);
    expect(second.ok).toBe(true);
    const files = git(t.repo, "ls-tree", "-r", "--name-only", TARGET);
    expect(files).toContain("docs/a.md");
    expect(files).toContain("docs/b.md");
    // 第二个合入建在第一个之上（串行，没有互相覆盖）
    expect(second.data.target_before).toBe(win.data.merge_sha);
  }, 180_000);

  it("别的任务不能抢同一分支；门绿后又提交 → 拒绝合入要求重判", async () => {
    const c = await greenTask("新提交", "gix/c", { "docs/c.md": "c\n" }, "agent:sess-z");
    const other = await t.ok("intake_draft", { project: "gix", kind: "requirement", title: "抢分支", leads: [], summary: "x", scope: { do: ["x"], not: [] }, priority: { level: "low", reason: "x" }, issue: { mode: "create" }, decided_reason: "测试" }, "agent:sess-w");
    const steal = await t.api("mr_open", { project: "gix", task: `gix#${other.data.issue.iid}`, source_branch: "gix/c" }, "agent:sess-w");
    expect(steal).toMatchObject({ ok: false, code: "conflict" });
    await t.work("gix/c", { "docs/c2.md": "c2\n" }, "再改");
    const m = await t.api("mr_merge", { project: "gix", mr_iid: c.mr }, HUMAN);
    expect(m).toMatchObject({ ok: false, code: "gate_not_passed" });
    expect(m.message).toMatch(/门绿后又有新提交/);
  }, 180_000);

  it("同头提交的旧规则绿灯（rules_version 为 null / 过低）→ 拒绝合入要求重跑 gate_check；重跑后新规则门绿可合（Codex r3 F11）", async () => {
    const g = await greenTask("旧绿灯", "gix/legacy", { "docs/legacy.md": "l\n" }, "agent:sess-l");
    const before = git(t.repo, "rev-parse", TARGET);
    for (const v of [null, 1]) {
      await t.env.db.query("update gate_decision set rules_version = $2 where mr_iid = $1 and project_id = (select id from project where key = 'gix')", [g.mr, v]);
      const m = await t.api("mr_merge", { project: "gix", mr_iid: g.mr }, HUMAN);
      expect(m).toMatchObject({ ok: false, code: "gate_not_passed" });
      expect(m.message).toMatch(/旧规则/);
      expect(m.hint).toMatch(/gate_check/);
    }
    expect(git(t.repo, "rev-parse", TARGET)).toBe(before);
    expect((await t.ok("gate_check", { project: "gix", mr_iid: g.mr }, "agent:sess-l")).data.result).toBe("pass");
    expect((await t.api("mr_merge", { project: "gix", mr_iid: g.mr }, HUMAN)).ok).toBe(true);
  }, 180_000);

  it("冲突时不合入、目标分支不动；目标分支所在 worktree 有未提交改动时拒绝", async () => {
    const d = await greenTask("冲突 D", "gix/d", { "docs/same.md": "d\n" }, "agent:sess-d");
    const e = await greenTask("冲突 E", "gix/e", { "docs/same.md": "e\n" }, "agent:sess-e");
    expect((await t.api("mr_merge", { project: "gix", mr_iid: d.mr }, HUMAN)).ok).toBe(true);
    const before = git(t.repo, "rev-parse", TARGET);
    // L-40：E 的门绿是在 D 合入前判的 → 过期；重判用 git merge-tree 查出冲突，门不过、写冲突文件
    expect(await t.api("mr_merge", { project: "gix", mr_iid: e.mr }, HUMAN)).toMatchObject({ ok: false, code: "gate_not_passed" });
    const ge = await t.ok("gate_check", { project: "gix", mr_iid: e.mr }, "agent:sess-e");
    expect(ge.data.result).toBe("fail");
    expect(ge.data.missing).toEqual([expect.objectContaining({ kind: "merge", state: "conflict", who: "agent", reason: expect.stringContaining("docs/same.md") })]);
    expect(ge.data.merge_check).toMatchObject({ state: "conflict", target_branch: TARGET, target_sha: before, files: ["docs/same.md"] });
    expect(git(t.repo, "worktree", "list")).not.toContain("gix3-merge-");
    // L-40 之前判的绿灯（没有 merge_check）：合入时 mergeInto 照样拦冲突
    await t.env.db.query("update gate_decision set result = 'pass', missing = '[]', merge_check = null where id = (select id from gate_decision where mr_iid = $1 order by created_at desc limit 1)", [e.mr]);
    const ce = await t.api("mr_merge", { project: "gix", mr_iid: e.mr }, HUMAN);
    expect(ce).toMatchObject({ ok: false, code: "merge_conflict" });
    expect(ce.message).toContain("docs/same.md");
    expect(git(t.repo, "rev-parse", TARGET)).toBe(before);
    expect(git(t.repo, "worktree", "list")).not.toContain("gix3-merge-");

    const f = await greenTask("脏目标 F", "gix/f", { "docs/f.md": "f\n" }, "agent:sess-f");
    writeFileSync(path.join(t.mainWt, "README.md"), "# 改了没提交\n");
    const cf = await t.api("mr_merge", { project: "gix", mr_iid: f.mr }, HUMAN);
    expect(cf).toMatchObject({ ok: false, code: "conflict" });
    expect(cf.message).toMatch(/未提交的改动/);
    git(t.mainWt, "checkout", "--", "README.md");
    expect((await t.api("mr_merge", { project: "gix", mr_iid: f.mr }, HUMAN)).ok).toBe(true);
  }, 240_000);
});

describe("media-platform 必须走 GitLab", () => {
  it("不能改成本地托管；GitLab 不通时 gate_check 报 port_error，不回退到本地", async () => {
    const bad = await t.api("project_register", { key: "media-platform", gitlab_path: "lsst/lss/backend/media-platform/media-platform", forge: "local" }, HUMAN);
    expect(bad).toMatchObject({ ok: false, code: "forbidden" });
    const list = (await t.ok("project_list", {}, HUMAN)).data.projects;
    expect(list.find((p: { key: string }) => p.key === "media-platform")).toMatchObject({ forge: "gitlab", local_forbidden: true });
    expect(list.find((p: { key: string }) => p.key === "gix")).toMatchObject({ forge: "local" });
    const n0 = t.gitlabCalls.length;
    const g = await t.api("gate_check", { project: "media-platform", mr_iid: 5 }, "agent:sess-m");
    expect(g).toMatchObject({ ok: false, code: "port_error" });
    expect(t.gitlabCalls.slice(n0).some((c) => c.method === "getMr" && c.path.includes("media-platform"))).toBe(true);
    const mo = await t.api("mr_open", { project: "media-platform", task: "#1", source_branch: "x" }, "agent:sess-m");
    expect(mo).toMatchObject({ ok: false, code: "bad_input" });
    const ci = await t.api("evidence_fetch", { project: "gix", task: "gix#10001", source: "ci", check: "C1" }, "agent:sess-m");
    expect(ci).toMatchObject({ ok: false, code: "no_ci" });
  });
});
