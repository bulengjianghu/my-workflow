import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { GIX_GLOSSARY } from "../../src/modules/explain/glossary.ts";
import { codeRefWellFormed, lintIntent, normalizeIntent, parseCodeRef, termHits, type RepoView } from "../../src/modules/plan/intent-lint.ts";
import { Intent, intentCounts, intentHint } from "../../src/modules/plan/start.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** 任务模型质量（IQ）：「智能体定的」单列、出处能定位、术语有人话；K-25 回归样本 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (f: string) => {
  const j = JSON.parse(readFileSync(path.join(HERE, "fixtures", f), "utf8"));
  delete j._note;
  return Intent.parse(j);
};
const K25 = load("k25-intent.json");
const K25_NEW = load("k25-intent-rewritten.json");

/** 内存里的「主干」：文件名 → 行数 */
const repoOf = (files: Record<string, number>): RepoView => ({ ref: "main（aaaaaaaa）", files: new Set(Object.keys(files)), lines: async (p) => files[p] ?? null });

describe("「智能体定的」：新类别与旧数据兼容", () => {
  it("旧写法 inferred + ref「智能体定」读成 agent；理由从 text 拆到 why；别的 inferred 不动", () => {
    const n = normalizeIntent(K25);
    const ag = n.statements.filter((s) => s.source.kind === "agent");
    expect(ag).toHaveLength(1);
    expect(ag[0]!.text).toMatch(/^断线时判门（gate_check）.*稍后重试」。$/);
    expect(ag[0]!.source.why).toMatch(/^这三个调用按调用那一刻/);
    expect(ag[0]!.source.ref).toBeUndefined();
    expect(n.statements.filter((s) => s.source.kind === "inferred")).toHaveLength(5);
    // 只有 ref 前缀、没写理由的旧数据：照样归成 agent，why 留空
    expect(normalizeIntent({ statements: [{ part: "goal", text: "用 A", source: { kind: "inferred", ref: "智能体定：用 A 更简单" } }] }).statements[0]!.source).toEqual({ kind: "agent", ref: "用 A 更简单" });
  });

  it("计数：agent 不算推断也不算人说的；定位不了的代码出处按推断算", () => {
    expect(intentCounts(K25)).toEqual({ inferred: 5 + 3, unlocated: 3, agent: 1 });
    expect(intentCounts(K25_NEW)).toEqual({ inferred: 5, unlocated: 0, agent: 1 });
    const ready = (kind: "agent" | "inferred" | "code", ref?: string) =>
      intentHint({ readiness: "ready", reason: "x", statements: [{ part: "now", text: "a", source: { kind: "issue", ref: "#1" } }, { part: "goal", text: "b", source: { kind, ...(ref ? { ref } : {}), ...(kind === "agent" ? { why: "可撤回" } : {}) } }] });
    expect(ready("agent")).toBeNull();
    expect(ready("inferred")).toMatch(/1 条陈述来源是 inferred/);
    expect(ready("code", "src/a.ts")).toMatch(/1 条陈述来源是 inferred（推断，其中 1 条是代码出处定位不了/);
    expect(ready("code", "src/a.ts:3")).toBeNull();
  });
});

