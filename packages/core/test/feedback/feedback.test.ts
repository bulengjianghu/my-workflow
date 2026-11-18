import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { feedbackOf } from "../../src/modules/feedback/index.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 放行门追问 / 打回 / 开始判断校准（S7、S8；接口约定第 6 条）。
 * start_calibration 用到 P1 迁移 1007 的 plan_doc.phase / intent（已从 start/integration 合入）。
 */

const P = "media-platform";
const GL = "web/media-platform";
let env: TestEnv;
let pid: string;
const taskId = async (iid: number) => (await env.db.query<{ id: string }>("select id from task where project_id = $1 and issue_iid = $2", [pid, iid])).rows[0]!.id;

beforeAll(async () => {
  env = await createTestEnv("feedback");
  pid = (await seedProject(env, P)).id;
  for (const iid of [701, 702, 703, 704]) seedIssue(env, iid, { title: `任务 ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#701`, sessionId: "s701" }, agent("s701"));
  await call(env, "task_claim", { task: `${P}#702`, sessionId: "s702" }, agent("s702"));
  await call(env, "task_claim", { task: `${P}#703`, sessionId: "s703" }, agent("s703"));
  await call(env, "checks_upsert", { task: `${P}#701`, sessionId: "s701", checks: [{ name: "单测", category: "unit", criteria: { text: "全过" } }] }, agent("s701"));
});
afterAll(() => env.cleanup());

describe("追问 review_question / question_reply", () => {
  it("人追问生成 Q-n（每个项目一套），智能体不能调", async () => {
    const a = await call(env, "review_question", { project: P, task: "#701", text: "这个缓存为什么要 5 分钟？" }, HUMAN);
    expect(a.data.question).toBe("Q-1");
    expect(a.data.task).toBe(`${P}#701`);
    const b = await call(env, "review_question", { project: P, task: "#702", text: "回退怎么证明？", anchor: { kind: "file", ref: "src/a.ts" } }, HUMAN);
    expect(b.data.question).toBe("Q-2");
    expect(b.data.anchor).toEqual({ kind: "file", ref: "src/a.ts" });
    const e = await raw(env, "review_question", { project: P, task: "#701", text: "x" }, agent("s701"));
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.code).toBe("forbidden");
  });

  it("锚在检查项 / 方案版本上要真实存在", async () => {
    const ok = await call(env, "review_question", { project: P, task: "#702", text: "C1 测的是什么？", anchor: { kind: "check", ref: "c1" } }, HUMAN).catch((e) => e);
    expect(String(ok)).toContain("没有检查项"); // #702 没登记检查项
    const e1 = await raw(env, "review_question", { project: P, task: "#701", text: "?", anchor: { kind: "check", ref: "C99" } }, HUMAN);
    expect(e1.ok).toBe(false);
    if (!e1.ok) expect(e1.code).toBe("bad_input");
    const e2 = await raw(env, "review_question", { project: P, task: "#701", text: "?", anchor: { kind: "plan", ref: "3" } }, HUMAN);
    expect(e2.ok).toBe(false);
  });

  it("updates：领任务的智能体收到 kind=human_question 事件和未回答清单；别人的任务不推", async () => {
    const u = (await call(env, "updates", { project: P, sessionId: "s701" }, agent("s701"))).data;
    const ev = u.events.filter((x: { kind?: string }) => x.kind === "human_question");
    expect(ev.map((x: { payload: { question: string } }) => x.payload.question)).toEqual(["Q-1"]);
    expect(ev[0].text).toContain("人追问 Q-1");
    expect(u.questions).toEqual([expect.objectContaining({ kind: "human_question", question: "Q-1", task: `${P}#701`, text: "这个缓存为什么要 5 分钟？", by: "human:qingkong" })]);
    const other = (await call(env, "updates", { project: P, sessionId: "s702" }, agent("s702"))).data;
    expect(other.questions.map((x: { question: string }) => x.question)).toEqual(["Q-2"]);
  });

  it("智能体回答附证据；答过后不再出现在未回答清单；人在 updates 里看到回答；feedbackOf 取最新回答", async () => {
    const r = await call(env, "question_reply", { project: P, task: "#701", question: "q-1", sessionId: "s701", text: "上游 5 分钟刷新一次", refs: ["src/cache.ts:12", "src/cache.ts:12", " "] }, agent("s701"));
    expect(r.data).toMatchObject({ question: "Q-1", refs: ["src/cache.ts:12"], again: false });
    expect(r.data.hint).toBeUndefined();
    const noRefs = await call(env, "question_reply", { project: P, task: "#701", question: "Q-1", sessionId: "s701", text: "补充：见流水线" }, agent("s701"));
    expect(noRefs.data.again).toBe(true);
    expect(noRefs.data.hint).toContain("refs");

    const u = (await call(env, "updates", { project: P, sessionId: "s701" }, agent("s701"))).data;
    expect(u.questions).toEqual([]);
    const h = (await call(env, "updates", { project: P }, HUMAN)).data;
    expect(h.events.filter((x: { action: string }) => x.action === "question.reply").map((x: { text: string }) => x.text)).toEqual([
      expect.stringContaining("追问 Q-1 已回答"),
      expect.stringContaining("补充：见流水线"),
    ]);

    const f = await feedbackOf(env.db, await taskId(701));
    expect(f.questions).toHaveLength(1);
    expect(f.questions[0]).toMatchObject({ code: "Q-1", text: "这个缓存为什么要 5 分钟？", anchor: null, by: "human:qingkong", reply: { text: "补充：见流水线", refs: [], by: "agent:s701" } });
    expect(f.rejects).toEqual([]);
  });

  it("回答别的任务的追问编号报找不到", async () => {
    const e = await raw(env, "question_reply", { project: P, task: "#701", question: "Q-2", sessionId: "s701", text: "x" }, agent("s701"));
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.code).toBe("not_found");
  });
});

