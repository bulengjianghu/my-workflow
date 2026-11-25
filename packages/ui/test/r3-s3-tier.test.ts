import { describe, expect, it } from "vitest";
import { card48, loadSG } from "./r3-helpers.ts";

/**
 * 第三轮 S3（89 号原型 ③ 小档立项卡、④ 放行门提示）：小档卡标「小档」+ GIX 判的理由，「不做」直接列在拍板区，
 * 决定多一个「改成标准档」（退回给智能体按标准档重写，带 tier: standard，人不用写理由）；旧卡没有档照原样。
 */
const smallTier = { level: "small", reasons: ["不改结构", "预计改 10 个文件，其中 8 个只改 import 路径或注释（不计）", "没有难撤回动作"], files: { total: 10, trivial: 8, counted: 2 }, by_human: null, text: "小档 · GIX 判：不改结构 · 预计改 10 个文件，其中 8 个只改 import 路径或注释（不计） · 没有难撤回动作" };
const smallCard = () =>
  card48({ questions: [] }, {
    tier: smallTier,
    cost: { size: "半天", hard: [], hard_auto: [], hard_arch: [] },
    items: [
      { id: "s1", part: "now", text: "ports 引用了 modules 下的约定文件", source: { kind: "lead", ref: "L-81" } },
      { id: "s2", part: "out", text: "不动其余 3 条已知违规", source: { kind: "lead", ref: "L-81" } },
    ],
  });

describe("S3 小档卡", () => {
  it("标题下：小档 + GIX 判的理由、要你定 0 件；不做直接列出；决定里有「改成标准档」", () => {
    const calls: unknown[] = [];
    const G = loadSG({ api: (t: string, b: unknown) => (calls.push([t, b]), Promise.resolve({ ok: true, next: { text: "ok" } })) });
    const h = G.sgCardHTML({ t: null }, smallCard(), "start");
    expect(h).toContain("K-48 · 小档 · 要你定 0 件 · 半天");
    expect(h).toContain('<span class="pill k">小档</span> GIX 判：不改结构 · 预计改 10 个文件，其中 8 个只改 import 路径或注释（不计） · 没有难撤回动作');
    expect(h).toContain('<b>不做：</b>不动其余 3 条已知违规 <span class="sg-src">线索 · L-81</span>');
    // 走查补丁：标题下已写「要你定 0 件」，下面有验收组时不再出「要你定的 · 0 件」那一组
    expect(h).not.toContain("要你定的 · 0 件");
    expect(h).not.toContain("有出处的 2 条"); // 不做那条不再收进折叠
    expect(h).toContain('value="std" > 改成标准档');
  });
  it("点「改成标准档」→ card_decide revise + tier: standard，理由预填", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const c = smallCard();
    const G = loadSG({
      api: (t: string, b: Record<string, unknown>) => (calls.push([t, b]), Promise.resolve({ ok: true, next: { text: "ok" }, data: {} })),
      S: { offline: false, polDone: {}, startCards: [{ ...c, project: "gix" }], pol: {} },
      toast() {}, render() {}, reload: () => Promise.resolve(), go() {}, lvRefKey: () => null,
    });
    const st = G.sgSt(c);
    st.dec = "std";
    expect(G.sgBtn(c, st, "start")).toEqual({ label: "改成标准档", ok: true });
    await G.sgSubmit("K-48");
    const dec = calls.find((x) => x[0] === "card_decide")![1];
    expect(dec).toMatchObject({ card: "K-48", decision: "revise", tier: "standard" });
    expect(String(dec.reason)).toMatch(/^【改成标准档】/);
  });
  it("标准档卡：标题写「标准档」，没有改档选项；旧卡没有档照原样", () => {
    const G = loadSG();
    const std = G.sgCardHTML({ t: null }, card48({}, { tier: { level: "standard", reasons: ["会动难撤回的：数据库表"], files: null, by_human: null, text: "标准档：…" } }), "start");
    expect(std).toContain("K-48 · 标准档 · 要你定 1 件");
    expect(std).not.toContain('value="std"');
    const old = G.sgCardHTML({ t: null }, card48(), "start");
    expect(old).toContain("K-48 · 要你定 1 件");
  });
});