describe("出处定位", () => {
  it("写法：只到目录 / 没有行号 / 只有行号 / 不是文件位置 / 合格", () => {
    const codes = (ref: string) => parseCodeRef(ref).map((s) => s.problem?.code ?? "ok");
    expect(codes("packages/core/src/modules/gate/")).toEqual(["dir"]);
    expect(codes("packages/core/src/modules/gate/index.ts:3")).toEqual(["ok"]);
    expect(codes("packages/core/src/modules/gate:3")).toEqual(["dir"]);
    expect(codes("cli/src/queue.ts")).toEqual(["noline"]);
    expect(codes("a/b.ts:72、:108")).toEqual(["ok", "format"]);
    expect(codes("docs/决策.md:10-12；a/b.ts:3（ping）")).toEqual(["ok", "ok"]);
    expect(codes("看主干")).toEqual(["nopath"]);
    expect(codes("")).toEqual(["nopath"]);
    expect(codeRefWellFormed("a/b.ts:1-2；c.ts:3")).toBe(true);
  });

  it("对主干：路径不完整给出完整路径、找不到、对上多个、行号超出、合格", async () => {
    const repo = repoOf({ "packages/cli/src/queue.ts": 80, "packages/a/index.ts": 10, "packages/b/index.ts": 10, "docs/决策.md": 20 });
    const st = (ref: string) => ({ readiness: "needs_alignment" as const, reason: "x", statements: [{ part: "now" as const, text: "现状", source: { kind: "code" as const, ref } }] });
    const one = async (ref: string) => (await lintIntent(st(ref), { glossary: [], repo })).problems.map((p) => [p.code, p.detail]);
    expect(await one("cli/src/queue.ts:40")).toEqual([["partial", expect.stringContaining("写成 packages/cli/src/queue.ts:40")]]);
    expect(await one("packages/cli/src/nope.ts:4")).toEqual([["missing", expect.stringContaining("在主干 main（aaaaaaaa）上找不到")]]);
    expect(await one("index.ts:4")).toEqual([["ambiguous", expect.stringContaining("能对上 2 个文件")]]);
    expect(await one("packages/cli/src/queue.ts:90")).toEqual([["range", expect.stringContaining("只有 80 行")]]);
    expect(await one("packages/cli/src/queue.ts:40-58；docs/决策.md:3")).toEqual([]);
    expect(await one("cli/src/queue.ts")).toEqual([["noline", expect.stringContaining("写成 packages/cli/src/queue.ts:起-止")]]);
    // 没有仓库：只核写法
    const l = await lintIntent(st("cli/src/queue.ts:40"), { glossary: [] });
    expect(l).toMatchObject({ ok: true, repo_checked: false });
  });
});

describe("术语有人话", () => {
  const G = [{ word: "离线队列", use: "连不上时先存在本机的调用清单" }, { word: "补发" }];
  const S = (...texts: string[]) => texts.map((text) => ({ part: "now" as const, text, source: { kind: "inferred" as const } }));
  it("括号里的术语、紧跟括号人话、写了 use 原文都算解释过；同一个词整份任务模型解释一次就够", () => {
    expect(termHits(S("断线时先存在本机（离线队列）"), G)[0]).toMatchObject({ word: "离线队列", explained: true });
    expect(termHits(S("离线队列（断线时先存的调用）满了"), G)[0]).toMatchObject({ explained: true });
    expect(termHits(S("离线队列满了"), G)[0]).toMatchObject({ explained: false });
    expect(termHits(S("离线队列（q）满了"), G)[0]).toMatchObject({ explained: false });
    expect(termHits(S("先存起来再发（离线队列、补发）"), G).map((h) => h.explained)).toEqual([true, true]);
    expect(termHits(S("加标记（它们会写记录，不能简单补发）"), G)[0]).toMatchObject({ word: "补发", explained: false });
  });
  it("没解释的只在第一次出现处报一次，提示写明人话示例", async () => {
    const l = await lintIntent({ readiness: "ready", reason: "x", statements: S("离线队列满了", "补发失败", "离线队列又满了") }, { glossary: G });
    expect(l.problems.map((p) => [p.i, p.word])).toEqual([[0, "离线队列"], [1, "补发"]]);
    expect(l.problems[0]!.detail).toContain("连不上时先存在本机的调用清单（离线队列）");
    const ok = await lintIntent({ readiness: "ready", reason: "x", statements: S("先存在本机（离线队列）", "离线队列满了") }, { glossary: G });
    expect(ok.ok).toBe(true);
  });
});

