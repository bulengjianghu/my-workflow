import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { invokeTool } from "../../src/tools/invoke.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { checksUpsert } from "../../src/modules/plan/index.ts";
import { checkRun, checkRunStatus, runnerAllow, runnerGrantList, runnerRevoke } from "../../src/modules/runner/index.ts";
import { effectCovered } from "../../src/modules/runner/grant.ts";
import { allTools } from "../../src/modules/registry.ts";

const TOOLS = new Map(allTools().map((t) => [t.name, t]));
import { checkStatus } from "../../src/modules/verdict/index.ts";
import { evidenceFetch } from "../../src/modules/evidence/index.ts";
import { gateCheckTool } from "../../src/modules/gate/index.ts";
import { cardDecideTool } from "../../src/modules/card/index.ts";
import { taskGet } from "../../src/modules/task/index.ts";
import { judgeRunner } from "../../src/modules/runner/judge.ts";
import type { Actor } from "../../src/domain/actor.ts";
import type { RunnerRecord } from "../../src/ports/runner.ts";
import { GL_PATH, junit, seedCi, seedTask, sha, hex64, TEST_FILE } from "../w2/seed.ts";

/** 本机 runner（决策 R-D1…R-D9）：命令登记、执行通过 / 失败 / 超时 / 环境异常、证据绑头提交、新提交使旧证据失效、调用方不能传命令、副作用要人同意。 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("runner");
});
afterAll(async () => env.cleanup());
afterEach(() => env.deps.ports.runner.reset());

const human: Actor = { kind: "human", id: "qingkong" };
const agent: Actor = { kind: "agent", id: "sess-runner" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (def: any, input: unknown, actor: Actor = agent): Promise<any> => {
  const r = await invokeTool(def, env.ctx(actor), input);
  if (!r.ok) throw Object.assign(new Error(`${r.code}: ${r.message}`), { env: r });
  return r;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const callRaw = (def: any, input: unknown, actor: Actor = agent) => invokeTool(def, env.ctx(actor), input);

const RUN = { commands: ["pnpm --filter web test -- --run"], setup: ["pnpm install --frozen-lockfile --offline"], timeout_sec: 300, test_files: [TEST_FILE] };

/** 建任务 + MR + 本机仓库路径 + 一条登记了命令的单测检查项 */
async function setup(task: string, mrIid: number, head: string, o: { run?: unknown; category?: string; tests?: string[] } = {}) {
  const s = await seedTask(env, { task, mrIid, checks: [{ code: "C1", category: o.category ?? "unit", criteria: { text: "单测通过", ...(o.tests ? { tests: o.tests } : {}), ...(o.run === null ? {} : { run: o.run ?? RUN }) } }] });
  await env.db.query(`update project set local_repo_path = '/repo/h5player' where id = $1`, [s.projectId]);
  env.deps.ports.gitlab.seedMr(GL_PATH, { iid: mrIid, sha: head, source_branch: `fix/${task}` });
  return s;
}

/** 每次开跑前把服务时钟拨后一分钟（证据按取到时间排先后，假时钟不走） */
const tick = () => (env.clock.now = new Date(env.clock.now.getTime() + 60_000));
const runAndWait = (task: string, actor: Actor = agent, extra: Record<string, unknown> = {}) =>
  (tick(), call)(checkRun, { project: "h5player", task, check: "C1", wait_seconds: 30, ...extra }, actor);

describe("判定（只看退出码与前提）", () => {
  const base = (steps: RunnerRecord["steps"], envError: string | null = null): RunnerRecord => ({
    commit: sha("a"), started_at: "", finished_at: "", fetch: { needed: false, ok: true, detail: null },
    worktree: { path: "", created: true, head: sha("a"), clean_before: true, dirty_after: [], removed: true },
    linked: [], env: {}, steps, test_files: [], junit: null, tap: null, env_error: envError,
  });
  const st = (phase: "setup" | "run", o: Partial<RunnerRecord["steps"][number]>) => ({
    phase, command: "x", exit_code: 0, signal: null, timed_out: false, spawn_error: null, started_at: "", finished_at: "", duration_ms: 1000,
    stdout: "", stderr: "", stdout_truncated: false, stderr_truncated: false, ...o,
  });
  it("退出码 0 通过、非 0 未通过、超时未通过", () => {
    expect(judgeRunner(base([st("run", {})])).outcome).toBe("pass");
    expect(judgeRunner(base([st("run", { exit_code: 1 })])).outcome).toBe("fail");
    expect(judgeRunner(base([st("run", { exit_code: null, timed_out: true })])).outcome).toBe("fail");
  });
  it("调度等级不是正常时在原因里注明，不改结果（R-D10）", () => {
    const bg = { ...base([st("run", { exit_code: 1 })]), env: { sched_pri: "4", sched_class: "background" } };
    expect(judgeRunner(bg)).toMatchObject({ outcome: "fail", reason: expect.stringContaining("调度等级 background，PRI 4") });
    const ok = { ...base([st("run", {})]), env: { sched_pri: "31", sched_class: "normal" } };
    expect(judgeRunner(ok).reason).not.toMatch(/调度等级/);
  });

  it("前提不满足、准备步骤失败 / 超时、命令不存在（127）、进程没起来 → 环境异常", () => {
    expect(judgeRunner(base([], "缺命令：pnpm")).outcome).toBe("env_error");
    expect(judgeRunner(base([st("setup", { exit_code: 1 })])).outcome).toBe("env_error");
    expect(judgeRunner(base([st("setup", { exit_code: null, timed_out: true })])).outcome).toBe("env_error");
    expect(judgeRunner(base([st("run", { exit_code: 127 })])).outcome).toBe("env_error");
    expect(judgeRunner(base([st("run", { exit_code: null, spawn_error: "ENOENT" })])).outcome).toBe("env_error");
  });
});

