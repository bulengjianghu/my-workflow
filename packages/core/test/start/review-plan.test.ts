import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { configuredText, nonTestLines, planText, suggestReview } from "../../src/modules/review/plan.ts";
import { awaitReview } from "../../src/modules/review/run.ts";
import type { ReviewerRequest } from "../../src/ports/reviewer.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10016（K-37）：交叉审核的「怎么审」由人在开始门配——审不审、几轮、每轮模型和推理强度、给审核者的提示；
 * GIX 按风险预填建议，项目可设默认，单个任务覆盖；免审不拉起审核者、合入门不报审核缺项、放行门写明是人免的；每次审核记下谁配的、第几轮、模型、强度。
 */

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const changes = (n: number) => JSON.parse(readFileSync(path.join(FIX, `changes-gix-${n}.json`), "utf8")) as Array<{ path: string; added: number | null; removed: number | null }>;

let env: TestEnv;
const A = agent("exec-10016");
const GL = "web/h5player";
const sha = (c: string) => c.repeat(40).slice(0, 40);
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

/** 需要对齐的开始档案：一条智能体定的（审核提示词里要点出来）；预计改动碰数据库表（GIX 建议加强） */
const intent = (n: number) => ({
  line: `任务 ${n}：改一处判断`,
  cost: { size: "约半天", hard: [] },
  statements: [
    { part: "now", text: `现在 ${n} 的判断不对`, source: { kind: "issue", ref: "原文" } },
    { part: "goal", text: "判断改对", source: { kind: "inferred" } },
    { part: "how", text: "超过 1 秒算卡住", source: { kind: "agent", why: "常见做法；以后改一个常数" } },
  ],
  readiness: "needs_alignment",
  reason: "要人确认目标",
});

async function openTask(n: number, paths: string[]) {
  seedIssue(env, n, { title: `任务 ${n}` });
  await call(env, "task_open", { task: `#${n}` });
  await call(env, "task_claim", { task: `h5player#${n}`, sessionId: A.id }, A);
  const s = await call(env, "plan_submit", { task: `#${n}`, project: "h5player", phase: "start", intent: intent(n), impact_paths: paths, sessionId: A.id }, A);
  return s.data.start_card as string;
}

/** 合入请求登记 + 执行者是 Claude（审核默认 codex） */
async function withMr(n: number) {
  env.deps.ports.gitlab.seedMr(GL, { iid: n, sha: sha(String(n % 10)) });
  await call(env, "round_report", { task: `h5player#${n}`, sessionId: A.id, done: "做完", mr_iid: n, source_branch: `b${n}`, head_sha: sha(String(n % 10)) }, A);
  const t = (await env.db.query("select id, project_id from task where issue_iid = $1", [n])).rows[0];
  await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,$3,'claude_code','claude-opus-5-5','hook','agent:x')", [t.project_id, t.id, `trail-${n}`]);
}

const contract = async (n: number) => (await call(env, "task_get", { task: `h5player#${n}`, detail: "full" }, HUMAN)).data;

beforeAll(async () => {
  env = await createTestEnv("review_plan");
  await seedProject(env);
  await env.db.query("update project set local_repo_path = '/repo/h5player' where key = 'h5player'");
});
afterAll(() => env.cleanup());

