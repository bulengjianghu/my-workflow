import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * K3：判完回写 GitLab（X8：提交状态 gix/gate、MR 上同一条 GIX 备注）。
 * 精简改造 B1：图解不再是门缺项，核对结果只在 explain_check / attention 里提示；
 * 精简改造 D1：GitLab 项目读 MR 头提交整条流水线（失败 → 缺项 pipeline，who=agent；取不到 → env_error，who=gix）。
 */

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("k3_gate");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));
const gl = () => env.deps.ports.gitlab;
const kindsOf = (g: { data: { missing: Array<{ kind: string }> } }) => g.data.missing.map((m) => m.kind);
const status = (head: string) => gl().statusesOf(GL, head).find((s) => s.name === "gix/gate");

/** 一条 issue → 任务 + 一个人工检查项 + MR（已汇报）+ 人工证据通过；不交方案 / 图解 */
async function setup(iid: number, mrIid: number, head: string, files: string[] = ["src/timeshift/controller.ts"]) {
  const S = `sess-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }] }, agent(S));
  gl().seedMr(GL, { iid: mrIid, sha: head });
  gl().seedMrChanges(GL, mrIid, files);
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: mrIid, head_sha: head }, agent(S));
  await call(env, "evidence_fetch", { project: P, task: `#${iid}`, source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  return { S, A: agent(S), task: `${P}#${iid}` };
}

const pl = (id: number, head: string, jobs: Array<[string, string, boolean?, string?]>) =>
  gl().seedPipeline(
    GL,
    { id, sha: head, ref: "feat", status: "running", web_url: `https://gitlab.fake/p/${id}`, created_at: "2026-11-18T00:00:00Z", source: "merge_request_event" },
    jobs.map(([name, st, allow, stage], k) => ({ id: id * 100 + k, name, stage: stage ?? "test", status: st, pipeline_id: id, sha: head, web_url: "", finished_at: null, allow_failure: allow ?? false })),
  );

