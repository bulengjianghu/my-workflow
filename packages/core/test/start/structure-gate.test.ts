import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { Intent, SOURCE_KINDS } from "../../src/modules/plan/start.ts";
import { designProblem, lintIntent } from "../../src/modules/plan/intent-lint.ts";
import { landingOf, structureAfter, structureItems } from "../../src/modules/plan/structure.ts";
import { costBlock } from "../../src/modules/plan/contract.ts";

/**
 * 融合 W3 T3.1：开始门的架构落点。
 * G1 Intent.structure（落点 modules、约定连线 links、草图 sketch）写进 zod，结构条文进开始门卡 items；
 * G2 结构上难撤回的由智能体声明（cost.hard_arch），卡上单列；
 * G3 结构条文逐条标错、改写，确认时回写进同一事务追加的那版开始档案的 structure，草图原文随约定存档；
 * G4 出处 design（<设计>#<部分>）及其核对。
 * 验收：改结构的任务开始门出现落点和结构条文，人改写一条后确认，约定里带上草图；不改结构的任务开始门没有变化。
 */

const SKETCH = [
  "sketch:",
  "  id: task-h5player-61",
  "  mount: core",
  "  modules:",
  "    - id: core.cache",
  "      name: 证据缓存",
  "  relations:",
  "    - id: rel.gate.cache",
  "      from: core.gate",
  "      to: core.cache",
  "",
].join("\n");

const STRUCT = {
  modules: [
    { id: "core.gate", name: "门的判定" },
    { id: "core.cache", name: "证据缓存", change: "add" as const },
  ],
  links: [{ id: "rel.gate.cache", from: "core.gate", to: "core.cache", kind: "queries" }],
  sketch: SKETCH,
};

const stmts = [
  { part: "now", text: "门每次都现查证据，慢", source: { kind: "issue", ref: "#61" } },
  { part: "goal", text: "门先查缓存", source: { kind: "issue", ref: "#61" } },
  { part: "how", text: "缓存放在新模块里", source: { kind: "design", ref: "sketch#core.cache" } },
] as const;

describe("结构约定的形状与派生（G1 / G3 / G4）", () => {
  it("zod 收 modules / links / sketch，不剥；source.kind 收 design", () => {
    const i = Intent.parse({ statements: [...stmts], readiness: "needs_alignment", reason: "r", structure: STRUCT });
    expect(i.structure).toMatchObject({ modules: [{ id: "core.gate", change: "touch" }, { id: "core.cache", change: "add" }], links: [{ from: "core.gate", to: "core.cache", change: "add" }], sketch: SKETCH });
    expect(SOURCE_KINDS).toContain("design");
  });

  it("结构条文：touch 只是落点不成条文；add 模块、连线各一条，id a1..，出处 design · sketch#<实体>", () => {
    const st = Intent.parse({ statements: [...stmts], readiness: "ready", reason: "r", structure: STRUCT }).structure!;
    expect(structureItems(st)).toEqual([
      { id: "a1", part: "how", text: "新增模块「证据缓存」", source: { kind: "design", ref: "sketch#core.cache" } },
      { id: "a2", part: "how", text: "「门的判定」要连到「证据缓存」（queries）", source: { kind: "design", ref: "sketch#rel.gate.cache" } },
    ]);
    expect(landingOf(st)).toMatchObject({ modules: [{ name: "门的判定", change: "touch" }, { name: "证据缓存", change: "add" }], links: [{ from: "门的判定", to: "证据缓存", change: "add" }], sketch: true, sketch_stale: false });
    expect(landingOf(undefined)).toBeNull();
    expect(landingOf({})).toBeNull();
  });

  it("structureAfter：改写记 human 和 revisions、删掉去项；草图原文不动、标没跟上", () => {
    const st = Intent.parse({ statements: [...stmts], readiness: "ready", reason: "r", structure: STRUCT }).structure!;
    const after = structureAfter(st, [{ id: "a2", part: "how", text: "门经缓存查证据，缓存没有再现查", was: "x" }], { card: "K-9", ids: ["a1", "a2"] })!;
    expect(after.sketch).toBe(SKETCH);
    expect(after.modules!.map((m) => m.id)).toEqual(["core.gate"]);
    expect(after.links![0]).toMatchObject({ text: "门经缓存查证据，缓存没有再现查", human: { card: "K-9", was: "「门的判定」要连到「证据缓存」（queries）" } });
    expect(after.revisions!.map((r) => `${r.id}:${r.mode}`)).toEqual(["a1:del", "a2:rep"]);
    expect(landingOf(after)!.sketch_stale).toBe(true);
    // 再派生：改写过的那条出处是人
    expect(structureItems(after)).toEqual([{ id: "a1", part: "how", text: "门经缓存查证据，缓存没有再现查", source: { kind: "human", ref: "K-9 改写" } }]);
  });

  it("design 出处：写法 <设计>#<部分>；指约定草图时核草图里有没有这个 ID；架构台描述只核写法", async () => {
    expect(designProblem("sketch#core.cache", SKETCH)).toBeNull();
    expect(designProblem("sketch#core.gate>core.cache", SKETCH)).toBeNull();
    expect(designProblem("gix3#core.plan", null)).toBeNull();
    expect(designProblem("core.cache", SKETCH)?.code).toBe("format");
    expect(designProblem(undefined, SKETCH)?.code).toBe("format");
    expect(designProblem("sketch#core.cache", null)?.code).toBe("nosketch");
    expect(designProblem("sketch#core.store", SKETCH)).toMatchObject({ code: "missing", detail: expect.stringMatching(/core\.store/) });
    const lint = await lintIntent(Intent.parse({ statements: [...stmts, { part: "how", text: "y", source: { kind: "design", ref: "sketch#nope" } }], readiness: "ready", reason: "r", structure: STRUCT }), { glossary: [] });
    expect(lint.problems).toEqual([expect.objectContaining({ i: 3, kind: "source", code: "missing" })]);
  });

  it("G2：结构上难撤回的单列 hard_arch（和 hard 重复的不重列）；GIX 按路径补的照旧", () => {
    expect(costBlock({ size: "1 天", hard: ["表结构"], hard_arch: ["新增跨层依赖：门 → 缓存", "表结构"] }, [])).toMatchObject({ hard: ["表结构"], hard_arch: ["新增跨层依赖：门 → 缓存"], hard_auto: [] });
    expect(costBlock({ size: "1 天", hard: [] }, [])).toMatchObject({ hard_arch: [] });
  });
});