describe("命令登记（checks_upsert）", () => {
  it("run 存进判据、改命令 = 改判据（旧证据不算）、改动进过程时间线；非 unit / local_smoke 不许登记", async () => {
    await setup("B-201", 501, sha("1"), { run: null });
    const r1 = await call(checksUpsert, { project: "h5player", task: "B-201", checks: [{ code: "C1", name: "单测", category: "unit", criteria: { text: "单测通过" }, run: RUN }] });
    const c1 = r1.data.checks.find((c: { code: string }) => c.code === "C1");
    expect(c1.criteria.run).toMatchObject({ commands: RUN.commands, setup: RUN.setup });

    // 先跑一次拿到通过证据
    const run1 = await runAndWait("B-201");
    expect(run1.data).toMatchObject({ status: "done", outcome: "pass" });
    expect((await call(checkStatus, { project: "h5player", task: "B-201", check: "C1" })).data.checks[0].state).toBe("pass");

    // 改命令 → 判据哈希变 → 旧证据不算
    await call(checksUpsert, { project: "h5player", task: "B-201", checks: [{ code: "C1", name: "单测", category: "unit", criteria: { text: "单测通过" }, run: { ...RUN, commands: ["pnpm test:unit"] } }] });
    const st = await call(checkStatus, { project: "h5player", task: "B-201", check: "C1" });
    expect(st.data.checks[0].state).toBe("missing");
    expect(st.data.checks[0].hint).toMatch(/check_run/);

    const tl = (await call(taskGet, { project: "h5player", task: "B-201", detail: "full" })).data.process.timeline as Array<{ kind: string; text: string }>;
    const sets = tl.filter((x) => x.kind === "check_run_set").map((x) => x.text);
    expect(sets).toEqual(["C1 执行命令登记为：pnpm --filter web test -- --run", "C1 执行命令改为：pnpm test:unit"]);
    expect(tl.some((x) => x.kind === "runner_run" && /通过/.test(x.text))).toBe(true);

    const bad = await callRaw(checksUpsert, { project: "h5player", task: "B-201", checks: [{ name: "真机", category: "iphone", criteria: { text: "x" }, run: RUN }] });
    expect(bad).toMatchObject({ ok: false, code: "bad_input" });
    const badPath = await callRaw(checksUpsert, { project: "h5player", task: "B-201", checks: [{ name: "冒烟", category: "local_smoke", criteria: { text: "x" }, run: { commands: ["x"], link: ["../outside"] } }] });
    expect(badPath).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("check_run", () => {
  it("调用方不能传命令或结果；只用检查项登记的命令；没登记命令 → no_run_spec", async () => {
    await setup("B-202", 502, sha("2"));
    for (const extra of [{ commands: ["rm -rf /"] }, { command: "echo hi" }, { outcome: "pass" }, { exit_code: 0 }]) {
      const r = await callRaw(checkRun, { project: "h5player", task: "B-202", check: "C1", ...extra });
      expect(r, JSON.stringify(extra)).toMatchObject({ ok: false, code: "bad_input" });
    }
    expect(env.deps.ports.runner.calls).toHaveLength(0);
    await runAndWait("B-202");
    const req = env.deps.ports.runner.calls[0]!;
    expect(req).toMatchObject({ repoPath: "/repo/h5player", commit: sha("2"), mrIid: 502 });
    expect(req.spec.commands).toEqual(RUN.commands);
    expect(req.testFiles).toEqual([]);

    await setup("B-203", 503, sha("3"), { run: null });
    expect(await callRaw(checkRun, { project: "h5player", task: "B-203", check: "C1" })).toMatchObject({ ok: false, code: "no_run_spec" });
  });

  it("通过：证据来源 / 级别 runner、绑 MR 头提交、记命令 / 退出码 / 输出归档 / 版本 / 测试文件哈希；门可以变绿", async () => {
    await setup("B-204", 504, sha("4"));
    env.deps.ports.runner.testFileSha = { [TEST_FILE]: hex64("e") };
    env.deps.ports.runner.script(() => ({ exit_code: 0, stdout: "598 passed\n", stderr: "" }));
    const r = await runAndWait("B-204");
    expect(r.data).toMatchObject({ status: "done", outcome: "pass", commit: sha("4"), mr_iid: 504, requested_by: "agent:sess-runner" });
    expect(r.data.verdict).toMatchObject({ state: "pass", subject_ref: sha("4") });
    const ev = (await env.db.query(`select * from evidence where id = $1`, [r.data.evidence_id])).rows[0];
    expect(ev).toMatchObject({ source: "runner", level: "runner", commit_sha: sha("4"), outcome: "pass", job_ref: `runner:${r.data.run}`, created_by: "system:runner" });
    expect(ev.facts.commands).toEqual(RUN.commands);
    expect(ev.facts.steps.map((s: { phase: string; exit_code: number }) => [s.phase, s.exit_code])).toEqual([["setup", 0], ["run", 0]]);
    expect(ev.facts.test_files).toEqual([{ path: TEST_FILE, content_sha256: hex64("e") }]);
    expect(ev.facts.worktree_clean).toBe(true);
    expect(ev.env.node).toBe("v22.18.0");
    expect(ev.raw_ref).toMatch(/^evidence\//);
    const bundle = JSON.parse(readFileSync(path.join(env.deps.config.dataDir, ev.raw_ref), "utf8"));
    const stdoutRef = bundle.steps.find((s: { phase: string }) => s.phase === "run").stdout_ref;
    expect(readFileSync(path.join(env.deps.config.dataDir, stdoutRef), "utf8")).toBe("598 passed\n");

    const g = await call(gateCheckTool, { project: "h5player", mr_iid: 504, auto_fetch: false });
    expect(g.data.missing.filter((m: { kind: string }) => m.kind === "check")).toEqual([]);
    expect(g.data.result).toBe("pass");
  });

  it("失败、超时 → 未通过；重跑也上交（每次一条证据）", async () => {
    await setup("B-205", 505, sha("5"));
    env.deps.ports.runner.script((cmd, phase) => (phase === "run" ? { exit_code: 1, stderr: "1 failed" } : { exit_code: 0 }));
    const r1 = await runAndWait("B-205");
    expect(r1.data).toMatchObject({ outcome: "fail" });
    expect(r1.data.verdict.state).toBe("fail");
    env.deps.ports.runner.script((cmd, phase) => (phase === "run" ? { timed_out: true, exit_code: null } : { exit_code: 0 }));
    const r2 = await runAndWait("B-205");
    expect(r2.data).toMatchObject({ outcome: "fail" });
    expect(r2.data.summary).toMatch(/超时/);
    env.deps.ports.runner.reset();
    const r3 = await runAndWait("B-205");
    expect(r3.data.verdict.state).toBe("pass");
    const n = await env.db.query(`select count(*)::int as n from evidence e join "check" c on c.id = e.check_id join task t on t.id = c.task_id where t.code = 'B-205' and e.source = 'runner'`);
    expect(n.rows[0].n).toBe(3);
    const runs = await call(checkRunStatus, { project: "h5player", task: "B-205", check: "C1" });
    expect(runs.data.runs.map((x: { outcome: string }) => x.outcome)).toEqual(["pass", "fail", "fail"]);
  });

  it("环境异常：前提不满足 / 准备步骤失败 / 命令不存在 → env_error，不算未通过", async () => {
    await setup("B-206", 506, sha("6"));
    env.deps.ports.runner.failEnv("缺命令：pnpm");
    expect((await runAndWait("B-206")).data).toMatchObject({ outcome: "env_error" });
    env.deps.ports.runner.reset();
    env.deps.ports.runner.script((cmd, phase) => (phase === "setup" ? { exit_code: 1, stderr: "ERR_PNPM_NO_OFFLINE" } : { exit_code: 0 }));
    const r = await runAndWait("B-206");
    expect(r.data).toMatchObject({ outcome: "env_error" });
    expect(r.data.verdict.state).toBe("env_error");
    env.deps.ports.runner.script(() => ({ exit_code: 127, stderr: "pnpm: command not found" }));
    expect((await runAndWait("B-206")).data.verdict.state).toBe("env_error");
  });

  it("推了新提交 → 旧证据不作数；在新头提交上重跑才算", async () => {
    await setup("B-207", 507, sha("7"));
    expect((await runAndWait("B-207")).data.verdict.state).toBe("pass");
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 507, sha: sha("8"), source_branch: "fix/B-207" });
    const st = await call(checkStatus, { project: "h5player", task: "B-207", check: "C1" });
    expect(st.data.checks[0]).toMatchObject({ state: "missing", subject_ref: sha("8") });
    const r = await runAndWait("B-207");
    expect(r.data).toMatchObject({ commit: sha("8") });
    expect(r.data.verdict).toMatchObject({ state: "pass", subject_ref: sha("8") });
  });

  it("本机冒烟类检查项也接受 runner 证据（判定对象改为 MR 头提交）", async () => {
    await setup("B-208", 508, sha("9"), { category: "local_smoke", run: { commands: ["node scripts/player-smoke.mjs"], setup: ["pnpm install --offline", "pnpm build"], link: ["media-wasm/.build"] } });
    const r = await runAndWait("B-208");
    expect(r.data.verdict).toMatchObject({ state: "pass", subject_ref: sha("9") });
    expect(env.deps.ports.runner.calls[0]!.spec.link).toEqual(["media-wasm/.build"]);
  });

  it("runner 低于 CI：CI 只有不完整（流水线没跑单测）时用 runner 的结论；CI 有结论（未通过）时以 CI 为准", async () => {
    await setup("B-209", 509, sha("b"));
    // MR 流水线里没有 test job（media-platform 的情况）→ CI 证据「不完整」
    env.deps.ports.gitlab.seedPipeline(GL_PATH, { id: 9001, sha: sha("b"), ref: "refs/merge-requests/509/head", status: "success", web_url: "", created_at: "2026-11-16T09:00:00Z" }, [
      { id: 9101, name: "build", stage: "build", status: "success", pipeline_id: 9001, sha: sha("b"), web_url: "", finished_at: "2026-11-16T09:05:00Z", failure_reason: null },
    ]);
    const ci0 = await call(evidenceFetch, { project: "h5player", task: "B-209", source: "ci", check: "C1", mr_iid: 509 });
    expect(["incomplete", "env_error"]).toContain(ci0.data.fetched[0].outcome);
    const r = await runAndWait("B-209");
    expect(r.data.verdict.state).toBe("pass");

    // CI 红在断言上（有结论）→ runner 通过也不算
    const TESTS = [`${TEST_FILE} › 切后台 20 秒回来画面继续走`];
    await setup("B-210", 510, sha("c"), { tests: TESTS });
    seedCi(env, { mrIid: 510, head: sha("c"), pipelineId: 9002, jobId: 9102, junit: junit("assertion"), testFileSha: hex64("a") });
    const ci = await call(evidenceFetch, { project: "h5player", task: "B-210", source: "ci", check: "C1" });
    expect(ci.data.fetched[0].outcome).toBe("fail");
    const r2 = await runAndWait("B-210");
    expect(r2.data.outcome).toBe("pass");
    expect(r2.data.verdict.state).toBe("fail");
    expect(env.deps.ports.runner.calls.at(-1)!.testFiles).toEqual([TEST_FILE]);
  });

  it("runner 证据只对登记了命令的检查项算数", async () => {
    const s = await setup("B-211", 511, sha("d"));
    await runAndWait("B-211");
    // 人把命令去掉（改判据）后，同提交上手插一条按新判据的 runner 证据也不算
    await call(checksUpsert, { project: "h5player", task: "B-211", checks: [{ code: "C1", name: "单测", category: "unit", criteria: { text: "单测通过" } }] }, human);
    const crit = (await env.db.query(`select criteria from "check" where id = $1`, [s.checks.C1])).rows[0].criteria;
    const { criteriaHashOfRow } = await import("../../src/modules/evidence/api.ts");
    await env.db.query(
      `insert into evidence(check_id, source, level, commit_sha, criteria_hash, outcome, created_by) values ($1,'runner','runner',$2,$3,'pass','system:runner')`,
      [s.checks.C1, sha("d"), criteriaHashOfRow({ ...(await env.db.query(`select * from "check" where id = $1`, [s.checks.C1])).rows[0], criteria: crit })],
    );
    const st = await call(checkStatus, { project: "h5player", task: "B-211", check: "C1" });
    expect(st.data.checks[0].state).toBe("missing");
  });
});

describe("副作用（会出声）要人明确同意", () => {
  const LOUD = { commands: ["node scripts/player-smoke.mjs"], side_effects: ["会出声"] };

  it("智能体调 → 出发问卡、不跑；人选同意后再调才跑，同意记进证据；人选不同意 → declined", async () => {
    await setup("B-212", 512, sha("e"), { category: "local_smoke", run: LOUD });
    const a = await call(checkRun, { project: "h5player", task: "B-212", check: "C1" });
    expect(a.data).toMatchObject({ status: "awaiting_consent", started: false });
    expect(a.data.card).toMatch(/^K-\d+$/);
    expect(a.next.waiting_on).toBe("human");
    expect(env.deps.ports.runner.calls).toHaveLength(0);
    // 卡没答，再调还是等
    expect((await call(checkRun, { project: "h5player", task: "B-212", check: "C1" })).data).toMatchObject({ status: "awaiting_consent", card: a.data.card });
    expect(env.deps.ports.runner.calls).toHaveLength(0);

    await call(cardDecideTool, { project: "h5player", card: a.data.card, decision: "confirm", answers: { q: "yes" }, via: "cli" }, human);
    const b = await call(checkRun, { project: "h5player", task: "B-212", check: "C1", wait_seconds: 30 });
    expect(b.data).toMatchObject({ status: "done", outcome: "pass", run: a.data.run });
    expect(b.data.consent).toMatchObject({ by: "human:qingkong", card: a.data.card, via: "cli" });
    const ev = (await env.db.query(`select facts from evidence where id = $1`, [b.data.evidence_id])).rows[0];
    expect(ev.facts.consent).toMatchObject({ card: a.data.card });
    expect(env.deps.ports.runner.calls).toHaveLength(1);

    // 下一次又要问（同意只用一次）
    const c = await call(checkRun, { project: "h5player", task: "B-212", check: "C1" });
    expect(c.data.status).toBe("awaiting_consent");
    expect(c.data.card).not.toBe(a.data.card);
    await call(cardDecideTool, { project: "h5player", card: c.data.card, decision: "confirm", answers: { q: "no" }, via: "cli" }, human);
    const d = await call(checkRun, { project: "h5player", task: "B-212", check: "C1" });
    expect(d.data.status).toBe("declined");
    expect(env.deps.ports.runner.calls).toHaveLength(1);
  });

  it("r2 G6：ask_human 的 replaces 不能替换同意执行卡（runner_run.card_id 指向它，或 payload 标了 runner_run）；普通发问卡照样能替换", async () => {
    await setup("B-219", 519, sha("9"), { category: "local_smoke", run: LOUD });
    const ask = TOOLS.get("ask_human")!;
    const a = await call(checkRun, { project: "h5player", task: "B-219", check: "C1" });
    expect(a.data.status).toBe("awaiting_consent");
    const base = { project: "h5player", task: "B-219", sessionId: "sess-runner", why_human: "x", mode: "blocking" };
    const count = async () => Number((await env.db.query(`select count(*)::int as n from card c join task t on t.id = c.task_id where t.code = 'B-219'`)).rows[0].n);
    const before = await count();
    const r = await callRaw(ask, { ...base, question: "换个问法：现在跑吗？", options: [{ id: "yes", label: "跑" }], replaces: a.data.card });
    expect(r).toMatchObject({ ok: false, code: "bad_input" });
    expect((r as { message: string }).message).toContain("同意执行卡");
    expect(await count()).toBe(before);
    expect((await env.db.query(`select status from card where code = $1`, [a.data.card])).rows[0].status).toBe("pending");
    // 只靠 payload 标记（没有 runner_run 行指向）也拒
    const plain = await call(ask, { ...base, question: "普通问题" });
    await env.db.query(`update card set payload = payload || '{"runner_run":"x"}'::jsonb where code = $1`, [plain.data.card]);
    expect(await callRaw(ask, { ...base, question: "再问", replaces: plain.data.card })).toMatchObject({ ok: false, code: "bad_input" });
    // 普通发问卡照样能替换
    const plain2 = await call(ask, { ...base, question: "普通问题 2" });
    const rep = await call(ask, { ...base, question: "普通问题 2（改写）", replaces: plain2.data.card });
    expect(rep.data.replaced).toBe(plain2.data.card);
    // 原同意卡仍可答、答了仍放行原执行
    await call(cardDecideTool, { project: "h5player", card: a.data.card, decision: "confirm", answers: { q: "yes" }, via: "cli" }, human);
    const b = await call(checkRun, { project: "h5player", task: "B-219", check: "C1", wait_seconds: 30 });
    expect(b.data).toMatchObject({ status: "done", run: a.data.run, consent: { card: a.data.card } });
  });

  it("人自己调（CLI / 界面）= 同意，直接跑", async () => {
    await setup("B-213", 513, sha("f"), { category: "local_smoke", run: LOUD });
    const r = await runAndWait("B-213", human);
    expect(r.data).toMatchObject({ status: "done", outcome: "pass" });
    expect(r.data.consent).toMatchObject({ by: "human:qingkong", via: "direct" });
  });
});

describe("副作用常驻授权（精简改造 B3）", () => {
  const LOUD = { commands: ["node scripts/player-smoke.mjs"], side_effects: ["会出声"] };
  const TWO = { commands: ["node scripts/player-smoke.mjs"], side_effects: ["会出声", "改系统音量"] };

  it("关键词相等或被包含即覆盖", () => {
    expect(effectCovered("会出声", "出声")).toBe(true);
    expect(effectCovered("出声", "出声")).toBe(true);
    expect(effectCovered("改系统音量", "出声")).toBe(false);
    expect(effectCovered("会出声", " ")).toBe(false);
  });

  it("只给人：智能体调授权工具 forbidden，且不上 MCP", async () => {
    expect(await callRaw(runnerAllow, { project: "h5player", effect: "出声", reason: "x" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await callRaw(runnerGrantList, { project: "h5player" })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await callRaw(runnerRevoke, { grant: "RG-00000000" })).toMatchObject({ ok: false, code: "forbidden" });
    for (const n of ["runner_allow", "runner_grant_list", "runner_revoke"]) expect(TOOLS.get(n)?.expose?.mcp).toBe(false);
    for (const n of ["check_run", "check_run_status"]) expect(TOOLS.get(n)?.expose?.mcp).not.toBe(false);
  });

  it("检查项级授权覆盖 → 智能体调直接跑、consent 记 standing + 授权号、事件留痕；别的检查项 / 任务不覆盖；撤销后又出发问卡", async () => {
    await setup("B-220", 520, sha("1"), { category: "local_smoke", run: LOUD });
    await setup("B-221", 521, sha("2"), { category: "local_smoke", run: LOUD });
    expect(await callRaw(runnerAllow, { project: "h5player", effect: "出声", check: "C1", reason: "x" }, human)).toMatchObject({ ok: false, code: "bad_input" });
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-220", check: "c1", reason: "冒烟要放声音，本机静音跑" }, human);
    expect(g.data).toMatchObject({ grant: expect.stringMatching(/^RG-[0-9a-f]{8}$/), check: "C1", effect: "出声", granted_by: "human:qingkong", check_exists: true, revoked_at: null });

    const r = await runAndWait("B-220");
    expect(r.data).toMatchObject({ status: "done", outcome: "pass", card: null });
    expect(r.data.consent).toMatchObject({ via: "standing", grant: g.data.grant, by: "human:qingkong" });
    const ev = (await env.db.query(`select facts from evidence where id = $1`, [r.data.evidence_id])).rows[0];
    expect(ev.facts.consent).toMatchObject({ via: "standing", grant: g.data.grant });

    // 别的任务不覆盖 → 出发问卡
    const other = await call(checkRun, { project: "h5player", task: "B-221", check: "C1" });
    expect(other.data.status).toBe("awaiting_consent");

    // 撤销 → 又要问
    const rv = await call(runnerRevoke, { grant: g.data.grant, reason: "不要了" }, human);
    expect(rv.data.revoked_by).toBe("human:qingkong");
    expect(await callRaw(runnerRevoke, { grant: g.data.grant }, human)).toMatchObject({ ok: false, code: "conflict" });
    tick();
    const again = await call(checkRun, { project: "h5player", task: "B-220", check: "C1" });
    expect(again.data.status).toBe("awaiting_consent");

    const list = await call(runnerGrantList, { project: "h5player" }, human);
    expect(list.data.grants.map((x: { grant: string }) => x.grant)).not.toContain(g.data.grant);
    const all = await call(runnerGrantList, { project: "h5player", include_revoked: true }, human);
    expect(all.data.grants.find((x: { grant: string }) => x.grant === g.data.grant)).toMatchObject({ revoked_at: expect.any(String) });
    const gid = (await env.db.query(`select id from runner_grant where id::text like $1`, [`${g.data.grant.slice(3)}%`])).rows[0].id;
    const evs = (await env.db.query(`select action from event where subject_type = 'runner_grant' and subject_id = $1 order by id`, [gid])).rows;
    expect(evs.map((e: { action: string }) => e.action)).toEqual(["runner.grant", "runner.revoke"]);
  });

  it("全项目授权 + 多个副作用：全部覆盖才直接跑；之前没答的同意卡作废、复用那条执行", async () => {
    await setup("B-222", 522, sha("3"), { category: "local_smoke", run: TWO });
    const g1 = await call(runnerAllow, { project: "h5player", effect: "出声", reason: "全项目可放声" }, human);
    // 只覆盖一个 → 仍发问
    const a = await call(checkRun, { project: "h5player", task: "B-222", check: "C1" });
    expect(a.data.status).toBe("awaiting_consent");
    const g2 = await call(runnerAllow, { project: "h5player", effect: "音量", task: "B-222", reason: "本任务可改音量" }, human);
    tick();
    const b = await call(checkRun, { project: "h5player", task: "B-222", check: "C1", wait_seconds: 30 });
    expect(b.data).toMatchObject({ status: "done", outcome: "pass", run: a.data.run });
    expect(b.data.consent).toMatchObject({ via: "standing", grant: g1.data.grant });
    expect(b.data.consent.grants.map((x: { grant: string }) => x.grant)).toEqual([g1.data.grant, g2.data.grant]);
    expect((await env.db.query(`select status from card where code = $1`, [a.data.card])).rows[0].status).toBe("void");
    await call(runnerRevoke, { grant: g1.data.grant }, human);
    await call(runnerRevoke, { grant: g2.data.grant }, human);
  });

  it("空任务 / 空检查项范围 → bad_input（不当成没给，免得授权静默扩大）", async () => {
    await setup("B-223", 523, sha("4"), { category: "local_smoke", run: LOUD });
    const count = async () => (await call(runnerGrantList, { project: "h5player", include_revoked: true }, human)).data.grants.length;
    const before = await count();
    for (const scope of [{ task: "" }, { task: "  " }, { task: "B-223", check: "" }, { task: "B-223", check: " " }, { check: "" }])
      expect(await callRaw(runnerAllow, { project: "h5player", effect: "出声", reason: "x", ...scope }, human)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await count()).toBe(before);
  });

  it("读到授权后、开跑前被撤销 → 开跑事务复核失效，不执行，退回出同意卡", async () => {
    await setup("B-224", 524, sha("5"), { category: "local_smoke", run: LOUD });
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-224", check: "C1", reason: "x" }, human);
    // 可控时序：事务外读授权（不带 for update 的那次）一返回，就让人撤销并提交，再放行开跑
    let raced = false;
    const db = env.deps.db;
    const racyDb = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== "query") return Reflect.get(target, prop, recv);
        return async (text: string, params?: unknown[]) => {
          const r = await target.query(text, params);
          if (!raced && text.includes("from runner_grant") && text.includes("revoked_at is null") && !text.includes("for update")) {
            raced = true;
            await call(runnerRevoke, { grant: g.data.grant, reason: "撤了" }, human);
          }
          return r;
        };
      },
    });
    tick();
    const ctx = { ...env.ctx(agent), deps: { ...env.deps, db: racyDb } };
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-224", check: "C1" });
    expect(raced).toBe(true);
    expect(r).toMatchObject({ ok: true, data: { status: "awaiting_consent", started: false, consent: null } });
    expect((r as { data: { card: string } }).data.card).toMatch(/^K-\d+$/);
    expect(env.deps.ports.runner.calls).toHaveLength(0);
    const runs = (await env.db.query(`select r.status from runner_run r join task t on t.id = r.task_id where t.code = 'B-224'`)).rows;
    expect(runs.map((x: { status: string }) => x.status)).toEqual(["awaiting_consent"]);
  });

  /** 可控时序：带 hook 的 db，第一次遇到 match 的查询返回后跑一次 hook（模拟并发的另一次调用插进来） */
  const racy = (match: (text: string) => boolean, hook: () => Promise<void>) => {
    const db = env.deps.db;
    const st = { raced: false };
    const proxied = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== "query") return Reflect.get(target, prop, recv);
        return async (text: string, params?: unknown[]) => {
          const r = await target.query(text, params);
          if (!st.raced && match(text)) {
            st.raced = true;
            await hook();
          }
          return r;
        };
      },
    });
    return { st, ctx: { ...env.ctx(agent), deps: { ...env.deps, db: proxied } } };
  };
  const PENDING_SELECT = (t: string) => t.includes("from runner_run") && t.includes("status = 'awaiting_consent'") && t.startsWith("select");
  const statuses = async (task: string) => (await env.db.query(`select r.status from runner_run r join task t on t.id = r.task_id where t.code = $1 order by r.created_at`, [task])).rows.map((x: { status: string }) => x.status);

  it("r2 G5：A 读到等同意执行后，B 凭新授权把它启动并作废同意卡 → A 不把它覆盖成 declined，返回当前状态，不重复启动", async () => {
    await setup("B-225", 525, sha("6"), { category: "local_smoke", run: LOUD });
    const a0 = await call(checkRun, { project: "h5player", task: "B-225", check: "C1" });
    expect(a0.data.status).toBe("awaiting_consent");
    env.deps.ports.runner.hold();
    let g: { data: { grant: string } } | null = null;
    let b: { data: { status: string; run: string; started: boolean } } | null = null;
    const { st, ctx } = racy(PENDING_SELECT, async () => {
      g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-225", check: "C1", reason: "并发" }, human);
      b = await call(checkRun, { project: "h5player", task: "B-225", check: "C1" });
    });
    tick();
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-225", check: "C1" });
    expect(st.raced).toBe(true);
    expect(b!.data).toMatchObject({ status: "running", run: a0.data.run, started: true });
    expect(r).toMatchObject({ ok: true, data: { run: a0.data.run, status: "running", started: false } });
    expect(env.deps.ports.runner.calls).toHaveLength(1);
    expect(await statuses("B-225")).toEqual(["running"]);
    env.deps.ports.runner.release();
    const s = await call(checkRunStatus, { project: "h5player", task: "B-225", run: a0.data.run, wait_seconds: 30 });
    expect(s.data.runs[0]).toMatchObject({ status: "done", outcome: "pass" });
    expect(await statuses("B-225")).toEqual(["done"]);
    await call(runnerRevoke, { grant: g!.data.grant }, human);
  });

  it("r2 G5：两次调用都凭授权要复用同一条等同意执行 → 后到的返回当前状态（不报冲突、不重复启动）", async () => {
    await setup("B-226", 526, sha("7"), { category: "local_smoke", run: LOUD });
    const a0 = await call(checkRun, { project: "h5player", task: "B-226", check: "C1" });
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-226", check: "C1", reason: "并发" }, human);
    env.deps.ports.runner.hold();
    let b: { data: { status: string; started: boolean } } | null = null;
    const { st, ctx } = racy(PENDING_SELECT, async () => {
      b = await call(checkRun, { project: "h5player", task: "B-226", check: "C1" });
    });
    tick();
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-226", check: "C1" });
    expect(st.raced).toBe(true);
    expect(b!.data).toMatchObject({ status: "running", started: true });
    expect(r).toMatchObject({ ok: true, data: { run: a0.data.run, status: "running", started: false } });
    expect(env.deps.ports.runner.calls).toHaveLength(1);
    expect(await statuses("B-226")).toEqual(["running"]);
    env.deps.ports.runner.release();
    await call(checkRunStatus, { project: "h5player", task: "B-226", run: a0.data.run, wait_seconds: 30 });
    await call(runnerRevoke, { grant: g.data.grant }, human);
  });

  it("r2 G5：凭授权新开一条时，另一次调用已在事务外检查后开跑 → 开跑事务内复核到在跑，runner_busy，不开第二条", async () => {
    await setup("B-227", 527, sha("8"), { category: "local_smoke", run: LOUD });
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-227", check: "C1", reason: "并发" }, human);
    env.deps.ports.runner.hold();
    let b: { data: { status: string; run: string } } | null = null;
    const { st, ctx } = racy(PENDING_SELECT, async () => {
      b = await call(checkRun, { project: "h5player", task: "B-227", check: "C1" });
    });
    tick();
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-227", check: "C1" });
    expect(st.raced).toBe(true);
    expect(b!.data.status).toBe("running");
    expect(r).toMatchObject({ ok: false, code: "runner_busy" });
    expect(env.deps.ports.runner.calls).toHaveLength(1);
    expect(await statuses("B-227")).toEqual(["running"]);
    env.deps.ports.runner.release();
    await call(checkRunStatus, { project: "h5player", task: "B-227", run: b!.data.run, wait_seconds: 30 });
    await call(runnerRevoke, { grant: g.data.grant }, human);
  });

  const pendingCards = async (task: string) =>
    (await env.db.query(`select c.code from card c join task t on t.id = c.task_id where t.code = $1 and c.status = 'pending' order by c.code`, [task])).rows.map((x: { code: string }) => x.code);
  const cardStatus = async (code: string) => (await env.db.query(`select status from card where code = $1`, [code])).rows[0].status;

  it("r3 H3：人同意跑 A，分支推进到 B（命令不变）再 check_run → 出新同意卡、不执行；没答的卡遇到新提交 / 改命令也作废重问", async () => {
    await setup("B-228", 528, sha("a1"), { category: "local_smoke", run: LOUD });
    const a = await call(checkRun, { project: "h5player", task: "B-228", check: "C1" });
    expect(a.data).toMatchObject({ status: "awaiting_consent", commit: sha("a1") });
    await call(cardDecideTool, { project: "h5player", card: a.data.card, decision: "confirm", answers: { q: "yes" }, via: "cli" }, human);
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 528, sha: sha("b1"), source_branch: "fix/B-228" });
    tick();
    const b = await call(checkRun, { project: "h5player", task: "B-228", check: "C1" });
    expect(b.data).toMatchObject({ status: "awaiting_consent", started: false, commit: sha("b1") });
    expect(b.data.card).not.toBe(a.data.card);
    expect(b.data.run).not.toBe(a.data.run);
    expect(env.deps.ports.runner.calls).toHaveLength(0);
    // 旧同意不再有效：旧执行记 declined 并写明原因；人已答的卡保持原样（历史）
    const old = (await call(checkRunStatus, { project: "h5player", task: "B-228", run: a.data.run })).data.runs[0];
    expect(old).toMatchObject({ status: "declined", commit: sha("a1") });
    expect(old.summary).toMatch(/本次请求已变.*提交/);
    expect(await cardStatus(a.data.card)).toBe("confirmed");
    expect(await pendingCards("B-228")).toEqual([b.data.card]);

    // 没答的卡（展示 B）遇到新提交 C → 卡作废、重新出卡
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 528, sha: sha("c1"), source_branch: "fix/B-228" });
    tick();
    const c = await call(checkRun, { project: "h5player", task: "B-228", check: "C1" });
    expect(c.data).toMatchObject({ status: "awaiting_consent", commit: sha("c1") });
    expect(await cardStatus(b.data.card)).toBe("void");
    expect(await pendingCards("B-228")).toEqual([c.data.card]);

    // 改命令（提交不变）→ 同样作废重问
    await call(checksUpsert, { project: "h5player", task: "B-228", checks: [{ code: "C1", name: "冒烟", category: "local_smoke", criteria: { text: "单测通过" }, run: { ...LOUD, commands: ["node scripts/player-smoke.mjs --quiet"] } }] });
    tick();
    const d = await call(checkRun, { project: "h5player", task: "B-228", check: "C1" });
    expect(d.data.status).toBe("awaiting_consent");
    expect(await cardStatus(c.data.card)).toBe("void");
    expect(await pendingCards("B-228")).toEqual([d.data.card]);
    expect(env.deps.ports.runner.calls).toHaveLength(0);

    // 答了最新这张、头提交没变 → 才在卡上展示的提交上跑
    await call(cardDecideTool, { project: "h5player", card: d.data.card, decision: "confirm", answers: { q: "yes" }, via: "cli" }, human);
    const e = await call(checkRun, { project: "h5player", task: "B-228", check: "C1", wait_seconds: 30 });
    expect(e.data).toMatchObject({ status: "done", run: d.data.run, commit: sha("c1"), consent: { card: d.data.card } });
    expect(env.deps.ports.runner.calls.map((x) => x.commit)).toEqual([sha("c1")]);
  });

  it("r3 H3：常驻授权不绑提交——等同意的执行是 A，推到 B 后凭授权照样复用、在 B 上跑", async () => {
    await setup("B-229", 529, sha("a2"), { category: "local_smoke", run: LOUD });
    const a = await call(checkRun, { project: "h5player", task: "B-229", check: "C1" });
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 529, sha: sha("b2"), source_branch: "fix/B-229" });
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-229", check: "C1", reason: "x" }, human);
    tick();
    const r = await call(checkRun, { project: "h5player", task: "B-229", check: "C1", wait_seconds: 30 });
    expect(r.data).toMatchObject({ status: "done", run: a.data.run, commit: sha("b2"), consent: { via: "standing" } });
    expect(await cardStatus(a.data.card)).toBe("void");
    await call(runnerRevoke, { grant: g.data.grant }, human);
  });

  it("r3 H4：两次并发 check_run（都在事务外读到「无待同意执行」）→ 只留一张卡、一条等待执行；随后常驻授权开跑不留孤儿卡", async () => {
    await setup("B-230", 530, sha("a3"), { category: "local_smoke", run: LOUD });
    let b: { data: { status: string; card: string; run: string } } | null = null;
    const { st, ctx } = racy(PENDING_SELECT, async () => {
      b = await call(checkRun, { project: "h5player", task: "B-230", check: "C1" });
    });
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-230", check: "C1" });
    expect(st.raced).toBe(true);
    expect(b!.data.status).toBe("awaiting_consent");
    expect(r).toMatchObject({ ok: true, data: { status: "awaiting_consent", card: b!.data.card, run: b!.data.run } });
    expect(await statuses("B-230")).toEqual(["awaiting_consent"]);
    expect(await pendingCards("B-230")).toEqual([b!.data.card]);

    // 真并发再来几次：仍然只有这一张卡
    const many = await Promise.all([1, 2, 3].map(() => call(checkRun, { project: "h5player", task: "B-230", check: "C1" })));
    expect(new Set(many.map((x) => x.data.card))).toEqual(new Set([b!.data.card]));
    expect(await statuses("B-230")).toEqual(["awaiting_consent"]);

    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-230", check: "C1", reason: "x" }, human);
    tick();
    const s = await call(checkRun, { project: "h5player", task: "B-230", check: "C1", wait_seconds: 30 });
    expect(s.data).toMatchObject({ status: "done", run: b!.data.run, consent: { via: "standing" } });
    expect(await pendingCards("B-230")).toEqual([]);
    expect(await statuses("B-230")).toEqual(["done"]);
    await call(runnerRevoke, { grant: g.data.grant }, human);
  });

  it("r3 H4：旧数据里同一检查项挂着多条等同意执行 → 锁内只留最近一条，其余作废；常驻授权开跑时别的等同意执行也作废", async () => {
    const s0 = await setup("B-231", 531, sha("a4"), { category: "local_smoke", run: LOUD });
    const a = await call(checkRun, { project: "h5player", task: "B-231", check: "C1" });
    // 模拟修复前并发留下的第二条：另一张待答卡 + 一条等同意执行
    const ask = TOOLS.get("ask_human")!;
    const extra = await call(ask, { project: "h5player", task: "B-231", sessionId: "sess-runner", why_human: "x", mode: "blocking", question: "旧同意卡" });
    const cid = (await env.db.query(`select id from card where code = $1`, [extra.data.card])).rows[0].id;
    await env.db.query(
      `insert into runner_run(project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, card_id, requested_by, created_at)
       select project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, $2, requested_by, created_at - interval '1 minute' from runner_run where id::text like $1`,
      [`${a.data.run.slice(4)}%`, cid],
    );
    void s0;
    expect(await statuses("B-231")).toEqual(["awaiting_consent", "awaiting_consent"]);
    const b = await call(checkRun, { project: "h5player", task: "B-231", check: "C1" });
    expect(b.data).toMatchObject({ status: "awaiting_consent", card: a.data.card, run: a.data.run });
    expect(await cardStatus(extra.data.card)).toBe("void");
    expect(await statuses("B-231")).toEqual(["declined", "awaiting_consent"]);

    // 再造一条遗留，这次凭常驻授权开跑：复用最近一条，遗留那条连同它的卡作废
    const extra2 = await call(ask, { project: "h5player", task: "B-231", sessionId: "sess-runner", why_human: "x", mode: "blocking", question: "旧同意卡 2" });
    const cid2 = (await env.db.query(`select id from card where code = $1`, [extra2.data.card])).rows[0].id;
    await env.db.query(
      `insert into runner_run(project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, card_id, requested_by, created_at)
       select project_id, task_id, check_id, mr_iid, commit_sha, spec, spec_hash, criteria_hash, status, $2, requested_by, created_at - interval '30 seconds' from runner_run where id::text like $1`,
      [`${a.data.run.slice(4)}%`, cid2],
    );
    const g = await call(runnerAllow, { project: "h5player", effect: "出声", task: "B-231", check: "C1", reason: "x" }, human);
    tick();
    const r = await call(checkRun, { project: "h5player", task: "B-231", check: "C1", wait_seconds: 30 });
    expect(r.data).toMatchObject({ status: "done", run: a.data.run, consent: { via: "standing" } });
    expect(await pendingCards("B-231")).toEqual([]);
    expect(await statuses("B-231")).toEqual(["declined", "declined", "done"]);
    await call(runnerRevoke, { grant: g.data.grant }, human);
  });

  /** 事务里的连接也挂 hook：withTx 走 db.connect()，在拿到的连接上第一次遇到 match 的查询返回后跑一次 hook（hook 拿到该连接，可在同一事务里查询） */
  const racyTx = (match: (text: string) => boolean, hook: (client: { query: (t: string, p?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }) => Promise<void>) => {
    const db = env.deps.db;
    const st = { raced: false };
    const proxied = new Proxy(db, {
      get(target, prop, recv) {
        // 只接管 runWrite / withTx 的 db.connect()；其余（含 pool.query 内部带回调的 connect）原样交给真连接池
        if (prop !== "connect") {
          const v = Reflect.get(target, prop, recv);
          return typeof v === "function" ? v.bind(target) : v;
        }
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(c, p2, r2) {
              if (p2 !== "query") return Reflect.get(c, p2, r2);
              return async (text: string, params?: unknown[]) => {
                const r = await c.query(text, params);
                if (!st.raced && typeof text === "string" && match(text)) {
                  st.raced = true;
                  await hook(c);
                }
                return r;
              };
            },
          });
        };
      },
    });
    return { st, ctx: { ...env.ctx(agent), deps: { ...env.deps, db: proxied } } };
  };
  const CHECK_LOCK = (t: string) => t.includes(`from "check"`) && t.includes("for update");
  const isDeadlock = (r: { ok: boolean; message?: string }) => !r.ok && /deadlock|40P01/i.test(r.message ?? "");

  it("r4 I1：出同意卡（锁检查项 → 建卡）与合入门（锁任务 → 写 verdict）并发不死锁：runner 先锁任务、再锁检查项", async () => {
    await setup("B-232", 532, sha("a5"), { category: "local_smoke", run: LOUD });
    // 可控时序：consentTx 拿到检查项行锁那一刻，起一次 gate_check，等它在库里排上我这个事务的锁（真被挡住）再放行。
    // 修前：consentTx 只锁了检查项，门判先拿到任务锁、写 verdict 时卡在检查项上；consentTx 建卡再锁任务 → 40P01。
    // 修后：consentTx 在锁检查项前已持任务锁，门判卡在 lockTask 上，等同意卡事务提交后照常判完。
    let gate: Promise<{ ok: boolean; message?: string; data?: { result: string } }> | null = null;
    const { st, ctx } = racyTx(CHECK_LOCK, async (c) => {
      const xid = String((await c.query(`select txid_current()::text as x`)).rows[0]!.x);
      gate = invokeTool(gateCheckTool, env.ctx(agent), { project: "h5player", mr_iid: 532, auto_fetch: false }) as never;
      const until = Date.now() + 10_000;
      for (;;) {
        const w = await env.db.query(`select 1 from pg_locks where locktype = 'transactionid' and transactionid::text = $1 and not granted limit 1`, [xid]);
        if (w.rows[0]) break;
        if (Date.now() > until) throw new Error("门判没有排上同意卡事务的锁（时序没对上）");
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    const r = await invokeTool(checkRun, ctx, { project: "h5player", task: "B-232", check: "C1" });
    expect(st.raced).toBe(true);
    const g = await gate!;
    expect(isDeadlock(r as never)).toBe(false);
    expect(isDeadlock(g)).toBe(false);
    expect(r).toMatchObject({ ok: true, data: { status: "awaiting_consent", started: false } });
    expect(g).toMatchObject({ ok: true });
    expect(await statuses("B-232")).toEqual(["awaiting_consent"]);
    expect(await pendingCards("B-232")).toEqual([(r as { data: { card: string } }).data.card]);
  });

  it("r4 I1：同一任务上 check_run（出同意卡）与 gate_check 真并发多轮，没有死锁，两边都成功", async () => {
    await setup("B-233", 533, sha("a6"), { category: "local_smoke", run: LOUD });
    for (let n = 0; n < 6; n++) {
      // 每轮先把上一轮的等同意执行与卡作废，让 check_run 每轮都走「建卡」路径（锁任务）
      await env.db.query(`update card set status = 'void' where status = 'pending' and id in (select r.card_id from runner_run r join task t on t.id = r.task_id where t.code = 'B-233')`);
      await env.db.query(`update runner_run set status = 'declined', finished_at = now() where status = 'awaiting_consent' and task_id = (select id from task where code = 'B-233')`);
      const [a, b, c] = await Promise.all([
        invokeTool(checkRun, env.ctx(agent), { project: "h5player", task: "B-233", check: "C1" }),
        invokeTool(gateCheckTool, env.ctx(agent), { project: "h5player", mr_iid: 533, auto_fetch: false }),
        invokeTool(gateCheckTool, env.ctx(agent), { project: "h5player", mr_iid: 533, auto_fetch: false }),
      ]);
      for (const x of [a, b, c]) expect(isDeadlock(x as never), JSON.stringify(x).slice(0, 300)).toBe(false);
      expect(a).toMatchObject({ ok: true, data: { status: "awaiting_consent" } });
      expect(b).toMatchObject({ ok: true });
      expect(c).toMatchObject({ ok: true });
    }
    expect(env.deps.ports.runner.calls).toHaveLength(0);
  });
});

describe("执行中", () => {
  it("同一检查项在跑时不能再开；check_run_status 等它跑完", async () => {
    await setup("B-214", 514, sha("0"));
    env.deps.ports.runner.hold();
    const a = await call(checkRun, { project: "h5player", task: "B-214", check: "C1" });
    expect(a.data.status).toBe("running");
    expect(await callRaw(checkRun, { project: "h5player", task: "B-214", check: "C1" })).toMatchObject({ ok: false, code: "runner_busy" });
    env.deps.ports.runner.release();
    const s = await call(checkRunStatus, { project: "h5player", task: "B-214", run: a.data.run, wait_seconds: 30 });
    expect(s.data.runs[0]).toMatchObject({ status: "done", outcome: "pass" });
  });
});

describe("情形 ↔ 用例（gix-10002）", () => {
  const CASES = [
    { situation: "切后台 20 秒回来画面继续走", test: `${TEST_FILE} › 切后台 20 秒回来画面继续走` },
    { situation: "整份测试全绿时的另一条情形", test: `${TEST_FILE} › 不存在的用例` },
  ];
  const TAP = `TAP version 13
1..1
ok 1 - ${TEST_FILE} # time=100ms {
    1..1
    ok 1 - 切后台 20 秒回来画面继续走 # time=5ms
}
`;

  it("跑完出一条情形一个结果：来自 TAP；没有逐用例报告时不出", async () => {
    const s = await seedTask(env, {
      task: "B-215",
      mrIid: 515,
      checks: [{ code: "C1", category: "unit", criteria: { text: "单测过", cases: CASES, run: { ...RUN, tap: "out/tests.tap" } } }],
    });
    await env.db.query(`update project set local_repo_path = '/repo/h5player' where id = $1`, [s.projectId]);
    await env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 515, sha: sha("g1"), source_branch: "fix/B-215" });
    env.deps.ports.runner.tapContent = TAP;

    const r = await runAndWait("B-215");
    expect(r.data).toMatchObject({ status: "done", outcome: "pass" });
    expect(r.data.summary).toMatch(/2 条情形：1 过；1 条没对上用例/);
    const ev = (await env.db.query(`select facts from evidence where id = $1`, [r.data.evidence_id])).rows[0];
    expect(ev.facts.case_source).toBe("tap");
    expect(ev.facts.case_results).toEqual([
      expect.objectContaining({ situation: CASES[0]!.situation, status: "passed", case_name: `${TEST_FILE} > 切后台 20 秒回来画面继续走` }),
      expect.objectContaining({ situation: CASES[1]!.situation, status: "not_found" }),
    ]);
    expect(env.deps.ports.runner.calls[0]!.spec.tap).toBe("out/tests.tap");

    // 任务视图把情形和结果带出去（界面没改版前接口先就绪）
    const v = await call(taskGet, { project: "h5player", task: "B-215", detail: "full" });
    const c = [...v.data.checks.rule, ...v.data.checks.agent].find((x: { code: string }) => x.code === "C1");
    expect(c.criteria.cases).toEqual(CASES);
    expect(c.case_source).toBe("tap");
    expect(c.case_results[0]).toMatchObject({ status: "passed" });

    // 判据没 cases 的检查项不出 case_results；换 junit 时 source 标 junit
    const s2 = await setup("B-216", 516, sha("g2"), { run: { ...RUN, junit: "out/junit.xml" } });
    env.deps.ports.runner.junitXml = junit("assertion");
    const r2 = await runAndWait("B-216");
    const ev2 = (await env.db.query(`select facts from evidence where id = $1`, [r2.data.evidence_id])).rows[0];
    expect(ev2.facts.case_source).toBe("junit");
    expect(ev2.facts.case_results).toBeUndefined();
    expect(ev2.facts.cases).toHaveLength(2);
    void s2;
  });
});

