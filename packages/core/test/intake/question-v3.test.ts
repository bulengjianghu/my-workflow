import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { bareTools, lintQuestions } from "../../src/modules/intake/question-lint.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/** 立项卡 v3：范围题固定结构（情境 / 每个选项会怎样·好处·代价 / 选错的代价 / 对比图），核对缺字段，旧卡照旧 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("intake_q3");
  await seedProject(env);
});
afterAll(() => env.cleanup());

const Q3 = {
  id: "q1",
  text: "立项卡等你超过半天没处理，要不要提醒你？",
  situation: "现在立项卡只在「等你」里排着，不推送；你一忙就可能两三天没看到，线索一直挂着。提醒会打断你，不提醒会拖慢立项，这是你的工作习惯问题。",
  options: [
    { id: "push", label: "超过 4 小时在群里 @你 一次", effect: "10:00 出卡 → 14:00 群里 @你 →（还没看）不再追", pros: "卡不会被忘，立项最多拖半天", cons: "每天可能多 1–3 条打断", verify: "立项卡出卡 4 小时没人处理，群里收到 1 条 @" },
    { id: "quiet", label: "不推送，只在「等你」里标红置顶", effect: "10:00 出卡 → 一直在「等你」第一条、标红，你打开 GIX 才看到", pros: "不打断你", cons: "你两天不开 GIX，卡就等两天", verify: "立项卡出卡后「等你」第一条标红置顶，群里没有消息" },
  ],
  suggestion: { option: "quiet", reason: "你每天都会开 GIX 看合入，标红置顶已够；先不打断，嫌慢再改" },
  wrong_cost: "不严重：随时在设置里改，改了下一张卡就生效，不影响已立项的任务",
  compare_html: '<!doctype html><svg viewBox="0 0 10 10"></svg><script>parent.postMessage({type:"gix-height",h:100},"*")</script>',
};

describe("范围题核对（纯函数）", () => {
  it("新结构齐全：不报问题", () => {
    expect(lintQuestions([Q3])).toEqual([]);
  });
  it("K-17 原 q1：题干只有工具名、没情境、选项只写机制、没写选错代价 → 逐条报出", () => {
    const k17 = {
      id: "q1",
      text: "断线时 gate_check（判门）、evidence_fetch（取证）、check_run（本机跑检查）怎么处理？",
      options: [{ id: "fail", label: "不入队，直接报「GIX 不通，稍后重试」" }, { id: "queue", label: "照旧入队，恢复后自动补发" }],
      suggestion: { option: "fail", reason: "补发可能判的是旧提交" },
    };
    const ps = lintQuestions([k17]);
    const fields = ps.map((p) => p.field);
    expect(fields).toContain("situation");
    expect(fields).toContain("text"); // 工具名不在括号里
    expect(fields).toContain("options[fail]");
    expect(fields).toContain("options[queue]");
    expect(fields).toContain("wrong_cost");
    expect(ps.find((p) => p.field === "text")!.detail).toContain("gate_check");
  });
  it("情境只有工具名（括号外没几个汉字）→ 报「没有人话」；工具名在括号里允许", () => {
    expect(lintQuestions([{ ...Q3, situation: "gate_check / evidence_fetch 断线" }]).map((p) => p.detail).join()).toMatch(/没有人话|工具名/);
    expect(bareTools("断线时判门（gate_check）和取证（evidence_fetch）")).toEqual([]);
    expect(bareTools("断线时 gate_check 怎么办")).toEqual(["gate_check"]);
  });
  it("只有建议项写了后果也不行：每个选项都要写", () => {
    const q = { ...Q3, options: [Q3.options[0]!, { id: "quiet", label: "不推送" }] };
    expect(lintQuestions([q])).toEqual([expect.objectContaining({ field: "options[quiet]" })]);
  });
});

