import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10017（L-49 两层信息模型、L-44、L-56）服务端一半；界面一半在 packages/ui/test/two-layer.test.ts：
 * - 条文可带「要点」（gist），三句人话可带「逐项列表」（each：现在 → 改后）和指回编号（refs：条文 s3 / 检查项 C2）；
 * - 这些一路带到开始门卡、立项卡、开工约定（确认后、撤销重开后都在）；
 * - GIX 只核指回的编号在不在：对不上在返回的 upper_lint / hint 里提示，档案照样存下；不写这些的旧写法照旧。
 */

let env: TestEnv;
const A = agent("sess-two");
const plain = {
  problem: "门上有 3 处会让你误判或白点一下",
  impact: "你可能同意了没看过的事、漏掉该你做的事",
  change: "每处都改成看到的就是实际的，逐处见下面",
  refs: { problem: ["s1"], change: ["条文 3", "C1"] },
  each: [
    { what: "确认 / 退回", now: "右栏列全部条文", after: "只列这次会变的", refs: ["s3"] },
    { what: "混批立项", now: "一张卡混着已有 issue 的线索", after: "已有 issue 的直接建任务", refs: ["C1"] },
  ],
};
const intent = (o: Record<string, unknown> = {}) => ({
  line: "门上写给人的话分两层",
  plain,
  statements: [
    { part: "now", text: "确认时右栏列出全部 25 条条文，你要自己找哪条变了", source: { kind: "code", ref: "packages/ui/src/12-start-gate.js:122-130" } },
    { part: "goal", text: "确认 / 退回时右栏只列这次确认会改变的条文和方向", source: { kind: "inferred" }, gist: "右栏只列会变的" },
    { part: "done", text: "C1：确认清单只列变化（自动测试）", source: { kind: "inferred" }, gist: "右栏只列变化" },
  ],
  readiness: "needs_alignment",
  reason: "验收是推断",
  no_explain: "演示数据",
  ...o,
});
const card = async (code: string) => (await call(env, "card_get", { card: code }, HUMAN)).data;
const contract = async (ref: string) => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data.start_contract;