describe("门读 MR 流水线、图解只提示；commit status 与 MR 备注写入并更新", () => {
  const head = sha("a");
  it("没交图解不是缺项；头提交流水线有 job 失败 → 门红（缺项 pipeline，who=agent）；status=failed、MR 上一条 GIX 备注；判前先写 pending", async () => {
    await setup(104, 307, head);
    pl(1, head, [["unit", "failed"], ["lint", "failed", true], ["gix-gate", "running"]]);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 307 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", ref: `流水线 @${head.slice(0, 8)}`, state: "failed", who: "agent", reason: expect.stringContaining("unit") })]);
    expect(g.data.missing[0].reason).not.toContain("lint"); // allow_failure 的失败不算
    expect(g.data.pipeline).toMatchObject({ state: "failed", id: 1, failed_jobs: ["unit"] });
    expect(g.data.explain_check).toBeNull();
    expect(g.next).toMatchObject({ waiting_on: "agent" });
    // 先 pending（判定中）再 failed
    const writes = gl().calls.filter((c) => c.method === "setCommitStatus").map((c) => (c.args[2] as { state: string }).state);
    expect(writes).toEqual(["pending", "failed"]);
    expect(status(head)).toMatchObject({ name: "gix/gate", state: "failed", target_url: "http://127.0.0.1:7331/ui/#/tasks/media-platform-104" });
    // r5 J1：描述末尾带门判身份标记（MR / 所选流水线 / 受测提交）
    expect(status(head)!.description).toBe(`GIX 门：还不能合，缺 1 项：流水线 流水线 @${head.slice(0, 8)} [gix mr=307 pipeline=1 tested=${head.slice(0, 12)}]`);
    const notes = gl().notesOf(GL, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("**GIX 合入门**：还不能合");
    expect(notes[0]!.body).toContain(`- [流水线] 流水线 @${head.slice(0, 8)}（failed）：`);
    expect(notes[0]!.body).toContain("合入审阅页：http://127.0.0.1:7331/ui/#/tasks/media-platform-104");
    expect(g.data.gitlab).toMatchObject({ status: { ok: true, state: "failed" }, note: { ok: true, action: "created" }, pending: { ok: true } });
  });

  it("交了核对没过的图解 → plan_submit 返回问题清单、不拦；门判过的任务自动重判：仍红（只因流水线）、图解只进 attention、同一条备注被改", async () => {
    tick();
    // S5：技术名词只作建议，不让核对没过；引用了任务里没有的检查项 C9 才算没过
    const bad = minimalExplainHtml({ summary: "时移进出时对外发通知，缓冲区不动。", checks: ["C9"] });
    const p = await call(env, "plan_submit", { task: `${P}#104`, body: "在时移切换点发事件", impact_paths: ["src/timeshift/**"], explain_html: bad }, agent("sess-104"));
    expect(p.data.explain_lint).toMatchObject({ ok: false, size: "one_screen", limit: null });
    expect(p.data.explain_lint.problems).toEqual([
      expect.objectContaining({ kind: "ref", detail: expect.stringContaining("不存在的检查项 C9") }),
      expect.objectContaining({ kind: "term", word: "缓冲区", use: "攒着的画面（存货）", advice: true }),
    ]);
    expect(p.next.text).toContain("核对没过");
    expect(p.data.regate).toMatchObject({ result: "fail", mr_iid: 307, missing: 1 });
    const last = (await env.db.query("select missing, explain_check from gate_decision where mr_iid = 307 order by created_at desc limit 1")).rows[0];
    expect(last.missing).toEqual([expect.objectContaining({ kind: "pipeline", who: "agent" })]);
    expect(last.explain_check).toMatchObject({ ok: false, plan_version: 1, submitted_ok: false, changes: { files: 1, lines: null } });
    expect(gl().notesOf(GL, 307)).toHaveLength(1);
    expect(status(head)!.state).toBe("failed");
    // 方案档案里存了这一版的核对结果
    const v = (await call(env, "task_get", { task: `${P}#104` }, HUMAN)).data;
    expect(v.plan.explain_lint).toMatchObject({ ok: false });
    expect(v.gate.explain_check).toMatchObject({ ok: false, source: "gate", plan_version: 1, size: "one_screen" });
    expect(v.gate.missing).toEqual([expect.objectContaining({ kind: "pipeline" })]);
    const g = await call(env, "gate_check", { project: P, mr_iid: 307, auto_fetch: false });
    const ex = g.data.attention.find((a: { kind: string }) => a.kind === "explain");
    expect(ex).toMatchObject({ ref: "图解 v1", text: expect.stringContaining("C9") });
    expect(ex.text).not.toContain("缓冲区"); // 用词建议不进门里的提示
  });

  it("流水线重跑通过（gix-gate 自己还在等不算）+ 再交一版图解 → 自动重判变绿：status=success、同一条备注改成通过；task_get 有 explain_check 与 gitlab", async () => {
    tick();
    pl(2, head, [["unit", "success"], ["gix-gate", "running"]]);
    const good = minimalExplainHtml({ summary: "进入和退出时移时对外发通知。其余不变。", checks: ["C1"] });
    const lint = await call(env, "explain_lint", { task: `${P}#104`, explain_html: good }, agent("sess-104"));
    expect(lint.data).toMatchObject({ ok: true, size: "one_screen", limit: null, changes: null }); // S5：试跑不再取 MR 改动规模
    const p = await call(env, "plan_submit", { task: `${P}#104`, body: "在时移切换点发事件", impact_paths: ["src/timeshift/**"], explain_html: good }, agent("sess-104"));
    expect(p.data).toMatchObject({ version: 2, explain_lint: { ok: true }, regate: { result: "pass", mr_iid: 307, missing: 0 } });
    expect(status(head)).toMatchObject({ state: "success", description: expect.stringContaining("GIX 门：通过") });
    const notes = gl().notesOf(GL, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("**GIX 合入门**：通过");
    expect(gl().calls.filter((c) => c.method === "updateMrNote")).toHaveLength(3);
    const v = (await call(env, "task_get", { task: `${P}#104` }, HUMAN)).data;
    expect(v.gate).toMatchObject({ state: "pass", explain_check: { ok: true, source: "gate", plan_version: 2 }, gitlab: { ok: true, status: { ok: true, state: "success", sha: head }, note: { ok: true, action: "updated" } } });
    expect(v.plan_history.map((x: { explain_check: { ok: boolean } }) => x.explain_check.ok)).toEqual([false, true]);
    const ev = await env.db.query("select action from event where action in ('explain.lint','gate.gitlab_sync','gate.gitlab_failed') order by id");
    expect(ev.rows.map((r) => r.action)).toEqual(["gate.gitlab_sync", "explain.lint", "gate.gitlab_sync", "gate.gitlab_sync", "explain.lint", "gate.gitlab_sync"]);
  });

  it("人在 GitLab 删了那条备注 → 下次判重写一条；只有一条 GIX 备注", async () => {
    gl().deleteMrNote(GL, 307, Number(gl().notesOf(GL, 307)[0]!.id));
    const g = await call(env, "gate_check", { project: P, mr_iid: 307 });
    expect(g.data.gitlab.note).toMatchObject({ ok: true, action: "created" });
    expect(gl().notesOf(GL, 307)).toHaveLength(1);
    expect(g.next).toMatchObject({ waiting_on: "human" });
    expect(g.next.command).toBeUndefined();
  });
});

describe("GitLab 写失败不影响判定", () => {
  it("status 与备注都写不进 → 判定照常通过；记 gate.gitlab_failed，task_get 里 gate.gitlab.ok=false 带错误；恢复后再判写上", async () => {
    const head = sha("b");
    const { A, task } = await setup(105, 308, head);
    await call(env, "plan_submit", { task, body: "x", impact_paths: ["src/timeshift/**"], explain_html: minimalExplainHtml({ checks: ["C1"] }) }, A);
    gl().failures.set("setCommitStatus", "GitLab 403（Cloudflare）");
    gl().failures.set("addMrNote", "GitLab 403（Cloudflare）");
    const g = await call(env, "gate_check", { project: P, mr_iid: 308 });
    expect(g.data.result).toBe("pass");
    expect(g.data.gitlab).toMatchObject({ status: { ok: false, error: "GitLab 403（Cloudflare）" }, note: { ok: false }, pending: { ok: false } });
    expect(g.next.text).toContain("提交状态没写上");
    const v = (await call(env, "task_get", { task }, HUMAN)).data;
    expect(v.gate).toMatchObject({ state: "pass", gitlab: { ok: false, status: { ok: false, error: "GitLab 403（Cloudflare）" } } });
    const ev = await env.db.query("select payload from event where action = 'gate.gitlab_failed' order by id desc limit 1");
    expect(ev.rows[0].payload).toMatchObject({ mr_iid: 308, status_error: "GitLab 403（Cloudflare）" });
    expect(status(head)).toBeUndefined();
    gl().failures.clear();
    tick();
    await call(env, "gate_check", { project: P, mr_iid: 308 });
    expect(status(head)!.state).toBe("success");
    expect((await call(env, "task_get", { task }, HUMAN)).data.gate.gitlab).toMatchObject({ ok: true });
  });
});

describe("MR 流水线取不到 → 缺项 pipeline env_error（who=gix）", () => {
  it("listPipelines 抛 PortError → 门红，缺项归 gix，next 等环境", async () => {
    const head = sha("d");
    await setup(107, 310, head);
    gl().failures.set("listPipelines", "GitLab 不通");
    const g = await call(env, "gate_check", { project: P, mr_iid: 310 });
    gl().failures.clear();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix" })]);
    expect(g.data.pipeline).toMatchObject({ state: "unknown", error: expect.stringContaining("GitLab 不通") });
    expect(g.next).toMatchObject({ waiting_on: "evidence", text: expect.stringContaining("等环境") });
  });
});

describe("流水线作业状态逐类判（Codex 审核 F1 / F2 / F3）", () => {
  const head = sha("e");
  const judge = async () => {
    tick();
    return call(env, "gate_check", { project: P, mr_iid: 320, auto_fetch: false });
  };
  it("作业列表读不到 → 缺项 pipeline env_error（who=gix），不当成没有作业放行", async () => {
    await setup(120, 320, head);
    pl(20, head, [["unit", "success"]]);
    gl().failures.set("listPipelineJobs", "GitLab 404");
    const g = await judge();
    gl().failures.clear();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "env_error", who: "gix" })]);
    expect(g.data.pipeline).toMatchObject({ state: "unknown" });
  });

  it("allow_failure 作业不管什么状态都不算：可选作业在跑 / 被取消 / 手动 → 照样过", async () => {
    pl(21, head, [["unit", "success"], ["lint", "running", true], ["e2e", "canceled", true], ["perf", "manual", true], ["docs", "skipped"]]);
    const g = await judge();
    expect(g.data.missing).toEqual([]);
    expect(g.data.result).toBe("pass");
    expect(g.data.pipeline).toMatchObject({ id: 21, state: "success" });
  });

  it("必需的 manual 作业 → 阻塞（state blocked，who=human），不能算过", async () => {
    pl(22, head, [["unit", "success"], ["deploy-review", "manual"]]);
    const g = await judge();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "blocked", who: "human", reason: expect.stringContaining("deploy-review") })]);
    expect(g.data.pipeline).toMatchObject({ id: 22, state: "blocked" });
    expect(g.next).toMatchObject({ waiting_on: "human" });
  });

  it("必需作业被取消 → 失败（who=agent）；排队中 → 在跑（who=agent）；不认识的状态 → 不放行（who=gix）", async () => {
    pl(23, head, [["unit", "canceled"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "failed", who: "agent", reason: expect.stringContaining("unit") })]);
    pl(24, head, [["unit", "waiting_for_resource"]]);
    expect((await judge()).data.missing).toEqual([expect.objectContaining({ state: "running", who: "agent" })]);
    pl(25, head, [["unit", "brand_new_status"]]);
    const g = await judge();
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "unknown", who: "gix", reason: expect.stringContaining("brand_new_status") })]);
  });

  it("gix-gate 在 .post 终末阶段：后续阶段作业还没跑（created）→ 在跑、不放行；前面各阶段都跑完、只剩 gix-gate 在等 → 过", async () => {
    pl(26, head, [["build", "success", false, "build"], ["unit", "success", false, "test"], ["deploy-review", "created", false, "deploy"], ["gix-gate", "created", false, ".post"]]);
    const g = await judge();
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "pipeline", state: "running", reason: expect.stringContaining("deploy-review") })]);
    expect(g.data.missing[0].reason).not.toContain("gix-gate");
    pl(27, head, [["build", "success", false, "build"], ["unit", "success", false, "test"], ["deploy-review", "success", false, "deploy"], ["gix-gate", "running", false, ".post"]]);
    const g2 = await judge();
    expect(g2.data.result).toBe("pass");
    expect(g2.data.pipeline).toMatchObject({ id: 27, state: "success" });
  });
});