describe("intake_draft 带新结构范围题", () => {
  it("能存能取：card_get 原样返回 situation / effect / pros / cons / wrong_cost / compare_html", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "立项卡没人看就一直挂着", source_type: "conversation" }, agent("U"))).data.code;
    const card = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "等你里久未处理的立项卡提醒", leads: [l], questions: [Q3] }, agent("U"))).data.card as string;
    const got = (await call(env, "card_get", { card }, HUMAN)).data;
    expect(got.questions[0]).toEqual(Q3);
    // 对比图存在卡上（界面经 /explain/<项目>/intake/<K-n>/<题号> 取）
    const r = await env.db.query("select questions->0->>'compare_html' as h from card where code = $1", [card]);
    expect(r.rows[0].h).toBe(Q3.compare_html);
    // 回答照旧按选项 id
    const done = await call(env, "card_decide", { card, decision: "confirm", answers: { q1: "quiet" }, via: "cli" }, HUMAN);
    expect(done.data.task).toMatch(/^h5player#\d+$/);
    // P1：选定方向的「怎么验」进开工约定（你确认过的）和检查项基线
    const v = (await call(env, "task_get", { task: done.data.task, detail: "full" }, HUMAN)).data;
    const dir = v.start_contract.items.find((x: { id: string }) => x.id === "dir:q1");
    expect(dir).toMatchObject({ part: "done", origin: "you", text: Q3.options[1]!.verify, check: expect.stringMatching(/^C\d+$/) });
    expect(v.start_contract.direction).toEqual([expect.objectContaining({ q: "q1", option: "quiet", verify: Q3.options[1]!.verify, check: dir.check })]);
    expect(v.checks_diff.added).toEqual([]);
    expect(v.intent.statements.at(-1)).toMatchObject({ part: "done", text: Q3.options[1]!.verify });
  });
  it("缺字段的范围题 → bad_input，hint 写清缺什么、怎么补，不出卡", async () => {
    const l = (await call(env, "lead_record", { kind: "defect", text: "断线时 ping 被放进离线队列", source_type: "during_work" }, agent("U"))).data.code;
    const before = (await env.db.query("select count(*)::int as n from card")).rows[0].n;
    const e = await raw(env, "intake_draft", {
      ...intakeBase, kind: "defect", title: "断线时 ping 入队", leads: [l],
      questions: [{ id: "q1", text: "断线时 gate_check 怎么处理？", options: [{ id: "a", label: "不入队" }, { id: "b", label: "入队" }], suggestion: { option: "a", reason: "会判旧提交" } }],
    }, agent("U"));
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    const hint = (e as { hint: string }).hint;
    expect(hint).toContain("q1.situation");
    expect(hint).toContain("q1.wrong_cost");
    expect(hint).toContain("options[a]");
    expect(hint).toContain("gate_check");
    expect(hint).toContain("智能体定");
    expect((await env.db.query("select count(*)::int as n from card")).rows[0].n).toBe(before);
    // 不带范围题照常出卡
    const ok = await call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "断线时 ping 入队", leads: [l] }, agent("U"));
    expect(ok.data.card).toMatch(/^K-\d+$/);
  });
  it("旧格式范围题（存量卡，没有新字段）照旧可读、可答", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "旧卡样本", source_type: "conversation" }, agent("U"))).data.code;
    const card = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "旧卡", leads: [l] }, agent("U"))).data.card as string;
    const old = [{ id: "q1", text: "Android 要不要一起查？", options: [{ id: "no", label: "不，另立" }, { id: "yes", label: "一起查" }], suggestion: { option: "no", reason: "范围小" } }];
    await env.db.query("update card set questions = $2::jsonb where code = $1", [card, JSON.stringify(old)]);
    const got = (await call(env, "card_get", { card }, HUMAN)).data;
    expect(got.questions).toEqual(old);
    const done = await call(env, "card_decide", { card, decision: "confirm", answers: { q1: "no" }, via: "cli" }, HUMAN);
    expect(done.data.task).toMatch(/^h5player#\d+$/);
  });
});