describe("打回 review_reject", () => {
  it("有 MR：记打回并在 MR 上另写一条备注，不动门备注", async () => {
    env.deps.ports.gitlab.seedMr(GL, { iid: 71, sha: "a".repeat(40) });
    const gate = await env.deps.ports.gitlab.addMrNote(GL, 71, "**GIX 合入门**：还不能合");
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id) values ($1, 71, $2)", [pid, await taskId(701)]);
    const r = await call(env, "review_reject", { project: P, task: "#701", reason: "unclear", text: "追问了还是不懂缓存怎么失效" }, HUMAN);
    expect(r.data).toMatchObject({ reason: "unclear", reason_label: "看不懂", mr_iid: 71, note: { ok: true } });
    const notes = env.deps.ports.gitlab.notesOf(GL, 71);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toEqual(gate);
    expect(notes[1]!.body).toContain("**GIX 打回**（看不懂）");
    expect(notes[1]!.body).toContain("追问了还是不懂缓存怎么失效");
    const f = await feedbackOf(env.db, await taskId(701));
    expect(f.rejects).toEqual([expect.objectContaining({ reason: "unclear", mr_iid: 71, by: "human:qingkong", note: { ok: true, id: String(notes[1]!.id), error: null } })]);
  });

  it("GitLab 写失败：打回照记，返回里说明", async () => {
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id) values ($1, 72, $2)", [pid, await taskId(702)]);
    const r = await call(env, "review_reject", { project: P, task: "#702", mr_iid: 72, reason: "direction", text: "要的是回看不是倍速" }, HUMAN);
    expect(r.data.note.ok).toBe(false);
    expect(r.data.note.error).toContain("不存在");
    expect(r.next.text).toContain("打回已记");
    const f = await feedbackOf(env.db, await taskId(702));
    expect(f.rejects).toEqual([expect.objectContaining({ reason: "direction", mr_iid: 72, note: expect.objectContaining({ ok: false }) })]);
    const ev = await env.db.query("select payload from event where action = 'review.reject' order by id");
    expect(ev.rows.map((x) => x.payload.reason)).toEqual(["unclear", "direction"]);
  });

  it("没登记 MR：只记打回；mr_iid 不属于本任务报错；智能体不能打回", async () => {
    const r = await call(env, "review_reject", { project: P, task: "#703", reason: "evidence", text: "没有真机证据" }, HUMAN);
    expect(r.data).toMatchObject({ mr_iid: null, note: { ok: false, skipped: true } });
    const e = await raw(env, "review_reject", { project: P, task: "#703", mr_iid: 71, reason: "other", text: "x" }, HUMAN);
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.code).toBe("bad_input");
    const a = await raw(env, "review_reject", { project: P, task: "#703", reason: "other", text: "x" }, agent("s701"));
    expect(a.ok).toBe(false);
  });

  it("领任务的智能体在 updates 里看到打回", async () => {
    const u = (await call(env, "updates", { project: P, sessionId: "s702" }, agent("s702"))).data;
    expect(u.events.map((x: { text: string }) => x.text)).toContain(`#702 被打回（方向不对，human:qingkong）：要的是回看不是倍速`);
  });
});

