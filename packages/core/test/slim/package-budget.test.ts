import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { PACKAGE_BUDGET, prune, sizeOf } from "../../src/modules/round/package.ts";
import { agent, call, HUMAN, seedProject } from "../w1/helpers.ts";

/**
 * gix#10021：任务包（task_claim 返回的 package）不超过 16KB。
 * 按 gix#10014 的形状拼一个大任务：领过 2 段、9 版方案、31 条条文、7 项检查（都还没过，给全）、
 * 长 issue 原文、8 个节点、一段长汇报、一条没答的发问、一条没结论的审核意见；文字长度按真实 gix#10014 的平均值。
 */

let env: TestEnv;
const S = "worker-10014";
const A = agent(S);
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));
const long = (seed: string, n: number) => (seed.repeat(Math.ceil(n / seed.length))).slice(0, n);
// 真实 gix#10014：条文正文平均约 55 字、出处约 70 字节；检查项按真实 gix#10018（7 项都没过）：名字约 25 字、判据约 60 字
const said = "智能体开工前读的任务包里同样的条文给了两份，检查项判据也各给一份，已通过的还带着全部运行记录。";
const codeRef = (i: number) => `packages/core/src/modules/round/package.ts:${10 + i}-${20 + i}；skills/gix-claim/SKILL.md:${70 + i}`;

