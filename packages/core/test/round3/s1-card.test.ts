import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { diffItems } from "../../src/modules/plan/contract.ts";
import { questionLengthLint } from "../../src/modules/intake/question-lint.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/**
 * 第三轮 S1（89 号 §2 S1）服务端部分：
 * - S1-d 重写差异：一对一配对（先按原文、再同一栏），旧卡人没看过 / 没拍过时新卡 rewrite.seen = false（界面不露差异）；card_seen 只许人、只记第一次；
 * - S1-a 拍板题长度：超长或缺 short 只提醒（question_lint + intent_hint），卡照出。
 */
let env: TestEnv;
const A = agent("s1");
beforeAll(async () => {
  env = await createTestEnv("round3_s1");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true }, A)).data.code as string;
const st = (l: string, extra: Array<{ part: string; text: string }> = []) => [
  { part: "now", text: "现在每次都重跑", source: { kind: "lead", ref: l } },
  { part: "goal", text: "没变就不重跑", source: { kind: "lead", ref: l } },
  ...extra.map((x) => ({ ...x, source: { kind: "inferred" } })),
];
const Q = {
  id: "q1",
  text: "一条检查的输入包含哪些文件？",
  situation: "复用的前提是这条检查相关的文件没变，圈窄了省得多但可能漏",
  options: [
    { id: "A", label: "建检查项时写明范围", short: "能省下大部分重跑；写窄了可能误开绿灯", effect: "审核后只改一处的提交不再重跑", pros: "省", cons: "可能漏", verify: "单测：改范围外文件 → 复用" },
    { id: "B", label: "整个仓库除文档", effect: "只有纯文档提交能复用", pros: "稳", cons: "省不下", verify: "单测：只改文档 → 复用" },
  ],
  suggestion: { option: "A", reason: "重跑主要发生在审核后修一处代码" },
  wrong_cost: "都能改回",
};

describe("S1-d 重写差异", () => {
  it("diffItems：中间删一条后面的号挪了不算改；同一栏里一对一配成「改了」，显示新卡的号", () => {
    const o = [
      { id: "s1", part: "now", text: "甲" },
      { id: "s2", part: "out", text: "乙" },
      { id: "s3", part: "done", text: "丙" },
      { id: "s4", part: "done", text: "丁" },
    ] as never[];
    const n = [
      { id: "s1", part: "now", text: "甲" },
      { id: "s2", part: "done", text: "丙" },
      { id: "s3", part: "done", text: "丁 2" },
      { id: "s4", part: "how", text: "戊" },
    ] as never[];
    expect(diffItems(o, n)).toEqual({
      removed: [{ id: "s2", part: "out", text: "乙" }],
      added: [{ id: "s4", part: "how", text: "戊" }],
      changed: [{ id: "s3", was_id: "s4", part: "done", from: "丁", to: "丁 2" }],
      same: 2,
    });
  });

  it("旧卡人没打开过、没拍过：新卡 rewrite.seen = false；人打开过（card_seen）或退回过：seen = true", async () => {
    const l = await lead("S1 重写：没看过");
    const k1 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "重写一", leads: [l], intent: { statements: st(l), readiness: "ready", reason: "清楚" } }, A)).data.card;
    const k2 = (await call(env, "intake_draft", { ...intakeBase, card: k1, kind: "requirement", title: "重写一", leads: [l], intent: { statements: st(l, [{ part: "out", text: "不做别的" }]), readiness: "ready", reason: "清楚" } }, A)).data.card;
    expect((await call(env, "card_get", { card: k2, detail: "full" }, HUMAN)).data.start.rewrite).toMatchObject({ of: k1, seen: false, added: [{ id: "s3" }] });
    // 智能体不能报「人看过」
    expect(await raw(env, "card_seen", { card: k2 }, A)).toMatchObject({ ok: false, code: "forbidden" });
    expect((await call(env, "card_seen", { card: k2 }, HUMAN)).data).toEqual({ card: k2, marked: true });
    expect((await call(env, "card_seen", { card: k2 }, HUMAN)).data).toEqual({ card: k2, marked: false }); // 只记第一次
    const k3 = (await call(env, "intake_draft", { ...intakeBase, card: k2, kind: "requirement", title: "重写一", leads: [l], intent: { statements: st(l, [{ part: "out", text: "不做别的 2" }]), readiness: "ready", reason: "清楚" } }, A)).data.card;
    expect((await call(env, "card_get", { card: k3, detail: "full" }, HUMAN)).data.start.rewrite).toMatchObject({ of: k2, seen: true, changed: [{ id: "s3", from: "不做别的", to: "不做别的 2" }] });
  });
});

describe("S1-a 拍板题长度只提醒", () => {
  it("questionLengthLint：题干超长、缺 short、建议理由超长各报一处", () => {
    expect(questionLengthLint([Q as never])).toEqual(["q1.B 缺 short（一行写选它会怎样，≤ 40 字；卡上只显示这一行）"]);
    const long = { ...Q, text: "一".repeat(41), suggestion: { option: "A", reason: "二".repeat(61) } };
    expect(questionLengthLint([long as never]).map((x) => x.split(" ")[0])).toEqual(["q1", "q1.B", "q1"]);
  });
  it("intake_draft：卡照出，返回 question_lint 并在提示里说一句；都合规时不出这个键", async () => {
    const l = await lead("S1 拍板题长度");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "拍板题", leads: [l], questions: [Q], intent: { statements: st(l), readiness: "needs_alignment", reason: "要定范围" } }, A);
    expect(d.data.card).toMatch(/^K-/);
    expect(d.data.question_lint).toEqual(["q1.B 缺 short（一行写选它会怎样，≤ 40 字；卡上只显示这一行）"]);
    expect(d.data.intent_hint).toMatch(/拍板题超长 1 处/);
    const ok = { ...Q, options: Q.options.map((o) => ({ ...o, short: o.short ?? "不会误开绿灯；几乎省不下" })) };
    const l2 = await lead("S1 拍板题长度 2");
    const d2 = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "拍板题 2", leads: [l2], questions: [ok], intent: { statements: st(l2), readiness: "needs_alignment", reason: "要定范围" } }, A);
    expect(d2.data).not.toHaveProperty("question_lint");
  });
});
