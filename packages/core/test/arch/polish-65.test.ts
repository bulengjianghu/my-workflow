import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { runWrite } from "../../src/write/run-write.ts";
import { upsertProject } from "../../src/repo/project.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { awaitArchExec } from "../../src/modules/arch/decision.ts";
import { archiveMessage, closeDeskTask, postMergeCheck } from "../../src/modules/arch/post-merge.ts";
import { hasTaskTrailer, isRunnerCommit } from "../../src/modules/arch/desk-contract.ts";
import type { ArchStaleRequest } from "../../src/ports/arch.ts";
import { call, raw, HUMAN, agent, seedIssue } from "../w1/helpers.ts";

/**
 * 65 号裁决（交负责人前的收尾）：
 * - C-1 说明书类任务凭描述分支上带 GIX-Task 的提交收尾（round_report 的 desk_commits / 对账时执行机查到），同一刻再试一次归档；
 * - C-3 落盘失败的说明书请求：同一 request_id 再来 = 重新执行；卡上「再执行一次」（arch_decision_retry）；
 * - G-6 「等你」说明书组带「另有 N 条线索 / 任务在处理」的数。
 */

let env: TestEnv;
let projectId = "";
const A = agent("sess-d");
const ARCH = agent("arch-desk");
const GL = "web/h5player";
const sha = (c: string) => c.repeat(40);

const staleOne = (req: ArchStaleRequest) => ({
  step: { command: "arch stale", exit_code: 0, timed_out: false, spawn_error: null, duration_ms: 1, stdout: "", stderr: "" },
  json: { schemaVersion: 1, kind: "arch.stale", project: req.archProject, base: req.base, head: req.head, count: 1, modules: [{ id: "core.gate", name: "门的判定", reasons: ["description"], explainers: [], paths: ["src/gate/a.ts"] }] },
  arch_desk_commit: null,
  env_error: null,
});
const staleNone = (req: ArchStaleRequest) => ({ ...staleOne(req), json: { schemaVersion: 1, kind: "arch.stale", project: req.archProject, count: 0, modules: [] } });

beforeAll(async () => {
  env = await createTestEnv("arch_polish65");
  const p = await runWrite(env.db, { kind: "system", id: "t" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL, local_repo_path: "/repo/h5player" }));
  projectId = p.id;
  env.deps.config.archDesk = { url: "http://localhost:5720", projects: { h5player: "h5p" } };
});
afterAll(() => env.cleanup());

const taskRow = async (id: string) => (await env.db.query("select * from task where id = $1", [id])).rows[0];
const ref = (t: { issue_iid: number }) => `h5player#${t.issue_iid}`;

async function postMergeTask(mrIid: number): Promise<string> {
  env.deps.ports.arch.staleResult = staleOne;
  await postMergeCheck(env.deps, { projectId, mrIid, taskId: null, base: sha("1"), head: sha("2") });
  env.deps.ports.arch.staleResult = staleNone;
  return (await env.db.query("select new_task_id from post_merge_check where mr_iid = $1", [mrIid])).rows[0].new_task_id as string;
}