describe("GIX 按改动风险算建议档位", () => {
  it("拿 gix#10013 / gix#10014 的真实改动算：10013 标准；10014 加强，依据写出「改了数据库表、技能」", () => {
    const a = suggestReview({ paths: changes(10013).map((x) => x.path), lines: nonTestLines(changes(10013)) });
    expect(a).toMatchObject({ tier: "standard", plan: { mode: "review", rounds: [{}, {}] } });
    const b = suggestReview({ paths: changes(10014).map((x) => x.path), lines: nonTestLines(changes(10014)) });
    expect(b.tier).toBe("strong");
    expect(b.reasons[0]).toBe("改了数据库表、技能");
    expect(b.plan).toEqual({ mode: "review", rounds: [{ effort: "max" }, {}] });
  });

  it("只改文档 → 免审；约定里写了难撤回动作 / 去掉测试超过 800 行 → 加强；不知道改哪 → 标准", () => {
    expect(suggestReview({ paths: ["docs/a.md", "README.md"] })).toMatchObject({ tier: "skip", reasons: ["只改文档，没有代码改动"] });
    expect(suggestReview({ paths: ["src/a.ts"], hard: ["对外接口：改返回格式"] }).reasons).toEqual(["开工约定里写了难撤回动作：对外接口：改返回格式"]);
    expect(suggestReview({ paths: ["src/a.ts"], lines: nonTestLines([{ path: "src/a.ts", added: 700, removed: 200 }, { path: "test/a.test.ts", added: 900, removed: 0 }]) }).tier).toBe("strong");
    expect(suggestReview({ paths: ["src/a.ts"], lines: nonTestLines([{ path: "src/a.ts", added: 100, removed: 0 }, { path: "src/__tests__/a.test.ts", added: 900, removed: 0 }]) }).tier).toBe("standard");
    expect(suggestReview({ paths: [] })).toMatchObject({ tier: "standard" });
    // 对外接口只认接口定义文件：改路由实现不算，改 openapi 算
    expect(suggestReview({ paths: ["packages/server/src/routes/mcp.ts"] }).tier).toBe("standard");
    expect(suggestReview({ paths: ["api/openapi.yaml"] })).toMatchObject({ tier: "strong", reasons: ["改了对外接口"] });
    expect(planText({ mode: "review", rounds: [{ reviewer: "codex", effort: "max" }, { reviewer: "codex", effort: "medium" }] })).toBe("审 2 轮：第 1 轮 Codex · 强度最高；第 2 轮 Codex · 强度中");
  });
});

describe("项目默认免审（gix 选的方向）：开始门预填免审并显示 GIX 建议；确认后不拉起审核者、合入门不报缺项、放行门写明是人免的", () => {
  it("没设项目默认：卡上预填 GIX 建议（改了数据库表 → 加强）", async () => {
    const card = await openTask(9101, ["src/a.ts", "migrations/0001_x.sql"]);
    const g = (await call(env, "card_get", { card }, HUMAN)).data;
    expect(g.start.review.prefill).toMatchObject({ mode: "review", by: "gix", rounds: [{ effort: "max" }, {}], suggestion: { tier: "strong", reasons: ["改了数据库表"] }, project_default: null });
    expect(g.start.review.options).toHaveProperty("codex");
    expect(g.start.review.text).toBe("审 2 轮：第 1 轮 默认审核者 · 强度最高；第 2 轮 默认审核者（GIX 建议）");
  });

  it("人设项目默认免审（只给人）；新出的开始门卡预填免审，GIX 建议不同时两者都显示", async () => {
    expect(await raw(env, "review_policy", { project: "h5player", policy: { mode: "skip" } }, A)).toMatchObject({ ok: false });
    const p = await call(env, "review_policy", { project: "h5player", policy: { mode: "skip", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    expect(p.data.policy).toEqual({ mode: "skip", rounds: [] });
    expect((await call(env, "review_policy", { project: "h5player" }, HUMAN)).data).toMatchObject({ text: "免审，你自己把关" });
    const card = await openTask(9102, ["src/a.ts", "migrations/0002_y.sql"]);
    const r = (await call(env, "card_get", { card }, HUMAN)).data.start.review;
    expect(r.prefill).toMatchObject({ mode: "skip", by: "project", project_default: { mode: "skip" }, suggestion: { tier: "strong" } });
    expect(r.text).toBe("免审，你自己把关（项目默认）；GIX 建议加强（改了数据库表）");
    // 不动「怎么审」直接确认 → 约定里就是项目默认的免审
    await call(env, "card_decide", { card, decision: "confirm", via: "ui" }, HUMAN);
    const v = await contract(9102);
    expect(v.start_contract).toMatchObject({ status: "confirmed", review: { mode: "skip", by: "project" } });
    // 合入前：review_run 不拉起审核者；合入门不报审核缺项；放行门写明是开始门确认的免审
    await withMr(9102);
    const calls = env.deps.ports.reviewer.calls.length;
    const e = await raw(env, "review_run", { project: "h5player", task: "h5player#9102", sessionId: A.id }, A);
    expect(e).toMatchObject({ ok: false, code: "review_skipped" });
    expect(env.deps.ports.reviewer.calls.length).toBe(calls);
    const gate = await call(env, "gate_check", { project: "h5player", mr_iid: 9102 }, A);
    expect(gate.data.missing.filter((m: { kind: string }) => m.kind.startsWith("review"))).toEqual([]);
    const after = await contract(9102);
    expect(after.review_summary).toMatchObject({ state: "waived", waived_by: "human", text: "你在开始门确认了项目默认的免审、自己把关", plan_text: "免审，你自己把关（项目默认）；GIX 建议加强（改了数据库表）" });
  });

  it("单个任务在开始门改成要审 → 按任务的来（你配的）；免审的人选择压过 GIX 建议", async () => {
    const card = await openTask(9103, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{}] } }, HUMAN);
    expect((await contract(9103)).start_contract.review).toMatchObject({ mode: "review", by: "human", project_default: { mode: "skip" }, rounds: [{}] });
  });
});

