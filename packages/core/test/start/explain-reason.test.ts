import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10014 C2 / C3（服务端一半；界面一半在 packages/ui/test/start-gate-readable.test.ts）：
 * - 开始档案带的任务图解挂到开始门卡上（explain_url），确认后开工约定也带着它；三句人话（plain）一路带到卡和约定；
 * - 不画图时写的理由（no_explain）出现在卡上和约定上；
 * - 「要图」：开工约定页 / 放行门是一条以「【要图】」开头的追问，领任务的智能体在 updates 里收到；开始门卡 / 立项卡是带「【要图】」理由的退回重写。
 */

let env: TestEnv;
const A = agent("sess-x");
const plain = { problem: "开始门的字太密，同样的句子读两遍", impact: "要你判断的被埋，读不动", change: "先给三句人话和要你拍板的，图直接显示" };
const intent = (o: Record<string, unknown> = {}) => ({
  line: "开始门首屏改成先讲人话",
  plain,
  statements: [
    { part: "now", text: "开始门的任务图只是外链", source: { kind: "code", ref: "packages/ui/src/12-start-gate.js:145" } },
    { part: "goal", text: "图直接显示在一句话下面", source: { kind: "inferred" } },
    { part: "done", text: "开始门卡带图时图嵌着显示", source: { kind: "inferred" } },
  ],
  readiness: "needs_alignment",
  reason: "验收是推断",
  ...o,
});
const card = async (code: string) => (await call(env, "card_get", { card: code }, HUMAN)).data;
const contract = async (ref: string) => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data.start_contract;

beforeAll(async () => {
  env = await createTestEnv("start_explain");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("图直接挂在开始门卡和开工约定上", () => {
  it("开始门卡带图：卡上有 explain_url（同这一版开始档案）和三句人话；确认后开工约定也带着图和三句", async () => {
    seedIssue(env, 901, { title: "开始门读不动" });
    await call(env, "task_open", { task: "#901" });
    const s = await call(env, "plan_submit", { task: "#901", phase: "start", intent: intent(), explain_html: minimalExplainHtml() }, A);
    const c = await card(s.data.start_card);
    expect(c.explain_url).toBe(s.data.explain_url);
    expect(c.explain_url).toMatch(/\/explain\/h5player\/901\/v1$/);
    expect(c.start).toMatchObject({ plain, no_explain: null, line: "开始门首屏改成先讲人话" });

    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const k = await contract("h5player#901");
    expect(k).toMatchObject({ status: "confirmed", plain, no_explain: null });
    // 确认时追加的那一版开始档案带着同一张图（开工约定页按它嵌图）
    expect(k.explain_version).toBe(k.doc_version);
    expect(k.explain_url).toMatch(new RegExp(`/explain/h5player/901/v${k.doc_version}$`));
    const html = await env.db.query<{ explain_path: string | null }>("select explain_path from plan_doc d join task t on t.id = d.task_id where t.issue_iid = 901 and d.version = $1", [k.doc_version]);
    expect(html.rows[0]!.explain_path).toBeTruthy();
  });

  it("不画图写了理由：卡上和约定上都有 no_explain；没写三句人话时为 null（界面退回一句话）", async () => {
    seedIssue(env, 902, { title: "改一处文案" });
    await call(env, "task_open", { task: "#902" });
    const { plain: _p, ...noPlain } = intent({ no_explain: "只改一处文案，没有先后环节" });
    const s = await call(env, "plan_submit", { task: "#902", phase: "start", intent: noPlain }, A);
    const c = await card(s.data.start_card);
    expect(c.explain_url).toBeNull();
    expect(c.start).toMatchObject({ plain: null, no_explain: "只改一处文案，没有先后环节" });
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await contract("h5player#902")).toMatchObject({ status: "confirmed", plain: null, explain_url: null, no_explain: "只改一处文案，没有先后环节" });
  });

  it("后来补了图：旧理由不再显示，约定指向最新的图", async () => {
    await call(env, "plan_submit", { task: "#902", phase: "start", intent: intent({ readiness: "ready", reason: "补图", no_explain: undefined }), explain_html: minimalExplainHtml() }, A);
    const k = await contract("h5player#902");
    expect(k.no_explain).toBeNull();
    expect(k.explain_url).toMatch(/\/explain\/h5player\/902\/v\d+$/);
  });

  it("立项卡：intent 里的三句人话和不画图的理由带到卡上", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "弹幕颜色可以自选", source_type: "conversation" })).data.code;
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "立项卡带三句", leads: [l], intent: intent({ no_explain: "单点文案" }) }, A);
    const c = await card(r.data.card);
    expect(c.start).toMatchObject({ plain, no_explain: "单点文案" });
  });
});

