import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10014 C4：开工约定的状态和条文来历说法一致。
 * 人确认后智能体又交一版内容相同的开始档案（照抄重交、只补了图或三句人话），约定仍是「你确认过的」；
 * 改了条文，状态如实写「你没确认过」，但只点名改了的那几条（其余仍是「你确认过的」），确认过却不见了的单列。
 */

let env: TestEnv;
const A = agent("sess-c4");
const contract = async (ref: string) => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data.start_contract;

const intent = {
  line: "交叉审核认不出执行者时，改用领任务时记下的执行端来判断",
  statements: [
    { part: "now", text: "交叉审核不带审核者时，认不出执行者就报错", source: { kind: "code", ref: "packages/core/src/modules/review/run.ts:79-90" } },
    { part: "goal", text: "执行记录还没报上来时也能判出执行者", source: { kind: "inferred" } },
    { part: "done", text: "Claude Code 会话没执行记录时自动拉起 codex 审核", source: { kind: "inferred" } },
    { part: "how", text: "改用领任务时记下的执行端", source: { kind: "agent", why: "领任务一定先于审核" } },
  ],
  readiness: "needs_alignment",
  reason: "验收是推断",
};

/** 确认后那一版的条文原样照抄（智能体重交时就是这么写的） */
const resubmit = async (ref: string, change?: (ss: typeof intent.statements) => typeof intent.statements) => {
  const c = await contract(ref);
  let ss = c.items.map((x: { part: string; text: string; source: unknown }) => ({ part: x.part, text: x.text, source: x.source }));
  if (change) ss = change(ss);
  return call(env, "plan_submit", { task: ref, phase: "start", intent: { ...intent, statements: ss, readiness: "ready", reason: "人在开始门确认过，照抄重交" } }, A);
};

beforeAll(async () => {
  env = await createTestEnv("start_c4");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("确认后再交开始档案", () => {
  it("确认后交内容相同的一版：状态仍 confirmed（你确认过的），条文来历仍是 you / ai", async () => {
    seedIssue(env, 801, { title: "审核认不出执行者" });
    await call(env, "task_open", { task: "#801" });
    const card = (await call(env, "plan_submit", { task: "#801", phase: "start", intent }, A)).data.start_card;
    await call(env, "card_decide", { card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await contract("h5player#801")).toMatchObject({ status: "confirmed", status_label: "你确认过的" });

    const s = await resubmit("h5player#801");
    expect(s.data.start_card).toBeNull();
    const c = await contract("h5player#801");
    expect(c).toMatchObject({ status: "confirmed", status_label: "你确认过的", card, changed_after_confirm: null });
    expect(c.items.map((x: { origin: string }) => x.origin)).toEqual(["you", "you", "you", "ai"]);
  });

  it("确认后改了一条：其余仍是「你确认过的」，改的那条单独标出；确认过却不见了的单列", async () => {
    seedIssue(env, 802, { title: "审核认不出执行者 2" });
    await call(env, "task_open", { task: "#802" });
    const card = (await call(env, "plan_submit", { task: "#802", phase: "start", intent }, A)).data.start_card;
    await call(env, "card_decide", { card, decision: "confirm", via: "cli" }, HUMAN);

    await resubmit("h5player#802", (ss) =>
      ss.map((x) => (x.part === "done" ? { ...x, text: "Claude Code 会话没执行记录时自动拉起 codex 审核 ×3" } : x)).filter((x) => x.part !== "now"),
    );
    const c = await contract("h5player#802");
    expect(c.status).toBe("unreviewed");
    expect(c.status_label).toBe("你确认过的条文里，确认后智能体改了 2 条（这几条你没确认过）");
    const done = c.items.find((x: { part: string }) => x.part === "done");
    expect(done).toMatchObject({ origin: "agent", changed: true, was: intent.statements[2]!.text });
    expect(c.items.find((x: { part: string }) => x.part === "goal")).toMatchObject({ origin: "you" });
    expect(c.items.find((x: { part: string }) => x.part === "goal").changed).toBeUndefined();
    expect(c.changed_after_confirm).toEqual({ changed: [done.id], removed: [{ part: "now", text: intent.statements[0]!.text }], was: { [done.id]: intent.statements[2]!.text } });
  });
});