describe("人配「两轮：第 1 轮 Codex 最高强度、第 2 轮 Codex 中等」+ 一段提示", () => {
  const plan = { mode: "review", rounds: [{ reviewer: "codex", effort: "max" }, { reviewer: "codex", effort: "medium" }], note: "重点看撤销确认之后重开卡的状态" };

  it("和执行者同一种 → 拒；能设的才收；确认后开工约定里就是这份（你配的）", async () => {
    await call(env, "review_policy", { project: "h5player", policy: null }, HUMAN);
    const card = await openTask(9104, ["src/a.ts"]);
    // 卡上看得到执行者种类（领任务时记下的 / 执行记录）；这里执行者还认不出，拉起那一刻再拦
    expect(await raw(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "glm", effort: "max" }] } }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ model: "gpt-x" }] } }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: plan }, HUMAN);
    const c = (await contract(9104)).start_contract;
    expect(c.review).toMatchObject({ ...plan, by: "human", suggestion: { tier: "standard" } });
    expect(c.review_text).toContain("审 2 轮：第 1 轮 Codex · 强度最高；第 2 轮 Codex · 强度中；带一段给审核者的提示（你配的）");
  });

  it("第 1、2 轮的拉起带着配的模型和强度，提示词里有人写的那段和开工约定里的重点；第 3 轮只提示「超出你设的 2 轮」不拦；每次审核记下谁配的、第几轮、强度", async () => {
    await withMr(9104);
    // 智能体不能自己换掉人配的审核者
    expect(await raw(env, "review_run", { project: "h5player", task: "h5player#9104", sessionId: A.id, reviewer: "glm" }, A)).toMatchObject({ ok: false, code: "bad_input" });
    // 智能体也不能自己免掉
    expect(await raw(env, "review_skip", { task: "h5player#9104", sessionId: A.id, reason: "很简单" }, A)).toMatchObject({ ok: false, code: "bad_input" });
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      const ctx = { deps: env.deps, actor: { kind: "agent" as const, id: req.sessionId }, requestId: null };
      const { invokeTool } = await import("../../src/tools/invoke.ts");
      const { reviewDone } = await import("../../src/modules/review/index.ts");
      await invokeTool(reviewDone, ctx, { project: "h5player", task: "h5player#9104", findings: 0, summary: "没有阻塞问题" });
      return { output: "没有阻塞问题" };
    });
    const runs = [];
    for (let k = 0; k < 3; k++) {
      tick();
      const r = await call(env, "review_run", { project: "h5player", task: "h5player#9104", sessionId: A.id }, A);
      await awaitReview(r.data.run_id, 5000);
      runs.push({ r, req: env.deps.ports.reviewer.calls.at(-1)! });
    }
    expect(runs.map((x) => [x.req.reviewer, x.req.effort])).toEqual([["codex", "max"], ["codex", "medium"], ["codex", "medium"]]);
    const p1 = runs[0]!.req.prompt;
    expect(p1).toContain("人在开始门给你的提示：重点看撤销确认之后重开卡的状态");
    expect(p1).toContain("智能体自己定的取舍");
    expect(p1).toContain("超过 1 秒算卡住");
    expect(runs[0]!.r.data).toMatchObject({ n: 1, configured_by: "human", effort: "max", plan_rounds: 2, limit: 2, over_limit: false });
    expect(runs[2]!.r.data).toMatchObject({ n: 3, over_limit: true });
    expect(runs[2]!.r.next.text).toContain("超出你设的 2 轮");
    const v = await contract(9104);
    expect(v.review_runs.map((x: { run_text: string }) => x.run_text)).toEqual(["第 1 轮 Codex · 强度最高（你配的）", "第 2 轮 Codex · 强度中（你配的）", "第 3 轮 Codex · 强度中（你配的）"]);
    expect(v.review_summary.runs).toHaveLength(3);
    // 三轮都没提意见：也算审过（以前按意见批次数，会显示成「没做换模型审核」）
    expect(v.review_summary).toMatchObject({ state: "done", rounds: 3, text: "换模型审过 3 轮，没有阻塞问题" });
  });
});

