import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { resetW2Hooks } from "../../src/modules/evidence/hooks.ts";
import { gateCheckTool } from "../../src/modules/gate/index.ts";
import { reviewAllow, reviewDone, reviewFindingAdd, reviewFindingConclude, reviewRun } from "../../src/modules/review/index.ts";
import { judge, failReasonOf } from "../../src/modules/review/converge.ts";
import { deriveBlockers } from "../../src/modules/task/blockers.ts";
import type { Actor } from "../../src/domain/actor.ts";
import type { ToolCtx } from "../../src/context.ts";
import type { ReviewerRequest } from "../../src/ports/reviewer.ts";
import { GL_PATH, seedTask, sha } from "../w2/seed.ts";

/**
 * gix#10023：交叉审核收敛。用例名里的 C1–C7 对应开工约定（K-60）的检查项，替跑命令按 `-t C<n>` 过滤。
 * 假审核者带 GIX 下发的审核会话号经工具记意见（带严重度等标签）、交回执。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("review_converge");
});
afterAll(async () => env.cleanup());
afterEach(() => resetW2Hooks());

const mcpAgent: Actor = { kind: "agent", id: "anonymous" };
const human: Actor = { kind: "human", id: "qingkong" };
type Def = Parameters<typeof invokeTool>[0];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (def: Def, input: unknown, ctx: ToolCtx): Promise<any> => {
  const r = await invokeTool(def, ctx, input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
const call = (def: Def, input: unknown, actor?: Actor) => ok(def, input, env.ctx(actor));

interface F {
  text: string;
  severity?: "critical" | "high" | "medium" | "low";
  category?: string;
  file?: string;
  regression?: boolean;
}
let mr = 400;
async function setup(code: string) {
  const mrIid = ++mr;
  const s = await seedTask(env, { task: code, mrIid, checks: [] });
  env.deps.ports.gitlab.seedMr(GL_PATH, { iid: mrIid, sha: sha("1") });
  await env.db.query("update project set local_repo_path = '/repo/h5player' where id = $1", [s.projectId]);
  await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,$3,'claude_code','claude-opus-5-5','hook','agent:x')", [
    s.projectId,
    s.taskId,
    `exec-${code}`,
  ]);
  return { ...s, mrIid, code };
}

/** 假审核者：逐条记带标签的意见再交回执；before 在交回执前跑（模拟旧数据等） */
const reviewer = (code: string, list: F[], before?: (ids: string[]) => Promise<void>) => async (req: ReviewerRequest) => {
  const ctx: ToolCtx = { deps: env.deps, actor: { kind: "agent", id: req.sessionId }, requestId: null };
  let batch: string | undefined;
  const ids: string[] = [];
  for (const f of list) {
    const r = await ok(
      reviewFindingAdd,
      { project: "h5player", task: code, text: f.text, by_kind: "model", by: "gpt-5.5", severity: f.severity ?? "high", category: f.category ?? "正确性", file: f.file ?? `src/${f.text}.ts`, regression: f.regression, ...(batch ? { batch } : {}) },
      ctx,
    );
    batch = r.data.batch;
    ids.push(r.data.finding);
  }
  await before?.(ids);
  await ok(reviewDone, { project: "h5player", task: code, findings: list.length, summary: `${list.length} 条` }, ctx);
  return { output: `${list.length} 条` };
};

