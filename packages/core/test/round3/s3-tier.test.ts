import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { tierOf } from "../../src/modules/plan/tier.ts";
import { tierOverrun } from "../../src/modules/task/view.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/**
 * 第三轮 S3（89 号 §2 S3，裁决 D2）：GIX 按草稿自动判小档 / 标准档；人可在卡上「改成标准档」；放行门小档超出只提示。
 */
let env: TestEnv;
const A = agent("s3");
beforeAll(async () => {
  env = await createTestEnv("round3_s3");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true }, A)).data.code as string;
const small = (l: string, cost: Record<string, unknown> = { size: "半天", hard: [] }) => ({
  statements: [
    { part: "now", text: "ports 里引用了 modules 下的约定文件", source: { kind: "lead", ref: l } },
    { part: "out", text: "不动其余 3 条已知违规", source: { kind: "lead", ref: l } },
  ],
  readiness: "needs_alignment",
  reason: "小改动，验收给人看一眼",
  cost,
});

describe("tierOf：三条判据", () => {
  it("不改结构、≤ 5 个文件（只改 import 路径或注释的不计）、没有难撤回 → 小档", () => {
    expect(tierOf({ hard: [], paths: ["a.ts", "b.ts"] })).toMatchObject({ level: "small", files: { total: 2, trivial: 0, counted: 2 }, text: "小档 · GIX 判：不改结构 · 预计改 2 个文件 · 没有难撤回动作" });
    // 任务 A：10 个文件，8 个只改 import 路径 → 小档（D2 修订）
    expect(tierOf({ hard: [], paths: ["src/**"], files: { total: 10, trivial: 8 } })).toMatchObject({ level: "small", files: { counted: 2 }, reasons: ["不改结构", "预计改 10 个文件，其中 8 个只改 import 路径或注释（不计）", "没有难撤回动作"] });
  });
  it("任一条不满足 → 标准档，理由逐条写", () => {
    expect(tierOf({ hard: [], paths: ["a.ts"], structure: { modules: [{ id: "core.x", change: "add" }] } as never }).reasons).toEqual(["改结构（1 条结构约定）"]);
    expect(tierOf({ hard: ["数据库表"], paths: ["a.ts"] }).reasons).toEqual(["会动难撤回的：数据库表"]);
    expect(tierOf({ hard: [], hard_arch: ["跨层依赖"], paths: ["a.ts"] }).reasons).toEqual(["架构台判了结构上难撤回的：跨层依赖"]);
    expect(tierOf({ hard: [], paths: ["src/**"] }).reasons[0]).toMatch(/预计改几个文件说不清/);
    expect(tierOf({ hard: [], paths: ["1", "2", "3", "4", "5", "6"] }).reasons).toEqual(["预计改 6 个文件（超过 5 个）"]);
    // 只是落点（touch）不算改结构
    expect(tierOf({ hard: [], paths: ["a.ts"], structure: { modules: [{ id: "core.x", change: "touch" }] } as never }).level).toBe("small");
    expect(tierOf({ hard: [], paths: ["a.ts"], forcedBy: "K-9" })).toMatchObject({ level: "standard", by_human: "K-9", reasons: ["你在 K-9 上改成了标准档"] });
  });
});

describe("立项卡上的档", () => {
  it("小档：卡 payload.tier、返回 tier 和提示；标准档写理由", async () => {
    const l = await lead("S3 挪一个文件");
    const d = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "挪文件", leads: [l], paths: ["packages/core/src/ports/arch.ts", "packages/core/src/ports/desk-contract.ts"], intent: small(l, { size: "半天", hard: [], files: { total: 10, trivial: 8 } }) }, A);
    expect(d.data.tier).toEqual({ level: "small", reasons: ["不改结构", "预计改 10 个文件，其中 8 个只改 import 路径或注释（不计）", "没有难撤回动作"] });
    expect(d.next.text).toMatch(/GIX 判小档/);
    const g = (await call(env, "card_get", { card: d.data.card, detail: "full" }, HUMAN)).data;
    expect(g.start.tier).toMatchObject({ level: "small", by_human: null });
    const l2 = await lead("S3 改表");
    const d2 = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "改表", leads: [l2], paths: ["packages/core/migrations/9999_x.sql"], intent: small(l2) }, A);
    expect(d2.data.tier.level).toBe("standard");
    expect(d2.data.tier.reasons.join()).toMatch(/会动难撤回的/);
    expect(d2.next.text).toMatch(/GIX 判标准档/);
  });
  it("人点「改成标准档」（revise + tier）→ 智能体重写的新卡一律标准档，再重写也带着", async () => {
    const l = await lead("S3 人改成标准档");
    const k1 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "改档", leads: [l], paths: ["a.ts"], intent: small(l) }, A)).data.card;
    await call(env, "card_decide", { card: k1, decision: "revise", via: "ui", tier: "standard", reason: "【改成标准档】按标准档补全" }, HUMAN);
    const k2 = (await call(env, "intake_draft", { ...intakeBase, card: k1, kind: "requirement", title: "改档", leads: [l], paths: ["a.ts"], intent: small(l) }, A)).data;
    expect(k2.tier).toEqual({ level: "standard", reasons: [`你在 ${k1} 上改成了标准档`] });
    // 再退回一次（没再点改档），重写的卡仍是标准档
    await call(env, "card_decide", { card: k2.card, decision: "revise", via: "ui", reason: "再写清楚点" }, HUMAN);
    const k3 = (await call(env, "intake_draft", { ...intakeBase, card: k2.card, kind: "requirement", title: "改档", leads: [l], paths: ["a.ts"], intent: small(l) }, A)).data;
    expect(k3.tier.level).toBe("standard");
  });
  it("旧写法照收：不带 cost.files、不带 tier 的 card_decide 都不变", async () => {
    const l = await lead("S3 旧写法");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "旧写法", leads: [l], intent: small(l) }, A)).data.card;
    expect(await raw(env, "card_decide", { card: k, decision: "revise", via: "ui", reason: "改" }, HUMAN)).toMatchObject({ ok: true });
  });
});

describe("放行门：小档超出只提示", () => {
  const smallT = tierOf({ hard: [], paths: ["x"], files: { total: 10, trivial: 8 } });
  const b = (n: number, o: Record<string, unknown> = {}) => ({ areas: [{ n, test: false }, { n: 4, test: true }], structure: null, ...o });
  it("扣掉申报的只改 import 文件后还超 5 个 → 提示；测试不算", () => {
    expect(tierOverrun(smallT, "K-56", b(10))).toBeNull();
    expect(tierOverrun(smallT, "K-56", b(14))).toMatchObject({ files: 14, counted: 6, text: "按小档立项（K-56），实际改了 14 个文件（扣掉立项时说只改 import 路径或注释的 8 个，还有 6 个） · 只提示，不拦合入" });
  });
  it("出现结构变化 → 提示；标准档 / 没有档不提示", () => {
    expect(tierOverrun(smallT, "K-56", b(3, { planned_new_modules: { n: 1 } }))!.text).toMatch(/出现了结构变化/);
    expect(tierOverrun(tierOf({ hard: ["技能"], paths: ["a"] }), "K-1", b(30))).toBeNull();
    expect(tierOverrun(null, null, b(30))).toBeNull();
  });
});