beforeAll(async () => {
  env = await createTestEnv("pkg_budget");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("任务包大小上限（gix#10021）", () => {
  it("gix#10014 形状（2 段、9 版方案、31 条条文、7 项检查）拼出的任务包 ≤ 16KB，且还缺的检查项、开工约定全文、最新方案、没答的发问、没结论的审核意见都在", async () => {
    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 14, title: "开始门首屏只留三句人话、图和要你拍板的", labels: ["gix", "feature"], description: long(`${said}\n- 做什么：`, 6000) });
    await call(env, "task_claim", { task: "h5player#14", sessionId: S }, A);

    // 7 项检查：单测带执行命令和情形，另有人工看
    const checks = Array.from({ length: 7 }, (_, i) => ({
      name: `第 ${i + 1} 项：${long(said, 22)}`,
      category: i < 5 ? "unit" : "manual",
      criteria: {
        text: long(said, 60),
        cases: [{ situation: long(said, 20), expect: long(said, 15), test: `test/start/x${i}.test.ts › 情形 ${i}` }],
        ...(i < 5 ? { run: { setup: ["pnpm install --frozen-lockfile"], commands: [`pnpm --filter @gix3/core test -- test/start/x${i}.test.ts`], shell_init: "source ~/.nvm/nvm.sh && nvm use 22 >/dev/null", requires: { bins: ["pnpm"] }, test_files: [`packages/core/test/start/x${i}.test.ts`], timeout_sec: 600 } } : {}),
      },
    }));
    await call(env, "checks_upsert", { task: "h5player#14", sessionId: S, checks }, A);

    // 31 条条文（开工约定），按真实分布：now / goal / out / done / how
    const parts = ["now", "now", "now", "now", "goal", "goal", "goal", "goal", "goal", "goal", "out", "out", "done", "done", "done", "done", "done", "done", "done", "how"] as const;
    const statements = Array.from({ length: 31 }, (_, i) => ({
      part: parts[i % parts.length]!,
      text: `第 ${i + 1} 条：${long(said, 52)}`,
      source: i % 3 === 0 ? { kind: "agent", why: long(said, 40) } : { kind: "code", ref: codeRef(i) },
    }));
    tick();
    await call(env, "plan_submit", {
      task: "h5player#14", sessionId: S, phase: "start",
      intent: { statements, readiness: "ready", reason: "每条都有出处", line: long(said, 60), worth: long(said, 40), cost: { size: "约 2 天", hard: ["技能"] }, plain: { problem: long(said, 40), impact: long(said, 40), change: long(said, 40) } },
    }, A);

    // 9 版方案，每版正文约 4KB、带影响范围、动了哪里、偏离
    for (let v = 1; v <= 9; v++) {
      tick();
      await call(env, "plan_submit", {
        task: "h5player#14", sessionId: S,
        body: `## 方案 v${v}\n${long(`${said}\n`, 1400)}`, impact_paths: ["packages/core/src/modules/round/**", "packages/ui/src/**", "skills/gix-claim/**"],
        summary: long(said, 60), outcome: long(said, 60), no_explain: "测试里不画图",
        areas: [{ name: long(said, 30), paths: ["packages/core/**"] }, { name: long(said, 30), paths: ["skills/**"] }],
        deviations: [{ what: long(said, 20), agreed: long(said, 40), actual: long(said, 40), why: long(said, 40) }],
        rejected: [{ option: long(said, 20), why: long(said, 60) }],
      }, A);
    }
    // 8 个节点、一条没答的发问、一条没结论的审核意见
    for (let i = 1; i <= 8; i++) { tick(); await call(env, "milestone", { task: "h5player#14", sessionId: S, name: `节点 ${i}`, note: long(said, 120) }, A); }
    const ask = await call(env, "ask_human", { task: "h5player#14", sessionId: S, question: "事件名用哪个？", why_human: "对外接口命名", mode: "proceeding", options: [{ id: "a", label: "timeshift" }, { id: "b", label: "seek" }], suggestion: { option: "a", reason: "和现有一致" } }, A);
    await call(env, "review_finding_add", { project: "h5player", task: "h5player#14", text: "重试时没有清计时器", by_kind: "human", by: "qingkong" }, HUMAN);

    // 第 1 段汇报（长），第 2 段领取
    tick();
    await call(env, "round_report", { task: "h5player#14", sessionId: S, done: long(said, 900), remaining: long(said, 300), decisions: [long(said, 200), long(said, 200)] }, A);
    tick();
    const pkg = (await call(env, "task_claim", { task: "h5player#14", sessionId: S }, A)).data.package;

    const size = sizeOf(pkg);
    console.log(`gix#10014 形状任务包：${size} 字节（上限 ${PACKAGE_BUDGET}），截短：${pkg.trimmed.join("、") || "无"}`);
    expect(PACKAGE_BUDGET).toBe(16384);
    expect(size).toBeLessThanOrEqual(16384);

    expect(pkg.segment.n).toBe(2);
    // 开工约定全文：31 条正文一字不少
    expect(pkg.start_contract.items).toHaveLength(31);
    expect(pkg.start_contract.items.map((x: { text: string }) => x.text)).toEqual(statements.map((s) => s.text));
    // 条文只给一份：intent 不再带 statements
    expect(pkg.intent).toMatchObject({ version: 1, readiness: "ready" });
    expect(pkg.intent.statements).toBeUndefined();
    // 还缺的检查项：7 项都在，没过的给全（判据正文、情形、执行命令）
    expect(pkg.missing.map((m: { code: string }) => m.code)).toEqual(["C1", "C2", "C3", "C4", "C5", "C6", "C7"]);
    // 这个形状（7 项都没过 + 31 条长约定）是极端情况：最后几步会截短没过项的判据、情形只给条数，名字、执行命令和还缺什么不截
    expect(pkg.checks.map((c: { name: string }) => c.name)).toEqual(checks.map((c) => c.name));
    expect(pkg.checks[0].criteria.text.startsWith(checks[0]!.criteria.text.slice(0, 20))).toBe(true);
    expect(pkg.checks[0].criteria.run).toEqual({ commands: checks[0]!.criteria.run!.commands });
    expect(pkg.missing[0]).toMatchObject({ code: "C1", state: "missing", reason: expect.any(String), hint: expect.stringContaining("check_run") });
    expect(pkg.trimmed.length).toBeGreaterThan(0);
    expect(pkg.trimmed).not.toContain("只给索引");
    expect(pkg.checks_baseline.checks).toEqual(Array.from({ length: 7 }, (_, i) => ({ code: `C${i + 1}`, fp: expect.stringMatching(/^[0-9a-f]{12}$/) })));
    // 最新方案 + 版本列表
    expect(pkg.plan).toMatchObject({ version: 10 });
    expect(pkg.plan.body).toContain("## 方案 v9");
    expect(pkg.plan_history.map((h: { version: number }) => h.version)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // 没答的发问、没结论的审核意见
    expect(pkg.asks).toEqual([expect.objectContaining({ code: ask.data.card, status: "pending", question: "事件名用哪个？" })]);
    expect(pkg.open_review_findings).toEqual([expect.objectContaining({ text: "重试时没有清计时器" })]);
    // 省掉的全文写明怎么取
    expect(Object.values(pkg.more).join("\n")).toContain("task_get detail=full");
  });

  it("已通过的检查项只给一行；没开工约定的任务照旧给 issue 原文和整合结论", async () => {
    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 15, title: "小任务", labels: [], description: "切后台回来黑屏" });
    await call(env, "task_claim", { task: "h5player#15", sessionId: "w15" }, agent("w15"));
    await call(env, "checks_upsert", { task: "h5player#15", checks: [{ name: "人工看", category: "manual", criteria: { text: "回来不黑屏" } }, { name: "再看一次", category: "manual", criteria: { text: "切两次也不黑屏" } }] }, agent("w15"));
    env.deps.ports.gitlab.seedMr("web/h5player", { iid: 150, sha: "a".repeat(40) });
    env.deps.ports.gitlab.seedMrChanges("web/h5player", 150, ["src/a.ts"]);
    await call(env, "round_report", { task: "h5player#15", sessionId: "w15", done: "实现", mr_iid: 150, head_sha: "a".repeat(40) }, agent("w15"));
    await call(env, "evidence_fetch", { project: "h5player", task: "#15", source: "manual", check: "C1", outcome: "pass", quote: "看过了" }, HUMAN);
    const pkg = (await call(env, "task_claim", { task: "h5player#15", sessionId: "w15" }, agent("w15"))).data.package;
    expect(pkg.checks[0]).toEqual({ code: "C1", name: "人工看", state: "pass" });
    expect(pkg.checks[1]).toMatchObject({ code: "C2", name: "再看一次", category: "manual", criteria: { text: "切两次也不黑屏" } });
    expect(pkg.missing).toEqual([expect.objectContaining({ code: "C2" })]);
    expect(pkg.issue.description).toBe("切后台回来黑屏");
    expect(pkg).toMatchObject({ start_contract: null, intent: null, checks_baseline: null, plan: null, trimmed: [] });
    expect(pkg.mrs).toEqual([expect.objectContaining({ mr_iid: 150 })]);
  });

  it("prune 去掉嵌套的 null 和空对象，保留空数组", () => {
    expect(prune({ a: null, b: { c: undefined, d: {} }, e: [], f: [null, 1], g: 0, h: "" })).toEqual({ e: [], f: [null, 1], g: 0, h: "" });
  });

  it("审核意见 / 发问特别长时也不超过 16384 字节：先截长文字、最后只给索引，编号和状态都在", async () => {
    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 16, title: "长意见", labels: [] });
    await call(env, "task_claim", { task: "h5player#16", sessionId: "w16" }, agent("w16"));
    const huge = long("重试时没有清计时器，", 6000);
    for (let i = 0; i < 3; i++) await call(env, "review_finding_add", { project: "h5player", task: "h5player#16", text: `${i}${huge}`, by_kind: "human", by: "qingkong" }, HUMAN);
    const pkg = (await call(env, "task_claim", { task: "h5player#16", sessionId: "w16" }, agent("w16"))).data.package;
    expect(sizeOf(pkg)).toBeLessThanOrEqual(16384);
    expect(pkg.open_review_findings).toHaveLength(3);
    expect(pkg.open_review_findings.every((f: { id: string; text: string }) => f.id && f.text.includes("more.full"))).toBe(true);
    expect(pkg.trimmed.length).toBeGreaterThan(0);
  });

  it("没过的检查项保留证据级别和副作用标注；完整 run 能按 more.checks 从 task_get detail=full 取回", async () => {
    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 17, title: "副作用", labels: [] });
    await call(env, "task_claim", { task: "h5player#17", sessionId: "w17" }, agent("w17"));
    const run = { setup: ["pnpm i"], commands: ["pnpm test"], side_effects: ["会出声"], timeout_sec: 300 };
    await call(env, "checks_upsert", { task: "h5player#17", checks: [{ name: "出声单测", category: "unit", required_level: "sealed", criteria: { text: "响一下" }, run }] }, agent("w17"));
    const pkg = (await call(env, "task_claim", { task: "h5player#17", sessionId: "w17" }, agent("w17"))).data.package;
    expect(pkg.checks[0]).toMatchObject({ code: "C1", required_level: "sealed", criteria: { run: { commands: ["pnpm test"], side_effects: ["会出声"] } } });
    expect(pkg.more.checks).toContain("task_get detail=full");
    const full = (await call(env, "task_get", { task: "h5player#17", detail: "full" }, agent("w17"))).data;
    expect([...full.checks.rule, ...full.checks.agent][0].criteria.run).toMatchObject(run);
  });

  it("条目特别多时只给索引还超：列表减半并写总数，按固定 16384 字节；只给索引时不是人确认的条文仍带 origin", async () => {
    env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 18, title: "很多意见", labels: [] });
    await call(env, "task_claim", { task: "h5player#18", sessionId: "w18" }, agent("w18"));
    await call(env, "plan_submit", { task: "h5player#18", phase: "start", intent: { statements: [{ part: "goal", text: "做完的样子", source: { kind: "agent", why: "明显" } }, { part: "now", text: "现在的样子", source: { kind: "inferred" } }], readiness: "ready", reason: "测试" } }, agent("w18"));
    const huge = long("重试时没有清计时器，", 6000);
    for (let i = 0; i < 120; i++) await call(env, "review_finding_add", { project: "h5player", task: "h5player#18", text: `${i}${huge}`, by_kind: "human", by: "qingkong" }, HUMAN);
    const pkg = (await call(env, "task_claim", { task: "h5player#18", sessionId: "w18" }, agent("w18"))).data.package;
    expect(sizeOf(pkg)).toBeLessThanOrEqual(16384);
    expect(pkg.trimmed).toContain("只给索引");
    expect(pkg.trimmed).toContain("列表只留前面的");
    expect(pkg.cut_lists.open_review_findings).toContain("共 120 条");
    expect(pkg.open_review_findings.length).toBeGreaterThan(0);
    expect(pkg.start_contract.items.map((x: { origin?: string }) => x.origin)).toEqual(["ai", "agent"]);
  }, 60000);
});