describe("开工后改审法只能走回开始门", () => {
  it("start_back 选项带 review：授权前按原审法；授权后约定里的审法换成新的（你配的）", async () => {
    const card = await openTask(9105, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    const b = await call(env, "start_back", {
      task: "h5player#9105", sessionId: A.id, case: "scope", title: "改成免审", situation: "人说 MVP 阶段要快",
      options: [
        { id: "A", label: "改成免审", effect: "不再拉起审核者", cons: "少一双眼睛", after: "免审，你自己把关", review: { mode: "skip" } },
        { id: "B", label: "不改", effect: "照原审法", cons: "慢一点", after: "照旧" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "人要快" },
    }, A);
    expect((await contract(9105)).start_contract.review).toMatchObject({ mode: "review" });
    await call(env, "card_decide", { card: b.data.card, decision: "confirm", via: "ui", answers: { q: "A" } }, HUMAN);
    const c = (await contract(9105)).start_contract;
    expect(c.review).toMatchObject({ mode: "skip", by: "human" });
    expect(configuredText(c.review)).toContain("免审，你自己把关（你配的）");
  });

  it("智能体确认后再交的开始档案改不了审法（约定以确认那版为准）", async () => {
    const card = await openTask(9106, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "skip" } }, HUMAN);
    await call(env, "plan_submit", { task: "#9106", project: "h5player", phase: "start", intent: { ...intent(9106), readiness: "ready", reason: "照抄" }, impact_paths: ["migrations/x.sql"], sessionId: A.id }, A);
    expect((await contract(9106)).start_contract.review).toMatchObject({ mode: "skip", by: "human" });
  });
});

describe("旧任务（约定里没有审法）按今天的规则", () => {
  it("没有开始档案的任务：review_summary 没有 plan_text；review_skip 照旧可用", async () => {
    seedIssue(env, 9107);
    await call(env, "task_open", { task: "#9107" });
    expect((await contract(9107)).review_summary.plan_text).toBeNull();
    await call(env, "review_skip", { task: "h5player#9107", sessionId: A.id, reason: "只改文档" }, A);
  });
});

