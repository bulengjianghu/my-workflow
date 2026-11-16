import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * K3：合入门「图解」缺项（X7）+ 判完回写 GitLab（X8：提交状态 gix/gate、MR 上同一条 GIX 备注）。
 * 回归用例（会后改造计划）：一条 issue 只靠检查项证据 + 图解核对通过就能让门变绿。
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

describe("门因图解缺项变红、修好变绿；commit status 与 MR 备注写入并更新", () => {
  const head = sha("a");
  it("没交图解 → 门红（缺项「图解」）；status=failed、MR 上一条 GIX 备注；判前先写 pending", async () => {
    await setup(104, 307, head);
    tick();
    const g = await call(env, "gate_check", { project: P, mr_iid: 307 });
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "explain", ref: "图解", state: "missing", reason: "还没交方案档案和图解" })]);
    expect(g.data.explain_check).toBeNull();
    // 先 pending（判定中）再 failed
    const writes = gl().calls.filter((c) => c.method === "setCommitStatus").map((c) => (c.args[2] as { state: string }).state);
    expect(writes).toEqual(["pending", "failed"]);
    expect(status(head)).toMatchObject({ name: "gix/gate", state: "failed", target_url: "http://127.0.0.1:7331/ui/#/tasks/media-platform-104" });
    expect(status(head)!.description).toBe("GIX 门：还不能合，缺 1 项：图解 图解");
    const notes = gl().notesOf(GL, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("**GIX 合入门**：还不能合");
    expect(notes[0]!.body).toContain("- [图解] 图解（missing）：还没交方案档案和图解");
    expect(notes[0]!.body).toContain("合入审阅页：http://127.0.0.1:7331/ui/#/tasks/media-platform-104");
    expect(g.data.gitlab).toMatchObject({ status: { ok: true, state: "failed" }, note: { ok: true, action: "created" }, pending: { ok: true } });
  });

  it("交了核对没过的图解 → plan_submit 返回问题清单、不拦；门判过的任务自动重判：仍红、同一条备注被改", async () => {
    tick();
    const bad = minimalExplainHtml({ summary: "时移进出时对外发通知，缓冲区不动。" });
    const p = await call(env, "plan_submit", { task: `${P}#104`, body: "在时移切换点发事件", impact_paths: ["src/timeshift/**"], explain_html: bad }, agent("sess-104"));
    expect(p.data.explain_lint).toMatchObject({ ok: false, size: "one_screen", problems: [expect.objectContaining({ kind: "term", word: "缓冲区", use: "攒着的画面（存货）" })] });
    expect(p.next.text).toContain("核对没过");
    expect(p.data.regate).toMatchObject({ result: "fail", mr_iid: 307, missing: 1 });
    const last = (await env.db.query("select missing, explain_check from gate_decision where mr_iid = 307 order by created_at desc limit 1")).rows[0];
    expect(last.missing).toEqual([expect.objectContaining({ kind: "explain", ref: "图解 v1", state: "lint_failed", reason: expect.stringContaining("缓冲区") })]);
    expect(last.explain_check).toMatchObject({ ok: false, plan_version: 1, submitted_ok: false, changes: { files: 1, lines: null } });
    expect(gl().notesOf(GL, 307)).toHaveLength(1);
    expect(status(head)!.state).toBe("failed");
    // 方案档案里存了这一版的核对结果
    const v = (await call(env, "task_get", { task: `${P}#104` }, HUMAN)).data;
    expect(v.plan.explain_lint).toMatchObject({ ok: false });
    expect(v.gate.explain_check).toMatchObject({ ok: false, source: "gate", plan_version: 1, size: "one_screen" });
    expect(v.gate.missing).toEqual([expect.objectContaining({ kind: "explain" })]);
  });

  it("修好图解再交一版 → 自动重判变绿：status=success、同一条备注改成通过；task_get 有 explain_check 与 gitlab", async () => {
    tick();
    const good = minimalExplainHtml({ summary: "进入和退出时移时对外发通知。其余不变。", checks: ["C1"] });
    const lint = await call(env, "explain_lint", { task: `${P}#104`, explain_html: good }, agent("sess-104"));
    expect(lint.data).toMatchObject({ ok: true, size: "one_screen", changes: { files: 1 } });
    const p = await call(env, "plan_submit", { task: `${P}#104`, body: "在时移切换点发事件", impact_paths: ["src/timeshift/**"], explain_html: good }, agent("sess-104"));
    expect(p.data).toMatchObject({ version: 2, explain_lint: { ok: true }, regate: { result: "pass", mr_iid: 307, missing: 0 } });
    expect(status(head)).toMatchObject({ state: "success", description: expect.stringContaining("GIX 门：通过") });
    const notes = gl().notesOf(GL, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("**GIX 合入门**：通过");
    expect(gl().calls.filter((c) => c.method === "updateMrNote")).toHaveLength(2);
    const v = (await call(env, "task_get", { task: `${P}#104` }, HUMAN)).data;
    expect(v.gate).toMatchObject({ state: "pass", explain_check: { ok: true, source: "gate", plan_version: 2 }, gitlab: { ok: true, status: { ok: true, state: "success", sha: head }, note: { ok: true, action: "updated" } } });
    expect(v.plan_history.map((x: { explain_check: { ok: boolean } }) => x.explain_check.ok)).toEqual([false, true]);
    const ev = await env.db.query("select action from event where action in ('explain.lint','gate.gitlab_sync','gate.gitlab_failed') order by id");
    expect(ev.rows.map((r) => r.action)).toEqual(["gate.gitlab_sync", "explain.lint", "gate.gitlab_sync", "explain.lint", "gate.gitlab_sync"]);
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

describe("篇幅下限按 MR 实际改动核；名词表按项目配", () => {
  it("改了 6 个文件却交一屏版 → 门里「图解」缺项（篇幅太小）；交标准版夹具就不再报下限", async () => {
    const head = sha("c");
    const files = ["a", "b", "c", "d", "e", "f"].map((x) => `src/timeshift/${x}.ts`);
    const { A, task } = await setup(106, 309, head, files);
    gl().seedMrLines(GL, 309, 240);
    const p = await call(env, "plan_submit", { task, body: "x", impact_paths: ["src/timeshift/**"], explain_html: minimalExplainHtml({ checks: ["C1"] }) }, A);
    expect(p.data.explain_lint.problems).toEqual([expect.objectContaining({ kind: "size_floor", detail: expect.stringContaining("改动 6 个文件 / 240 行") })]);
    const g = await call(env, "gate_check", { project: P, mr_iid: 309 });
    expect(kindsOf(g)).toEqual(["explain"]);
    expect(g.data.explain_check).toMatchObject({ ok: false, changes: { files: 6, lines: 240 }, problems: [expect.objectContaining({ kind: "size_floor" })] });
    // 标准版夹具（引用 C1–C4）：检查项不在任务里 → 仍红，但不再是篇幅问题
    const std = readFileSync(path.join(FIX, "standard-ok.html"), "utf8");
    const p2 = await call(env, "plan_submit", { task, body: "x", impact_paths: ["src/timeshift/**"], explain_html: std }, A);
    expect(p2.data.explain_lint.problems.map((x: { kind: string }) => x.kind)).not.toContain("size_floor");
    expect(p2.data.explain_lint.problems).toContainEqual(expect.objectContaining({ kind: "ref", detail: expect.stringContaining("C2") }));
  });

  it("glossary_set（人）加词 → 图解用了这个词核对就报，带「改用」；reset 回默认表；智能体不能改", async () => {
    expect(await raw(env, "glossary_set", { project: P, add: [{ word: "起播", use: "开始播放" }] }, agent("x"))).toMatchObject({ ok: false });
    const s = await call(env, "glossary_set", { project: P, add: [{ word: "起播", use: "开始播放" }], remove: ["关口"] }, HUMAN);
    expect(s.data).toMatchObject({ is_default: false });
    expect(s.data.entries).toContainEqual({ word: "起播", use: "开始播放" });
    expect(s.data.entries.map((e: { word: string }) => e.word)).not.toContain("关口");
    const r = await call(env, "explain_lint", { project: P, explain_html: minimalExplainHtml({ summary: "起播快了。" }) });
    expect(r.data.problems).toEqual([{ kind: "term", word: "起播", use: "开始播放", detail: "用了技术名词「起播」，改用：开始播放" }]);
    // 默认表不认这个词
    expect((await call(env, "explain_lint", { explain_html: minimalExplainHtml({ summary: "起播快了。" }) })).data.ok).toBe(true);
    const g = await call(env, "glossary_get", { project: P });
    expect(g.data.count).toBe(s.data.count);
    const back = await call(env, "glossary_set", { project: P, reset: true }, HUMAN);
    expect(back.data.is_default).toBe(true);
  });
});