beforeAll(async () => {
  env = await createTestEnv("two_layer");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("上层的可选位置一路带到卡和约定", () => {
  it("开始门卡带着要点、逐项和指回编号，确认后开工约定也带着", async () => {
    seedIssue(env, 951, { title: "两层" });
    await call(env, "task_open", { task: "#951" });
    await call(env, "checks_upsert", { task: "#951", checks: [{ name: "右栏只列变化", category: "unit", criteria: { text: "只列变化" } }] }, A);
    const s = await call(env, "plan_submit", { task: "#951", phase: "start", intent: intent() }, A);
    // 编号都对得上：没有提示
    expect(s.data.upper_lint).toEqual({ ok: true, problems: [] });
    expect(String(s.data.hint ?? "")).not.toMatch(/指回/);
    const c = await card(s.data.start_card);
    expect(c.start.plain).toEqual(plain);
    expect(c.start.items.map((x: { id: string; gist?: string }) => [x.id, x.gist ?? null])).toEqual([["s1", null], ["s2", "右栏只列会变的"], ["s3", "右栏只列变化"]]);

    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const k = await contract("h5player#951");
    expect(k.status).toBe("confirmed");
    expect(k.plain).toEqual(plain);
    expect(k.items.find((x: { id: string }) => x.id === "s2")).toMatchObject({ gist: "右栏只列会变的", origin: "you" });

    // 撤销确认后重开的卡：要点和逐项还在
    const r = await call(env, "start_revoke", { task: "h5player#951", via: "cli" }, HUMAN);
    const c2 = await card(r.data.card);
    expect(c2.start.plain).toEqual(plain);
    expect(c2.start.items.find((x: { text: string }) => x.text.startsWith("C1："))).toMatchObject({ gist: "右栏只列变化" });
  });

  it("人改写过的条文不带原来的要点", async () => {
    seedIssue(env, 952, { title: "改写" });
    await call(env, "task_open", { task: "#952" });
    const s = await call(env, "plan_submit", { task: "#952", phase: "start", intent: intent() }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", revisions: [{ id: "s2", mode: "rep", text: "右栏只列变化，删掉的划掉" }], via: "cli" }, HUMAN);
    const k = await contract("h5player#952");
    const s2 = k.items.find((x: { id: string }) => x.id === "s2");
    expect(s2.text).toBe("右栏只列变化，删掉的划掉");
    expect(s2.gist).toBeUndefined();
  });
});

describe("GIX 只核指回的编号在不在，对不上只提示", () => {
  it("指回不存在的编号：只提示，照样收下", async () => {
    seedIssue(env, 953, { title: "指错" });
    await call(env, "task_open", { task: "#953" });
    const bad = { ...plain, refs: { problem: ["s9"], change: ["C7", "第三条"] }, each: [{ now: "a", after: "b", refs: ["s2"] }] };
    const s = await call(env, "plan_submit", { task: "#953", phase: "start", intent: intent({ plain: bad }) }, A);
    expect(s.data.upper_lint.ok).toBe(false);
    expect(s.data.upper_lint.problems.map((p: { ref: string }) => p.ref)).toEqual(["s9", "C7", "第三条"]);
    expect(s.data.upper_lint.problems[0].detail).toMatch(/只有 3 条/);
    expect(s.data.upper_lint.problems[1].detail).toMatch(/没有这条检查项/);
    expect(s.data.hint).toMatch(/上层指回的编号有 3 处对不上（只提示，照样收下/);
    // 档案照样存下、卡照样出，编号原样保留（界面上对不上的不可点）
    const c = await card(s.data.start_card);
    expect(c.start.plain.refs).toEqual(bad.refs);
  });

  it("不写要点、逐项、编号的旧写法照旧：没有 upper_lint 问题", async () => {
    seedIssue(env, 954, { title: "旧写法" });
    await call(env, "task_open", { task: "#954" });
    const old = intent({ plain: { problem: "p", impact: "i", change: "c" }, statements: intent().statements.map(({ gist: _g, ...x }: Record<string, unknown>) => x) });
    const s = await call(env, "plan_submit", { task: "#954", phase: "start", intent: old }, A);
    expect(s.data.upper_lint).toEqual({ ok: true, problems: [] });
    const c = await card(s.data.start_card);
    expect(c.start.items.every((x: { gist?: string }) => x.gist === undefined)).toBe(true);
    expect(c.start.plain).toEqual({ problem: "p", impact: "i", change: "c" });
  });

  it("立项卡也带着要点和逐项，指错只提示", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "门上的话分两层", source_type: "conversation" })).data.code;
    const bad = { ...plain, refs: { change: ["s5", "C1"] } };
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "两层", leads: [l], intent: intent({ plain: bad }) }, A);
    // 立项时还没有检查项：C1 认「怎么算做到」里写过的「C1：」；s5 超出 3 条
    expect(r.data.upper_lint.problems.map((p: { ref: string }) => p.ref)).toEqual(["s5"]);
    expect(r.data.intent_hint).toMatch(/上层指回的编号有 1 处对不上/);
    const c = await card(r.data.card);
    expect(c.start.plain).toEqual(bad);
    expect(c.start.items.find((x: { id: string }) => x.id === "s2")).toMatchObject({ gist: "右栏只列会变的" });
  });
});