describe("S5：不再按改动规模核篇幅；名词表按项目配、只作建议", () => {
  it("改了 6 个文件交一屏版 → 图解核对通过（改动规模只回显），门里不提示图解；标准版夹具引用了任务里没有的检查项 → 只报引用", async () => {
    const head = sha("c");
    const files = ["a", "b", "c", "d", "e", "f"].map((x) => `src/timeshift/${x}.ts`);
    const { A, task } = await setup(106, 309, head, files);
    gl().seedMrLines(GL, 309, 240);
    const p = await call(env, "plan_submit", { task, body: "x", impact_paths: ["src/timeshift/**"], explain_html: minimalExplainHtml({ checks: ["C1"] }) }, A);
    expect(p.data.explain_lint).toMatchObject({ ok: true, problems: [], limit: null, changes: { files: 6, lines: 240 } });
    const g = await call(env, "gate_check", { project: P, mr_iid: 309 });
    expect(kindsOf(g)).toEqual([]);
    expect(g.data.result).toBe("pass");
    expect(g.data.pipeline).toMatchObject({ state: "none" }); // 头提交没有流水线：不出缺项
    expect(g.data.attention.map((a: { kind: string }) => a.kind)).not.toContain("explain");
    expect(g.data.explain_check).toMatchObject({ ok: true, limit: null, changes: { files: 6, lines: 240 }, problems: [] });
    // 标准版夹具（引用 C1–C4）：C2–C4 不在任务里 → 核对不过，只因引用
    const std = readFileSync(path.join(FIX, "standard-ok.html"), "utf8");
    const p2 = await call(env, "plan_submit", { task, body: "x", impact_paths: ["src/timeshift/**"], explain_html: std }, A);
    expect([...new Set(p2.data.explain_lint.problems.map((x: { kind: string }) => x.kind))]).toEqual(["ref"]);
    expect(p2.data.explain_lint.problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: expect.stringContaining("C2") }));
  });

  it("glossary_set（人）加词 → 图解用了这个词核对给建议（advice，不影响 ok），带「改用」；reset 回默认表；智能体不能改", async () => {
    expect(await raw(env, "glossary_set", { project: P, add: [{ word: "起播", use: "开始播放" }] }, agent("x"))).toMatchObject({ ok: false });
    const s = await call(env, "glossary_set", { project: P, add: [{ word: "起播", use: "开始播放" }], remove: ["关口"] }, HUMAN);
    expect(s.data).toMatchObject({ is_default: false });
    expect(s.data.entries).toContainEqual({ word: "起播", use: "开始播放" });
    expect(s.data.entries.map((e: { word: string }) => e.word)).not.toContain("关口");
    const r = await call(env, "explain_lint", { project: P, explain_html: minimalExplainHtml({ summary: "起播快了。" }) });
    expect(r.data).toMatchObject({ ok: true, problems: [{ kind: "term", word: "起播", use: "开始播放", detail: "用了技术名词「起播」，可以改用：开始播放", advice: true }] });
    // 默认表不认这个词
    expect((await call(env, "explain_lint", { explain_html: minimalExplainHtml({ summary: "起播快了。" }) })).data.problems).toEqual([]);
    const g = await call(env, "glossary_get", { project: P });
    expect(g.data.count).toBe(s.data.count);
    const back = await call(env, "glossary_set", { project: P, reset: true }, HUMAN);
    expect(back.data.is_default).toBe(true);
  });
});