describe("K-25 回归样本", () => {
  const repo = repoOf({
    "packages/server/src/adapters/git-local-cli.ts": 260,
    "packages/cli/src/commands/call.ts": 240,
    "packages/cli/src/queue.ts": 120,
    "packages/core/src/modules/system/index.ts": 24,
    "packages/core/src/modules/gate/index.ts": 97,
    "packages/core/src/modules/evidence/index.ts": 128,
    "packages/core/src/modules/runner/index.ts": 145,
  });

  it("改前：7 处出处定位不了、6 个术语没人话（逐条列出）", async () => {
    const l = await lintIntent(normalizeIntent(K25), { glossary: GIX_GLOSSARY, repo });
    expect(l.problems.filter((p) => p.kind === "source").map((p) => [p.at, p.ref, p.code])).toEqual([
      ["现在 第 1 条", ":108", "format"],
      ["现在 第 3 条", "packages/cli/src/commands/call.ts", "noline"],
      ["现在 第 3 条", "cli/src/queue.ts", "noline"],
      ["现在 第 4 条", "core/src/modules/system/index.ts（ping）", "noline"],
      ["现在 第 4 条", "gate/", "dir"],
      ["现在 第 4 条", "evidence/", "dir"],
      ["现在 第 4 条", "runner/ 的 index.ts", "dir"],
    ]);
    expect(l.problems.filter((p) => p.kind === "term").map((p) => [p.at, p.word]).sort()).toEqual(
      [["现在 第 1 条", "八进制编码"], ["现在 第 1 条", "路径转义"], ["现在 第 3 条", "标只读"], ["现在 第 3 条", "离线队列"], ["现在 第 3 条", "补发"], ["大致怎么做 第 1 条", "入队"]].sort(),
    );
  });

  it("改后（新写法）：核对全过", async () => {
    const l = await lintIntent(K25_NEW, { glossary: GIX_GLOSSARY, repo });
    expect(l.problems).toEqual([]);
  });
});

/* ───────── 走工具：intake_draft / plan_submit / card_get / task_get ───────── */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("intent_quality");
  await seedProject(env);
  await seedProject(env, "gix");
});
afterAll(() => env.cleanup());

const lead = async (text: string, project = "gix") => (await call(env, "lead_record", { project, kind: "defect", text, source_type: "conversation" }, agent("U"))).data.code as string;