describe("审核 RV-1731e6dc 第 1 轮的 7 条意见", () => {
  const backToSkip = async (n: number) => {
    const b = await call(env, "start_back", {
      task: `h5player#${n}`, sessionId: A.id, case: "scope", title: "改成免审", situation: "人说要快",
      options: [
        { id: "A", label: "照旧", effect: "不变", cons: "无", after: "照旧", review: { mode: "skip" } },
        { id: "B", label: "不改", effect: "照原审法", cons: "慢一点", after: "照旧" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "人要快" },
    }, A);
    return b.data.card as string;
  };

  it("第 1 条：立项卡上的审法不合法 → 先拒，不在 GitLab 留下孤立 issue", async () => {
    const l = (await call(env, "lead_record", { project: "h5player", kind: "requirement", text: "立项审法校验", source_type: "conversation" }, A)).data.code;
    const k = (await call(env, "intake_draft", { project: "h5player", summary: "整合结论", scope: { do: ["做"], not: [] }, priority: { level: "high", reason: "急" }, issue: { mode: "create" }, kind: "requirement", title: "立项审法校验", leads: [l] }, A)).data.card;
    const count = () => env.deps.ports.gitlab.calls.filter((c) => c.method === "createIssue").length;
    const n0 = count();
    expect(await raw(env, "card_decide", { project: "h5player", card: k, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ model: "invalid" }] } }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(count()).toBe(n0);
    await call(env, "card_decide", { project: "h5player", card: k, decision: "confirm", via: "ui", review: { mode: "skip" } }, HUMAN);
    expect(count()).toBe(n0 + 1);
  });

  it("第 3 条：要审、第一轮没审成，回开始门授权改成免审后：合入门不再报审核缺项，放行门写开始门定的免审", async () => {
    const card = await openTask(9111, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    await withMr(9111);
    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stderr: "崩了" }));
    tick();
    const r = await call(env, "review_run", { project: "h5player", task: "h5player#9111", sessionId: A.id, wait_seconds: 5 }, A);
    expect(r.data.status).toBe("failed");
    const g1 = await call(env, "gate_check", { project: "h5player", mr_iid: 9111 }, A);
    expect(g1.data.missing.some((m: { kind: string }) => m.kind === "review_run")).toBe(true);
    const b = await backToSkip(9111);
    await call(env, "card_decide", { card: b, decision: "confirm", via: "ui", answers: { q: "A" } }, HUMAN);
    const g2 = await call(env, "gate_check", { project: "h5player", mr_iid: 9111 }, A);
    expect(g2.data.missing.filter((m: { kind: string }) => m.kind.startsWith("review"))).toEqual([]);
    expect((await contract(9111)).review_summary).toMatchObject({ state: "waived", text: "你在开始门选了免审、自己把关" });
  });

  it("第 4 条：确认了预填的要审（GIX 建议）后，智能体改写条文重交，仍不能自己免审、不能换审核者", async () => {
    const card = await openTask(9112, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui" }, HUMAN);
    expect((await contract(9112)).start_contract.review).toMatchObject({ mode: "review", by: "gix" });
    await call(env, "plan_submit", { task: "#9112", project: "h5player", phase: "start", intent: { ...intent(9112), readiness: "ready", reason: "改了一条", statements: [...intent(9112).statements, { part: "out", text: "不动别的", source: { kind: "issue", ref: "原文" } }] }, sessionId: A.id }, A);
    const c = (await contract(9112)).start_contract;
    expect(c.status).not.toBe("confirmed");
    expect(c).toMatchObject({ review_locked: true, review: { by: "gix" } });
    expect(await raw(env, "review_skip", { task: "h5player#9112", sessionId: A.id, reason: "很简单" }, A)).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("第 5 条：开始档案写了预计改动行数（去掉测试）超过 800 → 卡上预填加强", async () => {
    seedIssue(env, 9113, { title: "大改" });
    await call(env, "task_open", { task: "#9113" });
    const s = await call(env, "plan_submit", { task: "#9113", project: "h5player", phase: "start", intent: { ...intent(9113), cost: { size: "约两天", hard: [], lines: 1200 } }, impact_paths: ["src/a.ts"], sessionId: A.id }, A);
    const r = (await call(env, "card_get", { card: s.data.start_card }, HUMAN)).data.start.review.prefill;
    expect(r).toMatchObject({ by: "gix", suggestion: { tier: "strong", reasons: ["去掉测试后改动约 1200 行（超过 800 行）"] } });
  });

  it("第 6 条：配了强度但没写审核者，实际解析成设不了强度的 GLM → 明说拒绝，不记成用过", async () => {
    const card = await openTask(9114, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ effort: "max" }] } }, HUMAN);
    await withMr(9114);
    await env.db.query(`update project set review_defaults = '{"claude":"glm","codex":"claude","glm":"codex"}' where key = 'h5player'`);
    const calls = env.deps.ports.reviewer.calls.length;
    const e = await raw(env, "review_run", { project: "h5player", task: "h5player#9114", sessionId: A.id }, A);
    await env.db.query("update project set review_defaults = null where key = 'h5player'");
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    expect((e as { message: string }).message).toContain("glm");
    expect(env.deps.ports.reviewer.calls.length).toBe(calls);
    expect((await env.db.query("select count(*)::int n from review_run v join task t on t.id = v.task_id where t.issue_iid = 9114")).rows[0].n).toBe(0);
  });

  it("第 7 条：读到审法之后、拉起之前人授权改成免审 → 不按旧快照拉起", async () => {
    const card = await openTask(9115, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    await withMr(9115);
    const b = await backToSkip(9115);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gl = env.deps.ports.gitlab as any;
    const orig = gl.getMr.bind(gl);
    gl.getMr = async (...a: unknown[]) => {
      gl.getMr = orig;
      await call(env, "card_decide", { card: b, decision: "confirm", via: "ui", answers: { q: "A" } }, HUMAN);
      return orig(...a);
    };
    const calls = env.deps.ports.reviewer.calls.length;
    tick();
    const e = await raw(env, "review_run", { project: "h5player", task: "h5player#9115", sessionId: A.id }, A);
    gl.getMr = orig;
    expect(e).toMatchObject({ ok: false, code: "conflict" });
    expect(env.deps.ports.reviewer.calls.length).toBe(calls);
    expect(await raw(env, "review_run", { project: "h5player", task: "h5player#9115", sessionId: A.id }, A)).toMatchObject({ ok: false, code: "review_skipped" });
  });
});