/* ───────── 集成：开始门卡 → 人改写一条结构条文 → 确认 → 约定带草图；不改结构的任务卡上没有变化 ───────── */

let env: TestEnv;
const A = agent("s61");
beforeAll(async () => {
  env = await createTestEnv("start_structure");
  await seedProject(env);
});
afterAll(() => env?.cleanup());

describe("集成：改结构的任务 vs 不改结构的任务", () => {
  it("改结构：卡上有落点和结构条文（a1、a2）；人改写 a2 后确认；约定里结构条文来历 you，档案 structure 带草图和改写", async () => {
    seedIssue(env, 61, { title: "门查证据先走缓存" });
    await call(env, "task_open", { task: "#61" });
    await call(env, "task_claim", { task: "#61", sessionId: "s61" }, A);
    const s = await call(env, "plan_submit", {
      task: "#61", phase: "start",
      intent: { statements: [...stmts], readiness: "needs_alignment", reason: "要加模块", cost: { size: "约 1 天", hard: [], hard_arch: ["新模块：证据缓存"] }, structure: STRUCT },
    }, A);
    const card = s.data.start_card as string;
    expect(card).toBeTruthy();
    const g = (await call(env, "card_get", { card }, HUMAN)).data;
    expect(g.start.items.map((x: { id: string }) => x.id)).toEqual(["s1", "s2", "s3", "a1", "a2"]);
    expect(g.start.items[2].source).toEqual({ kind: "design", ref: "sketch#core.cache" });
    expect(g.start.landing).toMatchObject({ modules: [{ name: "门的判定" }, { name: "证据缓存", change: "add" }], sketch: true });
    expect(g.start.cost).toMatchObject({ hard_arch: ["新模块：证据缓存"] });

    const r = await call(env, "card_decide", { card, decision: "confirm", via: "ui", revisions: [{ id: "a2", mode: "rep", text: "门经缓存查证据，缓存没有再现查" }] }, HUMAN);
    const v = (await call(env, "task_get", { task: "#61", detail: "full" }, HUMAN)).data;
    const c = v.start_contract;
    expect(c).toMatchObject({ status: "confirmed", doc_version: r.data.effects.doc_version });
    expect(c.items.map((x: { id: string; origin: string }) => `${x.id}:${x.origin}`)).toEqual(["s1:you", "s2:you", "s3:you", "a1:you", "a2:you"]);
    expect(c.items[4]).toMatchObject({ text: "门经缓存查证据，缓存没有再现查", was: "「门的判定」要连到「证据缓存」（queries）" });
    expect(c.landing).toMatchObject({ sketch: true, sketch_stale: true, revisions: [expect.objectContaining({ id: "a2", mode: "rep", card })] });
    // 同一事务追加的那版档案：statements 不含结构条文；structure 带草图原文和改写
    const doc = (await env.db.query(`select intent from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 61 and p.version = $1`, [c.doc_version])).rows[0].intent;
    expect(doc.statements).toHaveLength(3);
    expect(doc.structure.sketch).toBe(SKETCH);
    expect(doc.structure.links[0]).toMatchObject({ text: "门经缓存查证据，缓存没有再现查", human: { card } });

    // 智能体按改写更新草图、条文照抄重交：约定仍是「你确认过的」，草图按新的、不再算没跟上；执行机拿到的是新草图
    const SKETCH2 = `${SKETCH}    # 缓存没有再现查\n`;
    await call(env, "plan_submit", { task: "#61", phase: "start", intent: { ...doc, lint: undefined, review: undefined, structure: { modules: doc.structure.modules, links: doc.structure.links, sketch: SKETCH2 } } }, A);
    const c1 = (await call(env, "task_get", { task: "#61", detail: "full" }, HUMAN)).data.start_contract;
    expect(c1).toMatchObject({ status: "confirmed", doc_version: c.doc_version, landing: { sketch: true, sketch_stale: false } });
    const { agreedSketchOf } = await import("../../src/modules/plan/start.ts");
    const tid = (await env.db.query("select id from task where issue_iid = 61")).rows[0].id;
    expect((await agreedSketchOf(env.db, tid))!.sketch).toBe(SKETCH2);

    // 撤销后重开的卡：结构条文由约定里的结构重新派生（改写过的那条照旧是人的话），任务模型条文不重复
    const rv = await call(env, "start_revoke", { task: "#61", via: "ui", reason: "再看看" }, HUMAN);
    const g2 = (await call(env, "card_get", { card: rv.data.card }, HUMAN)).data;
    expect(g2.start.items.map((x: { id: string }) => x.id)).toEqual(["s1", "s2", "s3", "a1", "a2"]);
    expect(g2.start.items[4]).toMatchObject({ text: "门经缓存查证据，缓存没有再现查", source: { kind: "human", ref: `${card} 改写` } });

    // 再确认后回开始门（G13）：授权改结构条文 a1 → 回写进结构，任务模型条文不多出结构条文
    await call(env, "card_decide", { card: rv.data.card, decision: "confirm", via: "ui" }, HUMAN);
    const b = await call(env, "start_back", {
      task: "#61", sessionId: "s61", case: "scope", title: "缓存不单列模块", situation: "缓存放进证据模块里更简单",
      options: [
        { id: "A", label: "并进证据模块", effect: "少一个模块", cons: "证据模块变大", after: "改：缓存并进证据模块", edits: [{ id: "a1", mode: "rep", text: "缓存并进「证据」模块，不新增模块" }] },
        { id: "B", label: "照旧", effect: "新模块", cons: "多一个模块", after: "（不变）" },
      ],
      wrong_cost: "能撤回", suggestion: { option: "A", reason: "简单" },
    }, A);
    await call(env, "card_decide", { card: b.data.card, decision: "confirm", answers: { q: "A" }, via: "cli" }, HUMAN);
    const c3 = (await call(env, "task_get", { task: "#61", detail: "full" }, HUMAN)).data.start_contract;
    expect(c3.items.map((x: { id: string }) => x.id)).toEqual(["s1", "s2", "s3", "a1", "a2"]);
    expect(c3.items[3]).toMatchObject({ text: "缓存并进「证据」模块，不新增模块", auth: b.data.card });
    const d3 = (await env.db.query(`select intent from plan_doc p join task t on t.id = p.task_id where t.issue_iid = 61 and p.version = $1`, [c3.doc_version])).rows[0].intent;
    expect(d3.statements).toHaveLength(3);
    expect(d3.structure.modules[1]).toMatchObject({ id: "core.cache", text: "缓存并进「证据」模块，不新增模块", human: { card: b.data.card } });
    expect(d3.structure.sketch).toBe(SKETCH);
  });

  it("不改结构：卡上 items 只有 s..、landing 为 null、代价没有 hard_arch 条目；约定没有落点", async () => {
    seedIssue(env, 62, { title: "改一句文案" });
    await call(env, "task_open", { task: "#62" });
    await call(env, "task_claim", { task: "#62", sessionId: "s62" }, agent("s62"));
    const s = await call(env, "plan_submit", {
      task: "#62", phase: "start",
      intent: { statements: [{ part: "goal", text: "文案改对", source: { kind: "inferred" } }], readiness: "needs_alignment", reason: "确认文案", cost: { size: "很小", hard: [] } },
    }, agent("s62"));
    const g = (await call(env, "card_get", { card: s.data.start_card }, HUMAN)).data;
    expect(g.start.items.map((x: { id: string }) => x.id)).toEqual(["s1"]);
    expect(g.start.landing).toBeNull();
    expect(g.start.cost.hard_arch).toEqual([]);
    await call(env, "card_decide", { card: s.data.start_card, decision: "confirm", via: "ui" }, HUMAN);
    const c = (await call(env, "task_get", { task: "#62", detail: "full" }, HUMAN)).data.start_contract;
    expect(c.items.map((x: { id: string }) => x.id)).toEqual(["s1"]);
    expect(c.landing).toBeNull();
  });
});