describe("C-1 说明书类任务收尾", () => {
  it("GIX-Task 这一行：整行相等才算；执行机自己的提交（GIX-Card / GIX-Design）认得出", () => {
    expect(hasTaskTrailer("说明书：x\n\nGIX-Task: h5player#81\n", "h5player#81")).toBe(true);
    expect(hasTaskTrailer("GIX-Task: h5player#81", "h5player#8")).toBe(false);
    expect(hasTaskTrailer("见 GIX-Task: h5player#81 那次", "h5player#81")).toBe(false);
    expect(isRunnerCommit("x\n\nGIX-Card: K-3\nGIX-Task: h5player#81")).toBe(true);
    expect(isRunnerCommit("x\n\nGIX-Task: h5player#81")).toBe(false);
    // 归档提交：收尾触发的不带 GIX-MR
    const m = archiveMessage("h5player", { mrIid: null, task: "h5player#90" }, "player-v2", ["h5player#90"]);
    expect(m).toContain("说明书任务 h5player#90 收尾后");
    expect(m).not.toContain("GIX-MR");
  });

  it("合入后自建的任务：汇报时描述分支上还没有 → 不动、告诉智能体怎么收尾；汇报带提交号 → 核过后 done，事件写明提交", async () => {
    const id = await postMergeTask(501);
    const t = await taskRow(id);
    expect(t).toMatchObject({ created_via: "post_merge", status: "open" });
    await call(env, "task_claim", { task: ref(t), sessionId: "sess-d" }, A);
    const r1 = await call(env, "round_report", { task: ref(t), sessionId: "sess-d", done: "改了描述，还没提交" }, A);
    expect(r1.data.desk_close).toMatchObject({ desk: true, done: false });
    expect(r1.next.text).toContain(`GIX-Task: ${ref(t)}`);
    expect(r1.next.text).not.toContain("还没登记合入请求");
    expect((await taskRow(id)).status).toBe("open");

    // 汇报的提交号：一个不在描述分支上、一个没有这一行 → 都不认
    env.deps.ports.arch.deskCommits.push({ sha: sha("b"), message: "说明书：顺手改了别的" });
    await call(env, "task_claim", { task: ref(t), sessionId: "sess-d" }, A); // 汇报结束一段，再汇报要再领
    const r2 = await call(env, "round_report", { task: ref(t), sessionId: "sess-d", done: "提交了", desk_commits: ["cccccccc", "bbbbbbbb"] }, A);
    expect(r2.data.desk_close).toMatchObject({ desk: true, done: false });
    expect(r2.data.desk_close.rejected.map((x: { why: string }) => x.why)).toEqual(["描述分支上没有这个提交", `提交说明里没有「GIX-Task: ${ref(t)}」这一行`]);

    env.deps.ports.arch.deskCommits.push({ sha: sha("e"), message: `说明书：更新「门的判定」的描述\n\nGIX-Task: ${ref(t)}\n` });
    await call(env, "task_claim", { task: ref(t), sessionId: "sess-d" }, A);
    const r3 = await call(env, "round_report", { task: ref(t), sessionId: "sess-d", done: "提交了", desk_commits: ["eeeeeeee"] }, A);
    expect(r3.data.desk_close).toMatchObject({ desk: true, done: true, commit: sha("e"), branch: "fusion/main" });
    expect(env.deps.ports.arch.taskCommitted.at(-1)).toEqual({ archProject: "h5p", task: ref(t), commits: ["eeeeeeee"] });
    expect((await taskRow(id)).status).toBe("done");
    const ev = (await env.db.query("select actor, payload from event where action = 'task.status' and subject_id = $1 order by id desc limit 1", [id])).rows[0];
    expect(ev.payload).toMatchObject({ from: "open", to: "done" });
    expect(ev.payload.reason).toContain(`${sha("e").slice(0, 8)} 带 GIX-Task: ${ref(t)}（智能体汇报）`);
    const done = (await env.db.query("select actor, payload from event where action = 'arch.desk_task_done' and subject_id = $1", [id])).rows[0];
    expect(done).toMatchObject({ actor: "agent:sess-d", payload: { task: ref(t), commit: sha("e"), via: "report" } });
    // 再汇报 / 再查：不重复改
    expect(await closeDeskTask(env.deps, id, { via: "runner" })).toMatchObject({ desk: true, done: true, text: "任务已是 done" });
  });

  it("对账时执行机在描述分支上查到 → done；执行机自己的落盘提交（GIX-Card）不算", async () => {
    const id = await postMergeTask(502);
    const t = await taskRow(id);
    env.deps.ports.arch.deskCommits.push({ sha: sha("7"), message: `说明书：确认归属\n\nGIX-Card: K-9\nGIX-Task: ${ref(t)}\n` });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    expect((await taskRow(id)).status).toBe("open");
    env.deps.ports.arch.deskCommits.push({ sha: sha("8"), message: `说明书：补描述\n\nGIX-Task: ${ref(t)}\n` });
    const out = await reconcileAll(env.deps, {}, { project: "h5player" });
    expect(out[0]!.desk_closed).toEqual([{ task: ref(t), commit: sha("8") }]);
    expect((await taskRow(id)).status).toBe("done");
    const done = (await env.db.query("select actor, payload from event where action = 'arch.desk_task_done' and subject_id = $1", [id])).rows[0];
    expect(done).toMatchObject({ actor: "system:runner", payload: { via: "runner", commit: sha("8") } });
  });

  it("执行机没查成：任务不动，汇报里写原因", async () => {
    const id = await postMergeTask(503);
    env.deps.ports.arch.taskCommitsResult = () => ({ repo: null, branch: null, commits: [], rejected: [], error: "执行机环境没有 ARCH_DESK" });
    const r = await closeDeskTask(env.deps, id, { via: "runner" });
    env.deps.ports.arch.taskCommitsResult = null;
    expect(r).toMatchObject({ desk: true, done: false });
    expect(r.text).toContain("ARCH_DESK");
    expect((await taskRow(id)).status).toBe("open");
  });

  it("R3 立项、改在描述仓库的任务：对账不自己找，只认汇报的提交号；收尾后设计的任务都齐了 → 同一刻试归档（不带 GIX-MR）", async () => {
    const lead = (await call(env, "arch_lead_record", { schemaVersion: 1, request_id: "h5p:design:desc-a", type: "design", project: "h5player", title: "补描述", text: "按设计拆任务", source: { archProject: "h5p", design: "desc-v1@2" } }, ARCH)).data.lead;
    seedIssue(env, 90, { title: "补设计 desc-v1 的描述" });
    await call(env, "task_open", { task: "#90" });
    const id = (await env.db.query("select id from task where issue_iid = 90")).rows[0].id as string;
    await env.db.query("update lead set status = 'merged', merged_into = $2 where code = $1", [lead, id]);
    env.deps.ports.arch.deskCommits.push({ sha: sha("9"), message: "说明书：补 desc-v1\n\nGIX-Task: h5player#90\n" });
    await reconcileAll(env.deps, {}, { project: "h5player" });
    expect((await taskRow(id)).status).toBe("open");
    expect(await closeDeskTask(env.deps, id, { via: "report" })).toMatchObject({ desk: true, done: false, text: expect.stringContaining("desk_commits") });

    const n0 = env.deps.ports.arch.archived.length;
    await call(env, "task_claim", { task: "h5player#90", sessionId: "sess-d" }, A);
    const r = await call(env, "round_report", { task: "h5player#90", sessionId: "sess-d", done: "描述补完", desk_commits: ["99999999"] }, A);
    expect(r.data.desk_close).toMatchObject({ desk: true, done: true, commit: sha("9") });
    expect((await taskRow(id)).status).toBe("done");
    const ar = env.deps.ports.arch.archived.slice(n0);
    expect(ar).toHaveLength(1);
    expect(ar[0]).toMatchObject({ archProject: "h5p", design: "desc-v1" });
    expect(ar[0]!.message).toContain("说明书任务 h5player#90 收尾后");
    expect(ar[0]!.message).toContain("GIX-Task: h5player#90");
    expect(ar[0]!.message).not.toContain("GIX-MR");
    const row = (await env.db.query("select * from arch_design_archive where design = 'desc-v1'")).rows[0];
    expect(row).toMatchObject({ status: "archived", last_mr_iid: null });
    const ev = (await env.db.query("select payload from event where action = 'arch.design_archive' order by id desc limit 1")).rows[0];
    expect(ev.payload).toMatchObject({ design: "desc-v1", mr_iid: null, task: "h5player#90", ok: true });
  });

  it("有合入请求的、或不是说明书来源的任务：不当说明书类任务（汇报照旧提示合入请求）", async () => {
    seedIssue(env, 91, { title: "普通任务" });
    await call(env, "task_open", { task: "#91" });
    const id = (await env.db.query("select id from task where issue_iid = 91")).rows[0].id as string;
    expect(await closeDeskTask(env.deps, id, { via: "report", commits: ["eeeeeeee"] })).toMatchObject({ desk: false, done: false });
    await call(env, "task_claim", { task: "h5player#91", sessionId: "sess-d" }, A);
    const r = await call(env, "round_report", { task: "h5player#91", sessionId: "sess-d", done: "做了" }, A);
    expect(r.data.desk_close).toBeUndefined();
    expect(r.next.text).toContain("还没登记合入请求");
    // 合入后自建、但开了合入请求：按合入请求收尾
    const pm = await postMergeTask(504);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, source_branch, head_sha, state, updated_at) values ($1, 604, $2, 'b', $3, 'opened', now())", [projectId, pm, sha("4")]);
    expect(await closeDeskTask(env.deps, pm, { via: "runner" })).toMatchObject({ desk: false });
  });
});