describe("打回挡门：记人工审核意见、门判过的重判、下结论后恢复", () => {
  const head = "e".repeat(40);
  const S = "s705";
  const gl = () => env.deps.ports.gitlab;
  const judge = async () => {
    env.clock.now = new Date(env.clock.now.getTime() + 60000);
    return call(env, "gate_check", { project: P, mr_iid: 705, auto_fetch: false });
  };
  beforeAll(async () => {
    seedIssue(env, 705, { title: "任务 705", path: GL });
    await call(env, "task_claim", { task: `${P}#705`, sessionId: S }, agent(S));
    await call(env, "checks_upsert", { task: `${P}#705`, checks: [{ name: "人工看", category: "manual", criteria: { text: "看一眼" } }] }, agent(S));
    gl().seedMr(GL, { iid: 705, sha: head });
    gl().seedMrChanges(GL, 705, ["src/a.ts"]);
    gl().seedPipeline(GL, { id: 7051, sha: head, ref: "feat", status: "success", web_url: "https://gitlab.fake/p/7051", created_at: "2026-11-18T00:00:00Z", source: "push" }, [
      { id: 705100, name: "unit", stage: "test", status: "success", pipeline_id: 7051, sha: head, web_url: "", finished_at: null },
    ]);
    await call(env, "round_report", { task: `${P}#705`, sessionId: S, done: "实现", mr_iid: 705, head_sha: head }, agent(S));
    await call(env, "evidence_fetch", { project: P, task: "#705", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
  });

  it("打回前门绿；打回后视图多一条未结论的人工意见，门自动重判变红（review_finding、who=agent）", async () => {
    expect((await judge()).data.result).toBe("pass");
    const r = await call(env, "review_reject", { project: P, task: "#705", reason: "direction", text: "要的是回看不是倍速" }, HUMAN);
    expect(r.data.finding).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.data.regate).toMatchObject({ mr_iid: 705, result: "fail" });
    expect(r.next.text).toContain("门已重判");

    const v = (await call(env, "task_get", { project: P, task: "#705" }, HUMAN)).data;
    const human = v.review_findings.filter((f: { by_kind: string }) => f.by_kind === "human");
    expect(human).toEqual([expect.objectContaining({ id: r.data.finding, conclusion: "open", by: "human:qingkong", text: expect.stringContaining("【人打回 · 方向不对】要的是回看不是倍速") })]);
    expect(v.feedback.rejects.at(-1)).toMatchObject({ reason: "direction", finding: { id: r.data.finding, conclusion: "open" } });

    const g = await call(env, "gate_check", { project: P, mr_iid: 705, auto_fetch: false });
    expect(g.data.result).not.toBe("pass");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "review_finding", ref: r.data.finding, who: "agent" })]);
  });

  it("同一原话再打回一次是新意见（不复用已下结论的那条）；智能体全部下结论后门恢复", async () => {
    const first = (await call(env, "task_get", { project: P, task: "#705" }, HUMAN)).data.feedback.rejects.at(-1).finding.id;
    await call(env, "review_finding_conclude", { project: P, finding: first, conclusion: "wont_fix", detail: "倍速是需求原文，已在 Q 里说明" }, agent(S));
    const again = await call(env, "review_reject", { project: P, task: "#705", reason: "direction", text: "要的是回看不是倍速" }, HUMAN);
    expect(again.data.finding).not.toBe(first);
    expect(again.data.regate.result).toBe("fail");
    await call(env, "review_finding_conclude", { project: P, finding: again.data.finding, conclusion: "fixed", fix_commit: head }, agent(S));
    expect((await judge()).data.result).toBe("pass");
    const f = await feedbackOf(env.db, await taskId(705));
    expect(f.rejects.map((x) => x.finding?.conclusion)).toEqual(["wont_fix", "fixed"]);
  });

  it("门没判过的任务不重判（regate = null），意见照记", async () => {
    const r = await call(env, "review_reject", { project: P, task: "#703", reason: "other", text: "再看看" }, HUMAN);
    expect(r.data.regate).toBeNull();
    const f = await feedbackOf(env.db, await taskId(703));
    expect(f.rejects.at(-1)!.finding).toMatchObject({ conclusion: "open" });
  });
});

