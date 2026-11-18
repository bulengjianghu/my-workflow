import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedProject } from "../w1/helpers.ts";

/** gix#10011 C3：立项时列出同主题的其他待立项线索供攒批 */

let env: TestEnv;
let a: string, b: string, c: string, d: string;
beforeAll(async () => {
  env = await createTestEnv("entry_batch");
  await seedProject(env);
  const rec = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "conversation" }, HUMAN)).data.code as string;
  a = await rec("首帧统计口径从点击播放开始算");
  b = await rec("首帧统计口径改成从点击播放算起，看板也要跟着改");
  c = await rec("设置页的语言切换按钮颜色不对");
  d = await rec("src/stats/firstframe.ts 里的计时起点写死了");
});
afterAll(() => env.cleanup());

describe("攒批候选", () => {
  it("同主题的待立项线索列为攒批候选", async () => {
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "首帧统计口径统一", summary: "首帧统计口径统一从点击播放算", leads: [a], paths: ["src/stats/**"] }, agent("U"));
    const codes = r.data.batch_candidates.map((x: { code: string }) => x.code);
    expect(codes).toContain(b);
    expect(codes).toContain(d); // 提到同一块代码
    expect(r.next.text).toContain(b);
    const pl = (await env.db.query("select payload from card where code = $1", [r.data.card])).rows[0].payload;
    expect(pl.batch_candidates.map((x: { code: string }) => x.code)).toContain(b);
  });

  it("不相关的线索不列", async () => {
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "设置页语言按钮颜色", summary: "语言切换按钮颜色", leads: [c] }, agent("U"));
    const codes = r.data.batch_candidates.map((x: { code: string }) => x.code);
    expect(codes).not.toContain(b);
    // a 已在别的待定立项卡里，不列
    expect(codes).not.toContain(a);
  });
});