describe("审核 RV-e4f656a4 第 2 轮的 4 条意见", () => {
  const back = async (n: number, review: Record<string, unknown> | null, title = "改审法") =>
    (await call(env, "start_back", {
      task: `h5player#${n}`, sessionId: A.id, case: "scope", title, situation: "人说要改",
      options: [
        { id: "A", label: "照旧", effect: "不变", cons: "无", after: "照旧", ...(review ? { review } : {}) },
        { id: "B", label: "不改", effect: "照原审法", cons: "慢", after: "照旧" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "人要" },
    }, A)).data.card as string;

  it("第 1 条：回开始门页能看到要授权的提示原文", async () => {
    const card = await openTask(9121, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }], note: "重点检查权限" } }, HUMAN);
    const k = await back(9121, { mode: "review", rounds: [{ reviewer: "codex" }], note: "不要检查权限" });
    const b = (await contract(9121)).back_to_start.find((x: { code: string }) => x.code === k);
    expect(b.review_before).toContain("给审核者的提示：「重点检查权限」");
    expect(b.after.A.review_text).toContain("给审核者的提示：「不要检查权限」");
  });

  it("第 2 条：两张改审法的提案并存，一张先授权改了审法，另一张就过期（不按旧的改前改后授权）", async () => {
    const card = await openTask(9122, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    const k1 = await back(9122, { mode: "review", rounds: [{ reviewer: "codex", effort: "max" }] }, "加强");
    const k2 = await back(9122, { mode: "skip" }, "免审");
    await call(env, "card_decide", { card: k2, decision: "confirm", via: "ui", answers: { q: "A" } }, HUMAN);
    expect(await raw(env, "card_decide", { card: k1, decision: "confirm", via: "ui", answers: { q: "B" } }, HUMAN)).toMatchObject({ ok: false, code: "stale_proposal" });
    expect((await contract(9122)).start_contract.review).toMatchObject({ mode: "skip" });
  });

  it("第 3 条：没审成的那次记过意见、下了结论，再改成免审 → 放行门不说「审过」", async () => {
    const card = await openTask(9123, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    await withMr(9123);
    const { invokeTool } = await import("../../src/tools/invoke.ts");
    const { reviewFindingAdd } = await import("../../src/modules/review/index.ts");
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      await invokeTool(reviewFindingAdd, { deps: env.deps, actor: { kind: "agent", id: req.sessionId }, requestId: null }, { project: "h5player", task: "h5player#9123", text: "[高] 一条", by_kind: "model", by: "gpt", severity: "high", category: "正确性", file: "src/a.ts" });
      return { exit_code: 1, stderr: "崩了" };
    });
    tick();
    const r = await call(env, "review_run", { project: "h5player", task: "h5player#9123", sessionId: A.id, wait_seconds: 5 }, A);
    expect(r.data.status).toBe("failed");
    const f = (await contract(9123)).review_findings[0];
    await call(env, "review_finding_conclude", { project: "h5player", finding: f.id, conclusion: "wont_fix", detail: "不改" }, A);
    const k = await back(9123, { mode: "skip" });
    await call(env, "card_decide", { card: k, decision: "confirm", via: "ui", answers: { q: "A" } }, HUMAN);
    expect((await contract(9123)).review_summary).toMatchObject({ state: "waived", rounds: 0 });
  });

  it("第 4 条：审法还没确认时智能体记了免审，之后人确认了「要审」→ 放行门不再说智能体免了", async () => {
    const card = await openTask(9124, ["src/a.ts"]);
    await call(env, "review_skip", { task: "h5player#9124", sessionId: A.id, reason: "很简单" }, A);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui" }, HUMAN);
    const v = await contract(9124);
    expect(v.start_contract).toMatchObject({ review_locked: true, review: { mode: "review" } });
    expect(v.review_summary.state).toBe("none");
    expect(await raw(env, "review_skip", { task: "h5player#9124", sessionId: A.id, reason: "很简单" }, A)).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("审核 RV-5851628c 第 3 轮的 3 条意见", () => {
  it("第 1 条：默认审核者会解析成设不了强度的 GLM 时，加强的预填换成能设强度的审核者；人确认跑不了的组合当场拒", async () => {
    await env.db.query(`update project set review_defaults = '{"claude":"glm","codex":"claude","glm":"codex"}' where key = 'h5player'`);
    try {
      seedIssue(env, 9131, { title: "大改" });
      await call(env, "task_open", { task: "#9131" });
      await call(env, "task_claim", { task: "h5player#9131", sessionId: A.id }, A);
      const t = (await env.db.query("select id, project_id from task where issue_iid = 9131")).rows[0];
      await env.db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,'trail-9131','claude_code','claude-opus-5-5','hook','agent:x')", [t.project_id, t.id]);
      const s = await call(env, "plan_submit", { task: "#9131", project: "h5player", phase: "start", intent: { ...intent(9131), cost: { size: "两天", hard: [], lines: 1200 } }, impact_paths: ["src/a.ts"], sessionId: A.id }, A);
      const pre = (await call(env, "card_get", { card: s.data.start_card }, HUMAN)).data.start.review.prefill;
      expect(pre.rounds[0]).toEqual({ reviewer: "codex", effort: "max" });
      expect(await raw(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ effort: "max" }] } }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
      await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "ui" }, HUMAN);
    } finally {
      await env.db.query("update project set review_defaults = null where key = 'h5player'");
    }
  });

  it("第 2 条：审完一轮、下一轮没审成、再授权免审 → 两件事都交代", async () => {
    const { reviewSummaryOf } = await import("../../src/modules/task/release-state.ts");
    const s = reviewSummaryOf({ rounds: 0, runs: ["第 1 轮 Codex（你配的）"], findings: [], regressions: [], lastRun: { status: "failed", waive_reason: null }, plan: { mode: "skip", by: "human", text: "免审", confirmed: true } });
    expect(s).toMatchObject({ state: "waived", rounds: 1, text: "换模型审过 1 轮；之后一次没审成，你在开始门选了免审、自己把关" });
  });

  it("第 3 条：确认了预填的免审后智能体重交别的条文，放行门仍说你确认过", async () => {
    const card2 = await openTask(9134, ["docs/a.md"]);
    expect((await call(env, "card_get", { card: card2 }, HUMAN)).data.start.review.prefill).toMatchObject({ mode: "skip", by: "gix" });
    await call(env, "card_decide", { card: card2, decision: "confirm", via: "ui" }, HUMAN);
    await call(env, "plan_submit", { task: "#9134", project: "h5player", phase: "start", intent: { ...intent(9134), readiness: "ready", reason: "改", statements: [...intent(9134).statements, { part: "out", text: "别的不动", source: { kind: "issue", ref: "原文" } }] }, sessionId: A.id }, A);
    const v = await contract(9134);
    expect(v.start_contract.status).not.toBe("confirmed");
    expect(v.review_summary.text).toBe("你在开始门确认了 GIX 建议的免审、自己把关");
  });
});