describe("架构检查（融合 W1，FX-D3；契约 X3）", () => {
  /** 契约 X3 §3.10 的写法：预检放 setup（失败 = 环境异常），arch gate 放 commands；这里由假 runner 端口按退出码出结果，不跑真的 arch gate */
  const GATE = 'ARCH_SOURCE_ROOT_GIX3="$PWD" npm --prefix "$ARCH_DESK" run -s arch -- gate --project gix3 --base origin/main --schema 1';
  const ARCH_RUN = {
    setup: [`${GATE} --preflight`],
    commands: [`mkdir -p .gix && ${GATE} --json --tap .gix/arch-gate.tap`],
    requires: { bins: ["git", "npm"], env: ["ARCH_DESK"] },
    tap: ".gix/arch-gate.tap",
    timeout_sec: 600,
  };
  const ARCH = { name: "架构检查：不新增违反架构规矩的依赖、环和没描述的依赖", category: "architecture", criteria: { text: "相对目标分支，不新增违规、环度不升、不新增未描述依赖、人拥有的文件都已登记" } };

  it("登记带 run 的架构检查；执行机按退出码判红绿，证据级别 runner、绑 MR 头提交；门缺项走 kind:check；界面名「架构检查」", async () => {
    await setup("B-290", 590, sha("a1"), { run: null });
    // 不带 run：预检说取不到证据（只有本机替跑一条来源）
    const r0 = await call(checksUpsert, { project: "h5player", task: "B-290", checks: [{ code: "C1", ...ARCH }] });
    expect(r0.data.probes.find((p: { check: string }) => p.check === "C1")).toMatchObject({ source: "runner", status: "block" });
    expect(r0.next.text).toMatch(/架构检查没登记执行命令/);
    // 没证据时绑提交（不落到包指纹），提示登记 arch gate
    const st0 = (await call(checkStatus, { project: "h5player", task: "B-290", check: "C1" })).data.checks[0];
    expect(st0).toMatchObject({ category: "architecture", state: "missing", subject_kind: "commit", subject_ref: sha("a1") });
    expect(st0.hint).toMatch(/arch gate/);

    // 带 run 登记：守卫型，needs_red_first 默认 false；默认证据级别 independent（不是 sealed）
    const r1 = await call(checksUpsert, { project: "h5player", task: "B-290", checks: [{ code: "C1", ...ARCH, run: ARCH_RUN }] });
    const c1 = r1.data.checks.find((c: { code: string }) => c.code === "C1");
    expect(c1).toMatchObject({ category: "architecture", needs_red_first: false, required_level: "independent" });
    expect(c1.criteria.run).toMatchObject({ setup: ARCH_RUN.setup, commands: ARCH_RUN.commands, tap: ".gix/arch-gate.tap" });
    expect(r1.data.probes.find((p: { check: string }) => p.check === "C1")).toMatchObject({ source: "runner", status: "ok" });

    // 退出码 1（新增违规）→ 未通过；门上是 kind:check 缺项，归智能体
    env.deps.ports.runner.script((cmd, phase) => (phase === "run" ? { exit_code: 1, stderr: "新增 1 处违反架构规矩" } : { exit_code: 0 }));
    const red = await runAndWait("B-290");
    expect(red.data).toMatchObject({ status: "done", outcome: "fail", commit: sha("a1") });
    expect(red.data.verdict).toMatchObject({ state: "fail", subject_ref: sha("a1") });
    expect(env.deps.ports.runner.calls.at(-1)!.spec).toMatchObject({ setup: ARCH_RUN.setup, commands: ARCH_RUN.commands, tap: ".gix/arch-gate.tap" });
    const g1 = await call(gateCheckTool, { project: "h5player", mr_iid: 590, auto_fetch: false });
    expect(g1.data.result).not.toBe("pass");
    expect(g1.data.missing.filter((m: { kind: string }) => m.kind === "check")).toEqual([expect.objectContaining({ kind: "check", ref: "C1", state: "fail", who: "agent" })]);

    // 预检（setup）退出码 2 → 环境异常，不算未通过（契约 §0.3、P3）
    env.deps.ports.runner.script((cmd, phase) => (phase === "setup" ? { exit_code: 2, stderr: "ARCH_SOURCE_ROOT_GIX3 不是 git 工作树" } : { exit_code: 0 }));
    expect((await runAndWait("B-290")).data.verdict.state).toBe("env_error");

    // 退出码 0 → 通过；证据来源 / 级别都是 runner；门变绿
    env.deps.ports.runner.reset();
    const green = await runAndWait("B-290");
    expect(green.data.verdict).toMatchObject({ state: "pass", subject_ref: sha("a1") });
    const ev = (await env.db.query(`select source, level, commit_sha, outcome from evidence where id = $1`, [green.data.evidence_id])).rows[0];
    expect(ev).toMatchObject({ source: "runner", level: "runner", commit_sha: sha("a1"), outcome: "pass" });
    const g2 = await call(gateCheckTool, { project: "h5player", mr_iid: 590, auto_fetch: false });
    expect(g2.data.missing.filter((m: { kind: string }) => m.kind === "check")).toEqual([]);
    expect(g2.data.result).toBe("pass");

    // 任务视图（放行门「能信吗」、看板用的）带界面名
    const v = await call(taskGet, { project: "h5player", task: "B-290", detail: "full" });
    const c = [...v.data.checks.rule, ...v.data.checks.agent].find((x: { code: string }) => x.code === "C1");
    expect(c).toMatchObject({ category: "architecture", category_label: "架构检查" });
  });
});