describe("C-3 落盘失败后再执行一次", () => {
  const req = (o: Record<string, unknown> = {}) => ({
    schemaVersion: 1, request_id: "h5p:confirm_owned:c3c3c3c3c3c3", type: "confirm_owned", project: "h5p", repo: "h5player", title: "登记「门」的描述",
    situation: "人改了描述", files: [{ path: "modules/a.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n" }], ...o,
  });
  const fail = (code: "outside" | "diff") => () => ({ commands: [], steps: [], repo: "d", branch: "fusion/main", commit: null, exit: null, files: [], error: { code, message: code === "diff" ? "modules/a.yaml 在出卡之后又改过" : "卡外还有未确认的改动：b.yaml" } });
  const ok = () => ({ commands: ["npm run arch -- own"], steps: [], repo: "d", branch: "fusion/main", commit: sha("a"), exit: 0, files: ["model/h5p/modules/a.yaml"], error: null });

  it("同一 request_id 重发：原请求落盘失败 → 重新排队执行（不回 duplicate）；成功后再发回 duplicate", async () => {
    env.deps.ports.arch.applyResult = fail("outside");
    const r = await call(env, "arch_decision_request", req(), ARCH);
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    const n0 = env.deps.ports.arch.applied.length;
    // 还没修好：再发一次 → 重跑一次、还是失败
    const again = await call(env, "arch_decision_request", req(), ARCH);
    expect(again.data).toMatchObject({ card: r.data.card, duplicate: false, requeued: true });
    await awaitArchExec();
    expect(env.deps.ports.arch.applied.length).toBe(n0 + 1);
    let g = await call(env, "arch_decision_get", { request_id: req().request_id }, ARCH);
    expect(g.data).toMatchObject({ exec_status: "failed", exec: { retries: 1 } });
    // 修好了：再发 → 落盘成功
    env.deps.ports.arch.applyResult = ok;
    expect((await call(env, "arch_decision_request", req(), ARCH)).data).toMatchObject({ duplicate: false, requeued: true });
    await awaitArchExec();
    g = await call(env, "arch_decision_get", { request_id: req().request_id }, ARCH);
    expect(g.data).toMatchObject({ exec_status: "done", exec: { commit: sha("a"), retries: 2 } });
    expect((await call(env, "card_get", { card: r.data.card }, HUMAN)).data.arch.exec).toMatchObject({ ok: true, commit: sha("a") });
    // 成功之后同一 request_id：照旧 duplicate，不再执行
    expect((await call(env, "arch_decision_request", req(), ARCH)).data).toMatchObject({ duplicate: true });
    await awaitArchExec();
    expect(env.deps.ports.arch.applied.length).toBe(n0 + 2);
    const ev = await env.db.query("select actor, payload from event where action = 'arch.decision_retry' order by id");
    expect(ev.rows.map((x: { payload: { how: string; retry: number } }) => [x.payload.how, x.payload.retry])).toEqual([["resend", 1], ["resend", 2]]);
    expect(ev.rows[0].actor).toBe("agent:arch-desk");
  });

  it("卡上「再执行一次」：只许人；落盘失败才能点；diff 对不上的不重跑、要架构台另发", async () => {
    env.deps.ports.arch.applyResult = fail("outside");
    const r = await call(env, "arch_decision_request", req({ request_id: "h5p:confirm_owned:btnbtnbtnbtn" }), ARCH);
    // 还没决定：不能点
    expect(await raw(env, "arch_decision_retry", { card: r.data.card }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    expect(await raw(env, "arch_decision_retry", { card: r.data.card }, ARCH)).toMatchObject({ ok: false });
    env.deps.ports.arch.applyResult = ok;
    const x = await call(env, "arch_decision_retry", { card: r.data.card.toLowerCase(), project: "h5player" }, HUMAN);
    expect(x.data).toMatchObject({ card: r.data.card, requeued: true });
    await awaitArchExec();
    expect((await call(env, "arch_decision_get", { request_id: "h5p:confirm_owned:btnbtnbtnbtn" }, ARCH)).data).toMatchObject({ exec_status: "done" });
    const ev = (await env.db.query("select actor, payload from event where action = 'arch.decision_retry' order by id desc limit 1")).rows[0];
    expect(ev).toMatchObject({ actor: "human:qingkong", payload: { how: "button", retry: 1, previous: { code: "outside" } } });
    // 成功了再点：不是落盘失败
    expect(await raw(env, "arch_decision_retry", { card: r.data.card }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });

    // diff 对不上：卡上标不能重跑；重发同一 request_id 也只回 duplicate；按钮报错
    env.deps.ports.arch.applyResult = fail("diff");
    const d = await call(env, "arch_decision_request", req({ request_id: "h5p:confirm_owned:diffdiffdiff" }), ARCH);
    await call(env, "card_decide", { card: d.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    expect((await call(env, "card_get", { card: d.data.card }, HUMAN)).data.arch.exec).toMatchObject({ ok: false, code: "diff", retryable: false });
    expect((await call(env, "arch_decision_request", req({ request_id: "h5p:confirm_owned:diffdiffdiff" }), ARCH)).data).toMatchObject({ duplicate: true });
    expect(await raw(env, "arch_decision_retry", { card: d.data.card }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    const w = await call(env, "waiting_list", {}, HUMAN);
    const it0 = w.data.groups.find((g: { id: string }) => g.id === "arch").items.find((i: { card: string }) => i.card === d.data.card);
    expect(it0).toMatchObject({ pill: "说明书 · 落盘失败", act: "看原因" });
    expect(it0.sub).toContain("要架构台按现在的改动重发请求");
  });

  it("arch_decision_retry 不暴露给 MCP", async () => {
    const { allTools } = await import("../../src/modules/registry.ts");
    const t = allTools().find((x: { name: string }) => x.name === "arch_decision_retry");
    expect(t?.expose?.mcp).toBe(false);
    expect(t?.actors).toEqual(["human"]);
  });
});

describe("G-6 「等你」说明书组底部的数", () => {
  it("说明书组带 more：架构台记的待立项线索 + 还开着的说明书任务，按架构台项目分；和角标同口径", async () => {
    const w = await call(env, "waiting_list", {}, HUMAN);
    const g = w.data.groups.find((x: { id: string }) => x.id === "arch");
    const p = await call(env, "arch_pending", { archProject: "h5p" }, ARCH);
    expect(g.more).toMatchObject({ leads: p.data.breakdown.leads, tasks: p.data.breakdown.tasks });
    expect(g.more.by_arch.h5p).toEqual({ leads: p.data.breakdown.leads, tasks: p.data.breakdown.tasks });
    expect(p.data.breakdown.tasks).toBeGreaterThan(0);
    expect(p.data.breakdown.cards).toBe(g.items.filter((i: { arch: string }) => i.arch === "h5p").length);
    // 别的组没有 more
    expect(w.data.groups.find((x: { id: string }) => x.id === "start").more).toBeUndefined();
  });
});