describe("审核 RV-a5d99be3：编号按真实的条文和检查项核", () => {
  it("开始档案的 C 编号按任务现有检查项核：有 C1 但没有条文以「C1：」开头也算对；没有 C1 时条文里写了「C1：」也提示", async () => {
    seedIssue(env, 955, { title: "C 编号" });
    await call(env, "task_open", { task: "#955" });
    await call(env, "checks_upsert", { task: "#955", checks: [{ name: "右栏只列变化", category: "unit", criteria: { text: "只列变化" } }] }, A);
    const ss = intent().statements.map((x: Record<string, unknown>) => (x.part === "done" ? { ...x, text: "确认清单只列变化（自动测试）" } : x));
    const ok = await call(env, "plan_submit", { task: "#955", phase: "start", intent: intent({ statements: ss, plain: { ...plain, refs: { change: ["C1"] }, each: [] } }) }, A);
    expect(ok.data.upper_lint).toEqual({ ok: true, problems: [] });
    // 卡上带着任务现有的检查项编号，界面按它判 C1 能不能点
    expect((await card(ok.data.start_card)).start.checks).toEqual(["C1"]);

    seedIssue(env, 956, { title: "C 编号 2" });
    await call(env, "task_open", { task: "#956" });
    const bad = await call(env, "plan_submit", { task: "#956", phase: "start", intent: intent({ plain: { ...plain, refs: { change: ["C1"] }, each: [] } }) }, A);
    expect(bad.data.upper_lint.problems.map((p: { ref: string }) => p.ref)).toEqual(["C1"]);
    expect((await card(bad.data.start_card)).start.checks).toEqual([]);
  });

  it("撤销后重开：删过条文再撤销，指回的 s 编号跟着条文走，指向被删的那条去掉", async () => {
    seedIssue(env, 957, { title: "撤销重开" });
    await call(env, "task_open", { task: "#957" });
    const p = { ...plain, refs: { problem: ["s1"], change: ["s2", "s3"] }, each: [{ now: "a", after: "b", refs: ["s3"] }] };
    const s = await call(env, "plan_submit", { task: "#957", phase: "start", intent: intent({ plain: p }) }, A);
    // 删掉 s1 再确认：约定里还是 s2、s3（编号不变）
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", revisions: [{ id: "s1", mode: "del" }], via: "cli" }, HUMAN);
    const k = await contract("h5player#957");
    expect(k.items.map((x: { id: string }) => x.id)).toEqual(["s2", "s3"]);
    // 约定页上编号指向约定显示的条文 id；指向被删的 s1 去掉
    expect(k.plain.refs).toEqual({ problem: [], change: ["s2", "s3"] });
    expect(k.plain.each[0].refs).toEqual(["s3"]);
    // 撤销后重开的卡按剩下的条文重新编号：原 s2 → s1、原 s3 → s2；指向被删的 s1 去掉
    const r = await call(env, "start_revoke", { task: "h5player#957", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    const ss = intent().statements as Array<{ text: string }>;
    expect(c.start.items.map((x: { id: string; text: string }) => [x.id, x.text])).toEqual([["s1", ss[1]!.text], ["s2", ss[2]!.text]]);
    expect(c.start.plain.refs).toEqual({ problem: [], change: ["s1", "s2"] });
    expect(c.start.plain.each[0].refs).toEqual(["s2"]);
  });

  it("立项时 C 编号只认「怎么算做到」里以「Cn：」开头的条文：正文里提到、非「怎么算做到」开头都不算", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "编号只认验收", source_type: "conversation" })).data.code;
    const ss = [
      { part: "goal", text: "C1：目标里写成这样也不算", source: { kind: "inferred" } },
      { part: "done", text: "验收里提到 C2：中间提到也不算", source: { kind: "inferred" } },
      { part: "done", text: "C3：确认清单只列变化", source: { kind: "inferred" } },
    ];
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "编号", leads: [l], intent: intent({ statements: ss, plain: { ...plain, refs: { change: ["C1", "C2", "C3"] }, each: [] } }) }, A);
    expect(r.data.upper_lint.problems.map((p: { ref: string }) => p.ref)).toEqual(["C1", "C2"]);
    expect((await card(r.data.card)).start.checks).toBeNull();
  });
});