describe("提交时核对", () => {
  it("agent 缺理由：intake_draft 和 plan_submit 都硬拒，hint 指明哪一条", async () => {
    const bad = { readiness: "ready", reason: "x", statements: [{ part: "goal", text: "不入队", source: { kind: "agent" } }] };
    const r = await raw(env, "intake_draft", { ...intakeBase, project: "gix", kind: "defect", title: "x", leads: [await lead("a")], intent: bad }, agent("U"));
    expect(r).toMatchObject({ ok: false, code: "bad_input" });
    expect((r as { hint: string }).hint).toContain("做完 第 1 条「不入队」");
    seedIssue(env, 31);
    await call(env, "task_open", { task: "h5player#31" });
    expect(await raw(env, "plan_submit", { task: "h5player#31", phase: "start", intent: bad })).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("intake_draft：项目 gix 用 GIX 词表；出处 / 术语问题只提示，存在卡上；card_get 按新类别给", async () => {
    const d = (await call(env, "intake_draft", { ...intakeBase, project: "gix", kind: "defect", title: "K-25 重放", leads: [await lead("K-25 重放")], intent: K25 }, agent("U"))).data;
    expect(d.card).toMatch(/^K-/);
    expect(d.intent_lint).toMatchObject({ ok: false, repo_checked: false });
    expect(d.intent_lint.problems.filter((p: { kind: string }) => p.kind === "term")).toHaveLength(6);
    expect(d.intent_hint).toContain("7 处代码出处定位不了");
    expect(d.intent_hint).toContain("项目没登记本机仓库，只核了写法");
    const c = (await call(env, "card_get", { project: "gix", card: d.card }, HUMAN)).data;
    expect(c.intake.intent).toMatchObject({ inferred: 8, unlocated: 3, agent: 1 });
    expect(c.intake.intent.statements[7].source).toMatchObject({ kind: "agent", why: expect.stringMatching(/^这三个调用/) });
    expect(c.intake.intent.lint.problems).toHaveLength(13);
    // 确认后成为开始档案：类别、理由、核对结果都带过去；人确认过的推断改成「人确认」（P1 修掉确认后来历不变），定位不了的代码出处仍算待补到行
    await call(env, "card_decide", { project: "gix", card: d.card, decision: "confirm", via: "cli" }, HUMAN);
    const tasks = (await call(env, "task_list", { project: "gix" }, HUMAN)).data.tasks as Array<{ ref: string }>;
    const t = (await call(env, "task_get", { task: tasks[0]!.ref, detail: "full" }, HUMAN)).data;
    expect(t.intent).toMatchObject({ inferred: 3, unlocated: 3, agent: 1, lint: { ok: false } });
    expect(t.start_contract).toMatchObject({ status: "confirmed", card: d.card });
    expect(t.start_contract.items.filter((x: { origin: string }) => x.origin === "ai")).toHaveLength(1);
    expect(t.start_contract.items.filter((x: { origin: string }) => x.origin === "agent")).toHaveLength(0);
    expect(t.intent.statements.find((s: { source: { kind: string } }) => s.source.kind === "agent").source.why).toMatch(/^这三个调用/);
  });

  it("plan_submit phase=start：新写法核对全过；有仓库时核到主干；旧库里的旧写法读出来是 agent", async () => {
    seedIssue(env, 32);
    await call(env, "task_open", { task: "h5player#32" });
    const a = (await call(env, "plan_submit", { task: "h5player#32", phase: "start", intent: { ...K25_NEW, statements: K25_NEW.statements.filter((s) => s.source.kind !== "code") } })).data;
    expect(a.intent_lint).toMatchObject({ ok: true, problems: [] });
    expect(a.hint).toBeNull();
    // 直接往库里写一版旧写法（模拟 IQ 之前的开始档案）
    await env.db.query(
      `insert into plan_doc(task_id, version, phase, intent, checks_baseline, body, impact_paths, rejected, ask_codes, created_by, created_at)
       select id, 9, 'start', $1, '[]', 'x', '{}', '[]', '{}', 'agent:x', now() from task where issue_iid = 32`,
      [JSON.stringify(K25)],
    );
    const t = (await call(env, "task_get", { task: "h5player#32", detail: "full" }, HUMAN)).data;
    expect(t.intent.version).toBe(9);
    expect(t.intent.lint).toBeNull();
    expect(t.intent).toMatchObject({ agent: 1, unlocated: 3, inferred: 8 });
    const s = (await call(env, "task_get", { task: "h5player#32", detail: "summary" }, HUMAN)).data;
    expect(s.intent).toMatchObject({ inferred: 8, agent: 1 });
  });

  it("有本机仓库：路径不完整的出处给出主干上的完整路径", async () => {
    const REPO = "/repo/h5";
    const SHA = "b".repeat(40);
    await call(env, "project_register", { key: "h5player", gitlab_path: "web/h5player", local_repo_path: REPO }, HUMAN);
    const g = env.deps.ports.gitLocal as unknown as { repo(p: string): { refs: Map<string, string>; files: Map<string, string> } };
    g.repo(REPO).refs.set("main", SHA);
    g.repo(REPO).files.set(`${SHA}:src/fhls/background.ts`, "a\nb\nc\n");
    seedIssue(env, 33);
    await call(env, "task_open", { task: "h5player#33" });
    const intent = { readiness: "ready", reason: "x", statements: [{ part: "now", text: "切后台黑屏", source: { kind: "code", ref: "fhls/background.ts:2；src/fhls/background.ts:9" } }] };
    const r = (await call(env, "plan_submit", { task: "h5player#33", phase: "start", intent })).data;
    expect(r.intent_lint.repo_checked).toBe(true);
    expect(r.intent_lint.problems.map((p: { code: string }) => p.code)).toEqual(["partial", "range"]);
    expect(r.hint).toMatch(/判断为 ready，但有 1 条陈述来源是 inferred（推断，其中 1 条是代码出处定位不了/);
    expect(r.hint).toContain("写成 src/fhls/background.ts:2");
  });
});