describe("开始判断校准 start_calibration", () => {
  it("按第一版开始档案的 readiness 汇总方向打回比例", async () => {
    const doc = (tid: string, v: number, phase: string, readiness: string | null) =>
      env.db.query("insert into plan_doc(task_id, version, body, phase, intent, checks_baseline, created_by) values ($1, $2, '档案', $3, $4, $5, 'agent:x')", [
        tid, v, phase, readiness ? { statements: [], readiness, reason: "r" } : null, readiness ? JSON.stringify([]) : null,
      ]);
    await doc(await taskId(701), 1, "start", "ready"); // ready，打回 unclear
    await doc(await taskId(702), 1, "plan", null);
    await doc(await taskId(702), 2, "start", "ready"); // ready，打回 direction
    await doc(await taskId(702), 3, "start", "needs_alignment"); // 以第一版开始档案为准
    await call(env, "task_claim", { task: `${P}#704`, sessionId: "s704" }, agent("s704"));
    await doc(await taskId(704), 1, "start", "needs_alignment");

    const r = (await call(env, "start_calibration", { project: P }, HUMAN)).data;
    const by = Object.fromEntries(r.tasks.map((t: { task: string }) => [t.task, t]));
    expect(by[`${P}#701`]).toMatchObject({ readiness: "ready", start_version: 1, rejects: { total: 1, unclear: 1, direction: 0 } });
    expect(by[`${P}#702`]).toMatchObject({ readiness: "ready", start_version: 2, rejects: { total: 1, direction: 1 } });
    expect(by[`${P}#703`]).toMatchObject({ readiness: null, rejects: { evidence: 1 } });
    expect(by[`${P}#704`]).toMatchObject({ readiness: "needs_alignment", rejects: { total: 0 } });
    expect(r.summary).toEqual({
      ready: { tasks: 2, rejected_direction: 1, ratio: 0.5 },
      needs_alignment: { tasks: 1, rejected_direction: 0, ratio: 0 },
      no_start: { tasks: 2, rejected_direction: 1, ratio: 0.5 }, // #703（证据不足）、#705（上面打回挡门用例里的方向打回）
    });

    const later = (await call(env, "start_calibration", { project: P, since: "2099-01-01T00:00:00Z" }, HUMAN)).data;
    expect(later.tasks).toEqual([]);
    const e = await raw(env, "start_calibration", { project: P }, agent("s701"));
    expect(e.ok).toBe(false);
  });
});

describe("暴露面", () => {
  it("人用工具不进 MCP，question_reply 进", async () => {
    const { allTools } = await import("../../src/modules/registry.ts");
    const t = Object.fromEntries(allTools().map((x) => [x.name, x]));
    for (const n of ["review_question", "review_reject", "start_calibration"]) expect(t[n]!.expose).toEqual({ mcp: false });
    expect(t.question_reply!.expose).toBeUndefined();
  });
});