const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));
const run = (s: { code: string }) => (tick(), call)(reviewRun, { project: "h5player", task: s.code, wait_seconds: 5, sessionId: `exec-${s.code}` }, mcpAgent);
const gate = async (s: { mrIid: number }) => (await call(gateCheckTool, { project: "h5player", mr_iid: s.mrIid })).data;
const reviewMissing = (g: { missing: Array<{ kind: string }> }) => g.missing.filter((m) => m.kind === "review_run" || m.kind === "review_finding");
/** 按意见修一处：推新头提交、给意见下「已改」 */
async function fix(s: { mrIid: number }, finding: string, n: string) {
  const id = `abc${n}${n}${n}f`;
  env.deps.ports.gitlab.seedCommit(GL_PATH, { id }, [s.mrIid]);
  await call(reviewFindingConclude, { project: "h5player", finding, conclusion: "fixed", fix_commit: id });
  env.deps.ports.gitlab.seedMr(GL_PATH, { iid: s.mrIid, sha: sha(n) });
}
const leadsOf = async (taskCode: string) =>
  (await env.db.query("select l.code, l.source_type from review_finding f join task t on t.id = f.task_id join lead l on l.id = f.lead_id where t.code = $1 order by l.no", [taskCode])).rows;

describe("交叉审核收敛（gix#10023）", () => {
  it("C1 第 2 轮只剩 1 条中 → 审核结果明说已收敛，门不因它要求再审", async () => {
    const s = await setup("R-501");
    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "空值没判", severity: "high" }]));
    const r1 = await run(s);
    expect(r1.data).toMatchObject({ status: "done", n: 1, converged: false });
    await fix(s, (await env.db.query("select id from review_finding where batch = $1", [r1.data.batches[0]])).rows[0]!.id, "2");

    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "日志措辞", severity: "medium" }]));
    const r2 = await run(s);
    expect(r2.data).toMatchObject({ status: "done", n: 2, kind: "round", converged: true, open: 0 });
    expect(r2.data.converge_text).toContain("不必再审");
    expect(r2.next.text).toContain("不必再审");
    const g = await gate(s);
    expect(reviewMissing(g)).toEqual([]);
    expect(g.attention.filter((a: { kind: string }) => a.kind === "review_run")).toEqual([]);
  });

  it("C2 停下时剩 2 条低 → 自动录成 2 条线索，门不再因它们缺项，头提交不变", async () => {
    const s = await setup("R-502");
    env.deps.ports.reviewer.script(reviewer(s.code, [
      { text: "变量名不清楚", severity: "low" },
      { text: "注释过时", severity: "low" },
    ]));
    const r = await run(s);
    expect(r.data).toMatchObject({ status: "done", converged: true, findings: 2, open: 0 });
    const leads = await leadsOf(s.code);
    expect(leads).toHaveLength(2);
    expect(leads.every((l: { source_type: string }) => l.source_type === "mr_review")).toBe(true);
    expect(r.data.converge.leads.map((x: { lead: string }) => x.lead)).toEqual(leads.map((l: { code: string }) => l.code));
    const concl = (await env.db.query("select f.conclusion from review_finding f join task t on t.id = f.task_id where t.code = $1", [s.code])).rows;
    expect(concl).toEqual([{ conclusion: "out_of_scope" }, { conclusion: "out_of_scope" }]);
    const g = await gate(s);
    expect(reviewMissing(g)).toEqual([]);
    expect(g.head_sha ?? sha("1")).toBe(sha("1")); // 没有新提交：头提交还是审核那一版
    expect(r.data.commit).toBe(sha("1"));
  });

  it("C3 第 1 轮 1 高 2 低 → 修 → 第 2 轮只审上一轮审过的提交到头提交，没有该挡的就明说已收敛", async () => {
    const s = await setup("R-503");
    env.deps.ports.reviewer.script(reviewer(s.code, [
      { text: "并发下重复写", severity: "high" },
      { text: "命名", severity: "low" },
      { text: "多余日志", severity: "low" },
    ]));
    const r1 = await run(s);
    expect(r1.data).toMatchObject({ converged: false, open: 3, base: null });
    expect(r1.data.converge.blocking).toHaveLength(1);
    const ids = (await env.db.query("select id, severity from review_finding where batch = $1 order by created_at", [r1.data.batches[0]])).rows;
    await fix(s, ids[0].id, "3");
    for (const x of ids.slice(1)) await call(reviewFindingConclude, { project: "h5player", finding: x.id, conclusion: "wont_fix", detail: "低，不改" });

    env.deps.ports.reviewer.script(reviewer(s.code, []));
    const r2 = await run(s);
    const prompt = env.deps.ports.reviewer.calls.at(-1)!.prompt;
    expect(prompt).toContain(`git diff ${sha("1")}..HEAD`);
    expect(prompt).not.toContain("...HEAD");
    expect(r2.data).toMatchObject({ n: 2, kind: "round", base: sha("1"), commit: sha("3"), converged: true });
    expect(r2.next.text).toContain("已收敛");
  });

  it("C4 同一文件同一类意见连续两轮 → 门上出归人的缺项「请你决定是否回开始门」；人放行接着修后消失", async () => {
    const s = await setup("R-504");
    const same = { severity: "high" as const, category: "并发", file: "src/queue.ts" };
    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "出队没加锁", ...same }]));
    const r1 = await run(s);
    await fix(s, (await env.db.query("select id from review_finding where batch = $1", [r1.data.batches[0]])).rows[0]!.id, "4");
    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "入队也没加锁", ...same }]));
    const r2 = await run(s);
    expect(r2.data).toMatchObject({ converged: false });
    expect(r2.data.converge.repeat).toEqual([{ file: "src/queue.ts", category: "并发" }]);
    expect(r2.next.waiting_on).toBe("human");
    const g = await gate(s);
    const m = g.missing.find((x: { kind: string; state?: string }) => x.kind === "review_run" && x.state === "repeat");
    expect(m).toMatchObject({ who: "human" });
    expect(m.hint).toContain("请你决定是否回开始门");
    // 审核 RV-03d4c8ef 第 2 条：人没决定之前，不能直接起下一轮把它盖掉
    const again = await invokeTool(reviewRun, env.ctx(mcpAgent), { project: "h5player", task: s.code, sessionId: `exec-${s.code}` });
    expect(again).toMatchObject({ ok: false, code: "conflict" });
    // 审核 RV-03d4c8ef 第 3 条：挡门项清单保留「重复问题」归人，不改成「重跑判门」
    const bs = deriveBlockers({ gate: { state: "fail", head_sha: sha("4"), judged_head_sha: sha("4"), missing: g.missing }, checks: null, review: { last: "done" } });
    expect(bs).toContainEqual(expect.objectContaining({ kind: "review_run", state: "repeat", who: "human" }));
    // 人决定接着修：放行再审一轮 → 这条缺项消失（意见本身仍要结论）
    tick();
    await call(reviewAllow, { project: "h5player", task: s.code, reason: "接着修" }, human);
    expect((await gate(s)).missing.filter((x: { state?: string }) => x.state === "repeat")).toEqual([]);
  });

  it("C5 收敛后再提交一处修复 → 门上缺「修复还没复核」；补的复核只含那段修复，复核完缺项消失", async () => {
    const s = await setup("R-505");
    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "提示文案不准", severity: "medium" }]));
    const r1 = await run(s);
    expect(r1.data.converged).toBe(true);
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: s.mrIid, sha: sha("5") }); // 收敛后智能体又顺手修了一处
    const g1 = await gate(s);
    const m = g1.missing.find((x: { kind: string }) => x.kind === "review_run");
    expect(m).toMatchObject({ state: "recheck", who: "agent" });
    expect(m.reason).toContain("还没复核");

    // 审核 RV-03d4c8ef 第 3 条：挡门项清单保留「补收尾复核」归智能体，不改成「重跑判门」
    const bs = deriveBlockers({ gate: { state: "fail", head_sha: sha("5"), judged_head_sha: sha("5"), missing: g1.missing }, checks: null, review: { last: "done" } });
    expect(bs).toContainEqual(expect.objectContaining({ kind: "review_run", state: "recheck", who: "agent", action: "补一次只看修复的收尾复核" }));
    env.deps.ports.reviewer.script(reviewer(s.code, []));
    const r2 = await run(s);
    const prompt = env.deps.ports.reviewer.calls.at(-1)!.prompt;
    expect(prompt).toContain("收尾复核");
    expect(prompt).toContain(`git diff ${sha("1")}..HEAD`);
    expect(r2.data).toMatchObject({ kind: "recheck", n: null, base: sha("1"), commit: sha("5"), converged: true, over_limit: false });
    expect(reviewMissing(await gate(s))).toEqual([]);
    // 复核不算轮数：下一次普通一轮仍是第 2 轮
    expect((await env.db.query("select count(*)::int as n from review_run r join task t on t.id = r.task_id where t.code = $1 and r.kind = 'round'", [s.code])).rows[0].n).toBe(1);
  });

  it("C6 假 codex 输出失败事件「Your workspace is out of credits」→ 门上原因写额度用完，并列出可换的审核者", async () => {
    const events = [
      JSON.stringify({ type: "thread.started", thread_id: "t1" }),
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({ type: "turn.failed", error: { message: "Your workspace is out of credits" } }),
    ].join("\n");
    expect(failReasonOf(events, "Reading prompt from stdin...")).toEqual({ text: "Your workspace is out of credits", env: true });
    const s = await setup("R-506");
    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stdout: events, stderr: "Reading prompt from stdin..." }));
    const r = await run(s);
    expect(r.data.status).toBe("failed");
    expect(r.data.error).toContain("额度用完");
    expect(r.data.error).toContain("Your workspace is out of credits");
    expect(r.data.error).toContain("能换的审核者：glm");
    const m = (await gate(s)).missing.find((x: { kind: string }) => x.kind === "review_run");
    expect(m).toMatchObject({ who: "human" });
    expect(m.reason).toContain("额度用完");
    expect(m.reason).toContain("能换的审核者");
  });

  it("C7 没有标签的旧意见仍能显示、下结论，判停时按「高」算", async () => {
    // 判停：没标签 = 高
    expect(judge([{ id: "a", text: "旧", conclusion: "open", severity: null, category: null, regression: null, file: null }], null)).toMatchObject({ converged: false, blocking: ["a"] });
    // 端到端：审核者记的意见在判停前被抹成旧数据（迁移前的意见没有标签）
    const s = await setup("R-507");
    env.deps.ports.reviewer.script(reviewer(s.code, [{ text: "旧意见", severity: "low" }], async (ids) => {
      await env.db.query("update review_finding set severity = null, category = null, file = null where id = any($1)", [ids]);
    }));
    const r = await run(s);
    expect(r.data).toMatchObject({ converged: false, open: 1 });
    const g = await gate(s);
    const f = g.missing.find((x: { kind: string }) => x.kind === "review_finding");
    expect(f.reason).toContain("旧意见");
    // 人工意见可以不带标签，照常记、照常下结论
    const h = await call(reviewFindingAdd, { project: "h5player", task: s.code, text: "人看到的问题", by_kind: "human", by: "qingkong" }, human);
    expect(h.data.severity ?? null).toBeNull();
    const c = await call(reviewFindingConclude, { project: "h5player", finding: h.data.finding, conclusion: "wont_fix", detail: "不影响" });
    expect(c.ok).toBe(true);
  });

  it("C1 GIX 拉起的审核者记意见必须带标签", async () => {
    const s = await setup("R-508");
    let res: unknown;
    env.deps.ports.reviewer.script(async (req) => {
      const ctx: ToolCtx = { deps: env.deps, actor: { kind: "agent", id: req.sessionId }, requestId: null };
      res = await invokeTool(reviewFindingAdd, ctx, { project: "h5player", task: s.code, text: "没标签", by_kind: "model", by: "gpt-5.5" });
      await ok(reviewDone, { project: "h5player", task: s.code, findings: 0, summary: "0" }, ctx);
      return {};
    });
    await run(s);
    expect(res).toMatchObject({ ok: false, code: "bad_input" });
    expect((res as { message: string }).message).toContain("severity");
  });
});