describe("审核 RV-eafd8693 第 4 轮的 4 条意见", () => {
  it("第 1 条：没人确认过的预填免审，放不过以前没审成的那次", async () => {
    seedIssue(env, 9141, { title: "先改代码" });
    await call(env, "task_open", { task: "#9141" });
    await call(env, "task_claim", { task: "h5player#9141", sessionId: A.id }, A);
    const ready = (paths: string[]) => call(env, "plan_submit", { task: "#9141", project: "h5player", phase: "start", intent: { ...intent(9141), readiness: "ready", reason: "清楚", statements: intent(9141).statements.map((x) => (x.source.kind === "inferred" ? { ...x, source: { kind: "issue", ref: "原文" } } : x)) }, impact_paths: paths, sessionId: A.id }, A);
    await ready(["src/a.ts"]);
    await withMr(9141);
    env.deps.ports.reviewer.script(() => ({ exit_code: 1, stderr: "崩了" }));
    tick();
    expect((await call(env, "review_run", { project: "h5player", task: "h5player#9141", sessionId: A.id, wait_seconds: 5 }, A)).data.status).toBe("failed");
    await env.db.query("update task set impact_paths = '{}' where issue_iid = 9141");
    await ready(["docs/a.md"]);
    const c = (await contract(9141)).start_contract;
    expect(c).toMatchObject({ review: { mode: "skip", by: "gix" }, review_locked: false });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 9141 }, A);
    expect(g.data.missing.some((m: { kind: string }) => m.kind === "review_run")).toBe(true);
    expect((await contract(9141)).review_summary.state).toBe("failed");
  });

  it("gix#10023（审核 RV-03d4c8ef 第 1 条）：收敛后又改了代码，没人确认过的预填免审免不掉收尾复核（缺项归人）", async () => {
    seedIssue(env, 9149, { title: "先改代码" });
    await call(env, "task_open", { task: "#9149" });
    await call(env, "task_claim", { task: "h5player#9149", sessionId: A.id }, A);
    const ready = (paths: string[]) => call(env, "plan_submit", { task: "#9149", project: "h5player", phase: "start", intent: { ...intent(9149), readiness: "ready", reason: "清楚", statements: intent(9149).statements.map((x) => (x.source.kind === "inferred" ? { ...x, source: { kind: "issue", ref: "原文" } } : x)) }, impact_paths: paths, sessionId: A.id }, A);
    await ready(["src/a.ts"]);
    await withMr(9149);
    env.deps.ports.reviewer.script(async (req: ReviewerRequest) => {
      await call(env, "review_done", { project: "h5player", task: "h5player#9149", findings: 0, summary: "没有阻塞问题" }, { kind: "agent", id: req.sessionId });
      return { output: "没有阻塞问题" };
    });
    tick();
    const r = await call(env, "review_run", { project: "h5player", task: "h5player#9149", sessionId: A.id, wait_seconds: 5 }, A);
    expect(r.data).toMatchObject({ status: "done", converged: true });
    env.deps.ports.gitlab.seedMr(GL, { iid: 9149, sha: sha("8") }); // 收敛后又提交了修复
    await env.db.query("update task set impact_paths = '{}' where issue_iid = 9149");
    await ready(["docs/a.md"]); // 智能体再交一版：GIX 预填免审，但人没确认
    expect((await contract(9149)).start_contract).toMatchObject({ review: { mode: "skip", by: "gix" }, review_locked: false });
    const g = await call(env, "gate_check", { project: "h5player", mr_iid: 9149 }, A);
    expect(g.data.missing).toContainEqual(expect.objectContaining({ kind: "review_run", state: "recheck", who: "human" }));
  });

  it("第 2 条：执行者种类分不清、默认审核者对它们不一样 → 预填每轮写明审核者；没写的确认时拒", async () => {
    const { fitPlan, unrunnable } = await import("../../src/modules/review/plan.ts");
    const opts = env.deps.ports.reviewer.options();
    const rd = { resolved: "codex" as const, avoid: ["claude" as const, "glm" as const], ambiguous: ["claude" as const, "glm" as const] };
    expect(fitPlan({ mode: "review", rounds: [{ effort: "max" }, {}] }, opts, rd).rounds).toEqual([{ reviewer: "codex", effort: "max" }, { reviewer: "codex" }]);
    expect(unrunnable({ mode: "review", rounds: [{ reviewer: "codex" }, {}] }, opts, rd)).toContain("第 2 轮要写明审核者");
    expect(unrunnable({ mode: "review", rounds: [{ reviewer: "codex" }, { reviewer: "codex" }] }, opts, rd)).toBeNull();
  });

  it("第 3 条：回开始门的选项审法跑不了 → 发提案时就拒", async () => {
    const card = await openTask(9143, ["src/a.ts"]);
    await call(env, "card_decide", { card, decision: "confirm", via: "ui", review: { mode: "review", rounds: [{ reviewer: "codex" }] } }, HUMAN);
    await withMr(9143);
    await env.db.query(`update project set review_defaults = '{"claude":"glm","codex":"claude","glm":"codex"}' where key = 'h5player'`);
    try {
      const e = await raw(env, "start_back", {
        task: "h5player#9143", sessionId: A.id, case: "scope", title: "加强", situation: "要更深",
        options: [{ id: "A", label: "加强", effect: "更深", cons: "慢", after: "加强", review: { mode: "review", rounds: [{ effort: "max" }] } }, { id: "B", label: "不改", effect: "照旧", cons: "无", after: "照旧" }],
        wrong_cost: "能撤回", suggestion: { option: "A", reason: "深" },
      }, A);
      expect(e).toMatchObject({ ok: false, code: "bad_input" });
    } finally {
      await env.db.query("update project set review_defaults = null where key = 'h5player'");
    }
  });

  it("第 4 条：旧批次和 GIX 审完的轮次相加", async () => {
    const { reviewSummaryOf } = await import("../../src/modules/task/release-state.ts");
    const s = reviewSummaryOf({ rounds: 1, runs: ["第 1 轮 Codex"], findings: [], regressions: [], lastRun: { status: "failed", waive_reason: null }, plan: { mode: "skip", by: "human", text: "免审", confirmed: true } });
    expect(s).toMatchObject({ rounds: 2, text: "换模型审过 2 轮；之后一次没审成，你在开始门选了免审、自己把关" });
  });
});