describe("审核 RV-f98c4e8c：编号按条文位置一一对应，不按文字认", () => {
  const A0 = { part: "now", text: "A：开始门首屏先摆三句人话", source: { kind: "code", ref: "packages/ui/src/12-start-gate.js:181" } };
  const B0 = { part: "goal", text: "同一句话", source: { kind: "lead", ref: "L-49" } };
  const C0 = { part: "goal", text: "同一句话", source: { kind: "lead", ref: "L-56" } };
  it("同文不同出处的两条：删掉前面一条再撤销，指回 B 的编号仍指 B，不会跑到 C", async () => {
    seedIssue(env, 958, { title: "同文" });
    await call(env, "task_open", { task: "#958" });
    const p = { ...plain, refs: { change: ["s2"] }, each: [{ now: "a", after: "b", refs: ["s3"] }] };
    const s = await call(env, "plan_submit", { task: "#958", phase: "start", intent: intent({ statements: [A0, B0, C0], plain: p }) }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", revisions: [{ id: "s1", mode: "del" }], via: "cli" }, HUMAN);
    const k = await contract("h5player#958");
    expect(k.plain.refs.change).toEqual(["s2"]);
    expect(k.plain.each[0].refs).toEqual(["s3"]);
    const r = await call(env, "start_revoke", { task: "h5player#958", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.start.items.map((x: { id: string; source: { ref: string } }) => [x.id, x.source.ref])).toEqual([["s1", "L-49"], ["s2", "L-56"]]);
    expect(c.start.plain.refs.change).toEqual(["s1"]);
    expect(c.start.plain.each[0].refs).toEqual(["s2"]);
  });

  it("删条确认后照抄重交（编号是新档案的提交顺序）：约定页和撤销重开都指到同一条", async () => {
    seedIssue(env, 959, { title: "重交" });
    await call(env, "task_open", { task: "#959" });
    const Bx = { ...B0, text: "B：右栏只列会变的" }, Cx = { ...C0, text: "C：退回就地写意见" };
    const s = await call(env, "plan_submit", { task: "#959", phase: "start", intent: intent({ statements: [A0, Bx, Cx], plain: { ...plain, refs: {}, each: [] } }) }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", revisions: [{ id: "s1", mode: "del" }], via: "cli" }, HUMAN);
    // 约定：s2 = B、s3 = C；照抄重交 B、C 两条，三句人话里写 s2（按这次提交顺序 = C）
    await call(env, "plan_submit", { task: "#959", phase: "start", intent: intent({ statements: [Bx, Cx], readiness: "ready", reason: "照抄重交", plain: { ...plain, refs: { change: ["s2"] }, each: [] } }) }, A);
    const k = await contract("h5player#959");
    expect(k.status).toBe("confirmed");
    expect(k.items.map((x: { id: string; text: string }) => [x.id, x.text])).toEqual([["s2", Bx.text], ["s3", Cx.text]]);
    expect(k.plain.refs.change).toEqual(["s3"]);
    const r = await call(env, "start_revoke", { task: "h5player#959", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.start.items.find((x: { id: string }) => x.id === "s2").text).toBe(Cx.text);
    expect(c.start.plain.refs.change).toEqual(["s2"]);
  });
});

describe("审核 RV-c7c269c1：调序重交、授权加的条文", () => {
  const goal = (ref: string) => ({ part: "goal", text: "同一句目标", source: { kind: "lead", ref } });
  it("同文不同出处的两条调了顺序再照抄重交：约定页按出处对上，撤销重开也指同一条", async () => {
    seedIssue(env, 960, { title: "调序" });
    await call(env, "task_open", { task: "#960" });
    const s = await call(env, "plan_submit", { task: "#960", phase: "start", intent: intent({ statements: [goal("L-49"), goal("L-56")], plain: { ...plain, refs: {}, each: [] } }) }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    // 按 B（L-56）、A（L-49）的顺序重交，三句指 s1 = B
    await call(env, "plan_submit", { task: "#960", phase: "start", intent: intent({ statements: [goal("L-56"), goal("L-49")], readiness: "ready", reason: "调序重交", plain: { ...plain, refs: { change: ["s1"] }, each: [] } }) }, A);
    const k = await contract("h5player#960");
    expect(k.status).toBe("confirmed");
    const target = k.items.find((x: { id: string }) => x.id === k.plain.refs.change[0]);
    expect(target.source.ref).toBe("L-56");
    const r = await call(env, "start_revoke", { task: "h5player#960", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    const t2 = c.start.items.find((x: { id: string }) => x.id === c.start.plain.refs.change[0]);
    expect(t2.source.ref).toBe("L-56");
  });

  it("回开始门授权加的条文：约定页上指向它（内部 id），撤销重开后换成新卡上的编号", async () => {
    seedIssue(env, 961, { title: "授权加条" });
    await call(env, "task_claim", { task: "#961", sessionId: "s961" }, agent("s961"));
    const a0 = { part: "goal", text: "A：首屏先放三句", source: { kind: "lead", ref: "L-49" } };
    const s = await call(env, "plan_submit", { task: "#961", sessionId: "s961", phase: "start", intent: intent({ statements: [a0], plain: { ...plain, refs: {}, each: [] } }) }, agent("s961"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const b = await call(env, "start_back", {
      task: "#961", sessionId: "s961", case: "scope", title: "加一条", targets: ["s1"], situation: "要多做一处",
      options: [
        { id: "A", label: "加上", effect: "多做一处", cons: "范围变大", after: "加 B", edits: [{ mode: "add", part: "goal", text: "B：逐项一行一件" }] },
        { id: "B", label: "不加", effect: "照原约定", cons: "少一处", after: "（不变）", edits: [] },
      ],
      wrong_cost: "能改回", suggestion: { option: "A", reason: "顺手" },
    }, agent("s961"));
    await call(env, "card_decide", { card: b.data.card, decision: "confirm", answers: { q: "A" }, via: "cli" }, HUMAN);
    // 照抄重交 A、B，三句指 s2 = B
    await call(env, "plan_submit", { task: "#961", sessionId: "s961", phase: "start", intent: intent({ statements: [a0, { part: "goal", text: "B：逐项一行一件", source: { kind: "human", ref: `${b.data.card} 授权（回开始门）` } }], readiness: "ready", reason: "照抄重交", plain: { ...plain, refs: { change: ["s2"] }, each: [] } }) }, agent("s961"));
    const k = await contract("h5player#961");
    const bid = k.items.find((x: { text: string }) => x.text === "B：逐项一行一件").id;
    expect(bid).toMatch(/^b:K-\d+:1$/);
    expect(k.plain.refs.change).toEqual([bid]);
    const r = await call(env, "start_revoke", { task: "h5player#961", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.start.plain.refs.change).toEqual(["s2"]);
    expect(c.start.items.find((x: { id: string }) => x.id === "s2").text).toBe("B：逐项一行一件");
  });
});