describe("回开始门授权、撤销后图和三句人话不丢；三句人话随所选方向（审核 RV-4cf76af5 第 3、4 条）", () => {
  it("带图 + 三句人话确认 → 回开始门授权 → 约定仍带图和三句 → 撤销确认后重开的开始门卡也带图和三句", async () => {
    seedIssue(env, 907, { title: "授权后不丢图" });
    await call(env, "task_claim", { task: "#907", sessionId: "s907" }, agent("s907"));
    const s = await call(env, "plan_submit", { task: "#907", sessionId: "s907", phase: "start", intent: intent(), explain_html: minimalExplainHtml() }, agent("s907"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const b = await call(env, "start_back", {
      task: "#907", sessionId: "s907", case: "scope", title: "加一条", situation: "多验一处",
      options: [
        { id: "A", label: "加", effect: "多验", cons: "多半天", after: "加一条", edits: [{ mode: "add", part: "done", text: "立项卡带图时也嵌着显示" }] },
        { id: "B", label: "不加", effect: "照旧", cons: "少验", after: "（不变）" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "一起验" },
    }, agent("s907"));
    await call(env, "card_decide", { card: b.data.card, decision: "confirm", answers: { q: "A" }, via: "cli" }, HUMAN);
    const k = await contract("h5player#907");
    expect(k).toMatchObject({ status: "confirmed", plain });
    expect(k.explain_version).toBe(k.doc_version);
    expect(k.explain_url).toBeTruthy();
    const r = await call(env, "start_revoke", { task: "h5player#907", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.explain_url).toBeTruthy();
    expect(c.start).toMatchObject({ plain });
  });

  it("选了和建议不同的方向：确认后所选方向带着「打算怎么改」要显示的那句话", async () => {
    seedIssue(env, 908, { title: "方向" });
    await call(env, "task_open", { task: "#908" });
    const direction = {
      id: "dir", text: "任务图解放在要你拍板的上面，还是下面？", situation: "图很高时会把要你拍板的挤到一屏以外；放下面则先看到要定的，但一开始看不到整体是怎么回事",
      options: [
        { id: "A", label: "放上面", line: "图放在三句人话下面", effect: "先看图", pros: "直观", cons: "拍板的往下挪", verify: "图在三句下面" },
        { id: "B", label: "放下面", line: "图放在要你拍板的下面", effect: "先拍板", pros: "拍板醒目", cons: "图靠后", verify: "图在拍板下面" },
      ],
      wrong_cost: "能改", suggestion: { option: "A", reason: "先建立印象" },
    };
    const s = await call(env, "plan_submit", { task: "#908", phase: "start", intent: intent(), direction }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", answers: { dir: "B" }, via: "cli" }, HUMAN);
    const k = await contract("h5player#908");
    // 三句人话原样存；「打算怎么改」显示所选方向的那句话（界面用 direction[].change 合成）
    expect(k.plain).toEqual(plain);
    expect(k.direction).toEqual([expect.objectContaining({ option: "B", change: "图放在要你拍板的下面" })]);
    expect(k.goal_line).toBe("图放在要你拍板的下面");
  });
});

describe("审核 RV-52406b97 第 2、3 条", () => {
  it("带图确认后，照抄重交但改成不画图（写了理由）：约定显示理由、不带旧图；授权、撤销后重开的卡也只有理由", async () => {
    seedIssue(env, 909, { title: "有图转没图" });
    await call(env, "task_claim", { task: "#909", sessionId: "s909" }, agent("s909"));
    const s = await call(env, "plan_submit", { task: "#909", sessionId: "s909", phase: "start", intent: intent(), explain_html: minimalExplainHtml() }, agent("s909"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const k0 = await contract("h5player#909");
    const ss = k0.items.map((x: { part: string; text: string; source: unknown }) => ({ part: x.part, text: x.text, source: x.source }));
    const plain2 = { ...plain, impact: "改成单点以后，只影响一处文案" };
    await call(env, "plan_submit", { task: "#909", sessionId: "s909", phase: "start", intent: { ...intent(), plain: plain2, statements: ss, readiness: "ready", reason: "照抄", no_explain: "改成单点了，不用图" } }, agent("s909"));
    expect(await contract("h5player#909")).toMatchObject({ status: "confirmed", explain_url: null, no_explain: "改成单点了，不用图" });
    const b = await call(env, "start_back", {
      task: "#909", sessionId: "s909", case: "scope", title: "加一条", situation: "多验一处",
      options: [
        { id: "A", label: "加", effect: "多验", cons: "多半天", after: "加一条", edits: [{ mode: "add", part: "done", text: "放行门没图时也显示理由" }] },
        { id: "B", label: "不加", effect: "照旧", cons: "少验", after: "（不变）" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "一起验" },
    }, agent("s909"));
    await call(env, "card_decide", { card: b.data.card, decision: "confirm", answers: { q: "A" }, via: "cli" }, HUMAN);
    // 授权和撤销后都保留新版的三句人话（审核 RV-1a34f120 第 1 条）
    expect(await contract("h5player#909")).toMatchObject({ explain_url: null, no_explain: "改成单点了，不用图", plain: plain2 });
    const r = await call(env, "start_revoke", { task: "h5player#909", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.explain_url).toBeNull();
    expect(c.start).toMatchObject({ no_explain: "改成单点了，不用图", plain: plain2 });
  });

  it("选项没写一句话：「打算怎么改」用选项自己的做法和会怎样，不和原句拼；撤销后重开的卡回到原来的三句", async () => {
    seedIssue(env, 910, { title: "方向没 line" });
    await call(env, "task_open", { task: "#910" });
    const direction = {
      id: "dir", text: "任务图解放在要你拍板的上面，还是下面？", situation: "图很高时会把要你拍板的挤到一屏以外；放下面则先看到要定的，但一开始看不到整体是怎么回事",
      options: [
        { id: "A", label: "放在拍板区上面", effect: "先看图建立印象", pros: "直观", cons: "拍板的往下挪", verify: "图在三句下面" },
        { id: "B", label: "放在拍板区下面", effect: "先看到要你定的", pros: "拍板醒目", cons: "图靠后", verify: "图在拍板下面" },
      ],
      wrong_cost: "能改", suggestion: { option: "A", reason: "先建立印象" },
    };
    const s = await call(env, "plan_submit", { task: "#910", phase: "start", intent: intent({ plain: { ...plain, change: "图放在拍板区上面" } }), direction }, A);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", answers: { dir: "B" }, via: "cli" }, HUMAN);
    const k = await contract("h5player#910");
    expect(k.direction[0].change).toBe("放在拍板区下面：先看到要你定的");
    expect(k.plain.change).toBe("图放在拍板区上面");
    // 确认后照抄重交（沿用原来的三句）：约定仍是确认过的，方向仍在，首屏照方向显示（审核 RV-1a34f120 第 2 条）
    const ss = k.items.map((x: { part: string; text: string; source: unknown }) => ({ part: x.part, text: x.text, source: x.source }));
    await call(env, "plan_submit", { task: "#910", phase: "start", intent: intent({ plain: { ...plain, change: "图放在拍板区上面" }, statements: ss, readiness: "ready", reason: "照抄" }) }, A);
    expect(await contract("h5player#910")).toMatchObject({ status: "confirmed", direction: [expect.objectContaining({ change: "放在拍板区下面：先看到要你定的" })] });
    const r = await call(env, "start_revoke", { task: "h5player#910", via: "cli" }, HUMAN);
    expect((await card(r.data.card)).start.plain.change).toBe("图放在拍板区上面");
  });
});

describe("审核 RV-c66bd78b：撤销后重开的卡", () => {
  it("确认后照抄重交只换了三句人话、改成不画图，直接撤销：重开的卡用撤销前显示的那份（新三句、理由、不带旧图）", async () => {
    seedIssue(env, 911, { title: "照抄后撤销" });
    await call(env, "task_claim", { task: "#911", sessionId: "s911" }, agent("s911"));
    const s = await call(env, "plan_submit", { task: "#911", sessionId: "s911", phase: "start", intent: intent(), explain_html: minimalExplainHtml() }, agent("s911"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const k0 = await contract("h5player#911");
    const ss = k0.items.map((x: { part: string; text: string; source: unknown }) => ({ part: x.part, text: x.text, source: x.source }));
    const plain2 = { ...plain, problem: "换了一种说法的问题" };
    await call(env, "plan_submit", { task: "#911", sessionId: "s911", phase: "start", intent: { ...intent(), plain: plain2, statements: ss, readiness: "ready", reason: "照抄", no_explain: "不用图" } }, agent("s911"));
    expect(await contract("h5player#911")).toMatchObject({ status: "confirmed", plain: plain2, no_explain: "不用图", explain_url: null });
    const r = await call(env, "start_revoke", { task: "h5player#911", via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.explain_url).toBeNull();
    expect(c.start).toMatchObject({ plain: plain2, no_explain: "不用图" });
    // 原样再确认：约定保持卡上显示的那份（审核 RV-0ebb4dd0）
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", via: "cli" }, HUMAN);
    expect(await contract("h5player#911")).toMatchObject({ status: "confirmed", plain: plain2, no_explain: "不用图", explain_url: null });
  });

  it("确认后照抄重交换了一张新图，直接撤销再原样确认：约定用新图", async () => {
    seedIssue(env, 912, { title: "换图后撤销" });
    await call(env, "task_claim", { task: "#912", sessionId: "s912" }, agent("s912"));
    const s = await call(env, "plan_submit", { task: "#912", sessionId: "s912", phase: "start", intent: intent(), explain_html: minimalExplainHtml({ summary: "旧图" }) }, agent("s912"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "cli" }, HUMAN);
    const k0 = await contract("h5player#912");
    const ss = k0.items.map((x: { part: string; text: string; source: unknown }) => ({ part: x.part, text: x.text, source: x.source }));
    const s2 = await call(env, "plan_submit", { task: "#912", sessionId: "s912", phase: "start", intent: { ...intent(), statements: ss, readiness: "ready", reason: "照抄换图" }, explain_html: minimalExplainHtml({ summary: "新图" }) }, agent("s912"));
    const r = await call(env, "start_revoke", { task: "h5player#912", via: "cli" }, HUMAN);
    expect((await card(r.data.card)).explain_url).toBe(s2.data.explain_url);
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", via: "cli" }, HUMAN);
    const k = await contract("h5player#912");
    const html = await env.db.query<{ explain_sha256: string | null }>("select d.explain_sha256 from plan_doc d join task t on t.id = d.task_id where t.issue_iid = 912 and d.version = $1", [k.explain_version]);
    expect(html.rows[0]!.explain_sha256).toBe(s2.data.explain_sha256);
  });

  it("立项卡两道方向题确认 → 撤销：重开的卡带齐两道题和预填；原样再确认，两条方向验收和检查项都还在", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "播放器加一个画中画按钮", source_type: "conversation" })).data.code;
    const q = (id: string, text: string, a: string, b: string) => ({
      id, text, situation: `${text}这件事两种都说得通，看你更想先看到哪样东西`,
      options: [
        { id: "A", label: a, effect: `选了就${a}`, pros: "好处甲", cons: "代价甲", verify: `${a}（人看）` },
        { id: "B", label: b, effect: `选了就${b}`, pros: "好处乙", cons: "代价乙", verify: `${b}（人看）` },
      ],
      wrong_cost: "能改", suggestion: { option: "A", reason: "先这样" },
    });
    const qs = [q("q1", "任务图解放在要你拍板的上面还是下面？", "图放上面", "图放下面"), q("q2", "有出处的条文默认展开还是收起？", "默认收起", "默认展开")];
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "画中画", leads: [l], intent: intent(), questions: qs }, A)).data.card;
    const ok = await call(env, "card_decide", { card: k, decision: "confirm", answers: { q1: "B", q2: "A" }, via: "cli" }, HUMAN);
    const ref = ok.data.task as string;
    const k1 = await contract(ref);
    expect(k1.direction.map((d: { q: string; option: string; check: string }) => [d.q, d.option, !!d.check])).toEqual([["q1", "B", true], ["q2", "A", true]]);
    const r = await call(env, "start_revoke", { task: ref, via: "cli" }, HUMAN);
    const c = await card(r.data.card);
    expect(c.questions.map((x: { id: string }) => x.id)).toEqual(["q1", "q2"]);
    expect(c.start.prefill).toEqual({ q1: "B", q2: "A" });
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q1: "B", q2: "A" }, via: "cli" }, HUMAN);
    const k2 = await contract(ref);
    expect(k2.direction.map((d: { q: string; check: string }) => [d.q, d.check])).toEqual(k1.direction.map((d: { q: string; check: string }) => [d.q, d.check]));
    expect(k2.items.filter((x: { id: string }) => x.id.startsWith("dir:")).map((x: { text: string }) => x.text)).toEqual(["图放下面（人看）", "默认收起（人看）"]);
  });
});

describe("放行门：方案档案不画图的理由（K-31 选 A：方案档案表加一列）", () => {
  it("方案档案没交图、写了 no_explain：任务视图 plan.no_explain 是理由；交了图的那一版为 null；旧版本为 null", async () => {
    seedIssue(env, 905, { title: "改接入文档" });
    await call(env, "task_open", { task: "#905" });
    await call(env, "plan_submit", { task: "#905", body: "只改接入文档的一节", impact_paths: ["docs/integration.md"] }, A);
    expect((await call(env, "task_get", { task: "h5player#905", detail: "full" }, HUMAN)).data.plan.no_explain).toBeNull();
    await call(env, "plan_submit", { task: "#905", body: "只改接入文档的一节", impact_paths: ["docs/integration.md"], no_explain: "只改文档的一节，没有先后环节" }, A);
    const v = (await call(env, "task_get", { task: "h5player#905", detail: "full" }, HUMAN)).data;
    expect(v.plan).toMatchObject({ no_explain: "只改文档的一节，没有先后环节", explain_url: null });
    await call(env, "plan_submit", { task: "#905", body: "补了图", impact_paths: ["docs/integration.md"], no_explain: "写了也不收", explain_html: minimalExplainHtml() }, A);
    const w = (await call(env, "task_get", { task: "h5player#905", detail: "full" }, HUMAN)).data;
    expect(w.plan.no_explain).toBeNull();
    expect(w.plan.explain_url).toBeTruthy();
  });

  it("开始档案也可以用顶层 no_explain（并进任务模型）", async () => {
    seedIssue(env, 906, { title: "改一处文案 2" });
    await call(env, "task_open", { task: "#906" });
    const s = await call(env, "plan_submit", { task: "#906", phase: "start", intent: intent(), no_explain: "单点文案" }, A);
    expect((await card(s.data.start_card)).start.no_explain).toBe("单点文案");
  });
});

describe("要图：回给智能体", () => {
  it("开工约定页点「要图」= 锚在任务模型上的追问，领任务的智能体在 updates 里收到", async () => {
    seedIssue(env, 903, { title: "要图" });
    await call(env, "task_claim", { task: "#903", sessionId: "s903" }, agent("s903"));
    await call(env, "plan_submit", { task: "#903", phase: "start", sessionId: "s903", intent: intent({ readiness: "ready", reason: "清楚" }) }, agent("s903"));
    const q = await call(env, "review_question", { task: "#903", text: "【要图】请补一张图解（任务图解）", anchor: { kind: "intent", ref: "model" } }, HUMAN);
    const u = (await call(env, "updates", { sessionId: "s903" }, agent("s903"))).data;
    expect(u.questions).toEqual([expect.objectContaining({ kind: "human_question", question: q.data.question, text: "【要图】请补一张图解（任务图解）", anchor: { kind: "intent", ref: "model" } })]);
  });

  it("开始门卡点「要图」= 退回重写，理由带「【要图】」；智能体从 updates 看到卡被退回", async () => {
    seedIssue(env, 904, { title: "要图 2" });
    await call(env, "task_claim", { task: "#904", sessionId: "s904" }, agent("s904"));
    const s = await call(env, "plan_submit", { task: "#904", phase: "start", sessionId: "s904", intent: intent() }, agent("s904"));
    await call(env, "card_decide", { card: s.data.start_card, decision: "revise", reason: "【要图】请补一张图解：", via: "ui" }, HUMAN);
    const c = await card(s.data.start_card);
    expect(c.status).toBe("revise");
    const u = (await call(env, "updates", { sessionId: "s904" }, agent("s904"))).data;
    const ev = u.events.find((x: { action: string; payload: { card?: string } }) => x.action === "card.decide" && x.payload.card === s.data.start_card);
    expect(ev.payload).toMatchObject({ decision: "revise", decide_reason: "【要图】请补一张图解：" });
  });
});
