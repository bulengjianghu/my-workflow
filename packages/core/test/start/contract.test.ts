import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** P1 开始门：开始门卡、逐条修订、方向的「怎么验」、确认 / 撤销确认（只追加）、唯一一份开工约定 start_contract（第 17 版 S1–S8、验收项 d） */

let env: TestEnv;
const tick = (min: number) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));

/** h5player#312 的样子：issue 没写怎么验 → 推断 + 方向题 */
const intent312 = {
  line: "iPhone 切后台约 20 秒回来画面停住、没声音；改成回来后自己恢复，恢复后播哪里等你定",
  worth: "高 · iPhone 直播用户每次切后台都会撞上 · issue 已决定要做",
  cost: { size: "约 1 天；只动回前台那一处", hard: [] },
  statements: [
    { part: "now", text: "切后台约 20 秒再回来，画面停在切走那一刻，没声音，要手动刷新", source: { kind: "issue", ref: "#312 原文" } },
    { part: "out", text: "Android 不动", source: { kind: "issue", ref: "#312 原文「Android 没这个问题」" } },
    { part: "goal", text: "回来后画面和声音自己恢复，不用手动刷新", source: { kind: "inferred" } },
    { part: "done", text: "iPhone 真机切后台 20 秒再回来，2 秒内画面继续动、声音恢复 ×5", source: { kind: "inferred" } },
    { part: "how", text: "判断「卡住」用画面或声音超过 1 秒没动", source: { kind: "agent", why: "常见做法，1 秒以内人感觉不到；以后改一个常数" } },
  ],
  readiness: "needs_alignment",
  reason: "issue 没写怎么算修好、回来以后播哪里",
};
const dir312 = {
  id: "dir",
  text: "切后台回来，跳到最新画面，还是接着从停住的地方播？",
  situation: "切走 20 秒，直播已经往前走了 20 秒；两种方向都先恢复画面和声音，只差恢复后从哪播。技术上没有对错，看产品更想要哪种体验。",
  options: [
    { id: "A", label: "跳到最新画面", line: "iPhone 切后台约 20 秒回来画面停住；改成回来后自己恢复，并跳到最新画面", effect: "看到正在发生的画面，中间 20 秒没看到", pros: "和别人同步", cons: "错过 20 秒", verify: "恢复后的画面和直播最新进度相差不超过 3 秒 ×5", verify_category: "iphone" },
    { id: "B", label: "接着从停住处播", effect: "不漏内容，但比直播晚约 20 秒", pros: "不错过内容", cons: "约 3 分钟和弹幕对不上", verify: "恢复后接着播的位置离停住的那一秒不超过 2 秒 ×5", verify_category: "iphone" },
  ],
  wrong_cost: "代价小，能撤回：改起来约半天",
  suggestion: { option: "A", reason: "直播的价值在正在发生" },
};

const A = agent("sess-p1");
const contract = async (ref: string) => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data.start_contract;

beforeAll(async () => {
  env = await createTestEnv("start_contract");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("ready：直接开工、只记一笔，约定标「开工时智能体的理解，你没确认过」", () => {
  it("没有开始门卡；start_contract.status = unreviewed，条文来历 agent（没人看过）/ ai（智能体定的）", async () => {
    seedIssue(env, 505, { title: "安卓弱网起播慢" });
    await call(env, "task_open", { task: "#505" });
    const s = await call(env, "plan_submit", {
      task: "#505", phase: "start",
      intent: { ...intent312, readiness: "ready", reason: "issue 写清了验收", statements: intent312.statements.map((x) => (x.source.kind === "inferred" ? { ...x, source: { kind: "issue", ref: "#505 原文" } } : x)) },
    }, A);
    expect(s.data.start_card).toBeNull();
    expect(s.next.text).toContain("开工时智能体的理解，你没确认过");
    const c = await contract("h5player#505");
    expect(c).toMatchObject({ status: "unreviewed", status_label: "开工时智能体的理解，你没确认过", goal_line: intent312.line, card: null });
    expect(c.items.map((x: { origin: string }) => x.origin)).toEqual(["agent", "agent", "agent", "agent", "ai"]);
    expect(c.items[0]).toMatchObject({ id: "s1", part: "now", source: { kind: "issue" } });
    expect(c.confirmed_by).toBeUndefined();
    // 没确认过不能撤销
    expect(await raw(env, "start_revoke", { task: "h5player#505", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "not_confirmed" });
  });

  it("有方向题却写 ready → bad_input；方向题选项缺「怎么验」→ bad_input", async () => {
    seedIssue(env, 506);
    await call(env, "task_open", { task: "#506" });
    expect(await raw(env, "plan_submit", { task: "#506", phase: "start", intent: { ...intent312, readiness: "ready" }, direction: dir312 }, A)).toMatchObject({ ok: false, code: "bad_input" });
    const noVerify = { ...dir312, options: dir312.options.map(({ verify: _v, ...o }) => o) };
    const e = await raw(env, "plan_submit", { task: "#506", phase: "start", intent: intent312, direction: noVerify }, A);
    expect(e).toMatchObject({ ok: false, code: "bad_input" });
    expect((e as { hint: string }).hint).toContain("verify");
  });
});

describe("needs_alignment：开始门卡 → 逐条标对错 → 选方向 → 按修订确认 → 撤销 → 再确认", () => {
  let card = "";
  it("plan_submit 出开始门卡：条文带 id、一句话、值不值得做、代价（含按路径补的难撤回）；任务等你", async () => {
    seedIssue(env, 312, { title: "iPhone 切后台 20 秒回来，画面卡住" });
    await call(env, "task_open", { task: "#312" });
    const s = await call(env, "plan_submit", { task: "#312", phase: "start", intent: intent312, direction: dir312, impact_paths: ["src/fhls/foreground.ts", "migrations/0001_x.sql"] }, A);
    card = s.data.start_card;
    expect(card).toMatch(/^K-\d+$/);
    const g = (await call(env, "card_get", { card }, HUMAN)).data;
    expect(g).toMatchObject({ type: "start", type_label: "开始门", status: "pending", questions: [expect.objectContaining({ id: "dir" })] });
    expect(g.start).toMatchObject({ line: intent312.line, worth: intent312.worth, cost: { size: intent312.cost.size, hard: [], hard_auto: ["数据库表"] }, rewrite: null });
    expect(g.start.items.map((x: { id: string }) => x.id)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    expect(g.start_contract).toMatchObject({ status: "pending", card });
    const t = (await call(env, "task_get", { task: "h5player#312" }, HUMAN)).data;
    expect(t).toMatchObject({ state: "waiting_human" });
    expect(t.next.text).toContain(`开始门确认 ${card}`);
    expect(t.start_contract.status).toBe("pending");
  });

  it("修订校验：改成却没写 → need_answer；不存在的条文 → bad_input；方向没选 → need_answer", async () => {
    expect(await raw(env, "card_decide", { card, decision: "confirm", answers: { dir: "A" }, revisions: [{ id: "s4", mode: "rep" }], via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_answer" });
    expect(await raw(env, "card_decide", { card, decision: "confirm", answers: { dir: "A" }, revisions: [{ id: "s9", mode: "del" }], via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "card_decide", { card, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_answer" });
    // 智能体替人确认：要 via=chat + 原话
    expect(await raw(env, "card_decide", { card, decision: "confirm", answers: { dir: "A" }, via: "cli" }, A)).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("按修订确认：改一条验收、选 A → 约定只有一份；来历 you / ai；方向的验收进约定和检查项基线；放行门对照从这一版起", async () => {
    tick(5);
    const r = await call(env, "card_decide", {
      card, decision: "confirm", answers: { dir: "A" }, via: "ui",
      revisions: [{ id: "s4", mode: "rep", text: "iPhone 真机切后台 20 秒再回来，3 秒内画面继续动、声音恢复 ×5" }],
    }, HUMAN);
    expect(r.data.effects).toMatchObject({ doc_version: 2, seq: 1, checks: [expect.stringMatching(/^C\d+$/)] });
    const c = await contract("h5player#312");
    expect(c).toMatchObject({ status: "confirmed", status_label: "你确认过的", confirmed_by: "human:qingkong", card, goal_line: dir312.options[0]!.line, doc_version: 2, revised: 1 });
    expect(c.items.map((x: { id: string; origin: string }) => `${x.id}:${x.origin}`)).toEqual(["s1:you", "s2:you", "s3:you", "s4:you", "s5:ai", "dir:dir:you"]);
    expect(c.items[3]).toMatchObject({ text: "iPhone 真机切后台 20 秒再回来，3 秒内画面继续动、声音恢复 ×5", was: intent312.statements[3]!.text, source: { kind: "human", ref: `${card} 改写` } });
    expect(c.items[5]).toMatchObject({ part: "done", text: dir312.options[0]!.verify, check: r.data.effects.checks[0] });
    expect(c.direction).toEqual([expect.objectContaining({ q: "dir", option: "A", label: "跳到最新画面", check: r.data.effects.checks[0] })]);
    const v = (await call(env, "task_get", { task: "h5player#312", detail: "full" }, HUMAN)).data;
    // 基线 = 确认那一版的快照，方向的验收在里面
    expect(v.checks_diff).toEqual({ baseline_version: 2, added: [], removed: [], changed: [] });
    // 确认前的草稿不算偏离：对照从确认的那一版开始
    expect(v.intent_history.map((x: { version: number }) => x.version)).toEqual([2]);
    expect(v.attention.filter((a: { kind: string }) => a.kind === "intent_changed")).toEqual([]);
    // 人确认过的推断，开始档案里来历也改过来了
    expect(v.intent.statements[2].source).toEqual({ kind: "human", ref: `${card} 确认（原为推断）` });
    expect(v.intent.inferred).toBe(0);
    expect(v.process.timeline.some((e: { kind: string }) => e.kind === "start_confirm")).toBe(true);
    // 已确认的卡不能再拍板（要改先撤销）；确认记录只追加
    expect(await raw(env, "card_decide", { card, decision: "confirm", answers: { dir: "B" }, via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "card_not_pending" });
    await expect(env.db.query("update start_confirm set goal_line = 'x'")).rejects.toThrow(/只追加/);
  });

  it("撤销确认：追加撤销记录，出新开始门卡（条文是撤销前生效的那份、预填原方向）；状态 revoked", async () => {
    tick(5);
    expect(await raw(env, "start_revoke", { task: "h5player#312", via: "chat" }, A)).toMatchObject({ ok: false, code: "need_human_quote" });
    const r = await call(env, "start_revoke", { task: "h5player#312", via: "chat", humanQuote: "撤销确认，我想改成接着播", reason: "想改成接着播" }, A);
    expect(r.data).toMatchObject({ seq: 2, start_contract: { status: "revoked", revoked_by: "agent:sess-p1" } });
    const nc = r.data.card as string;
    const g = (await call(env, "card_get", { card: nc }, HUMAN)).data;
    expect(g.start).toMatchObject({ revoked_from: { card, seq: 1 }, prefill: { dir: "A" } });
    expect(g.start.items.map((x: { text: string }) => x.text)).toEqual([...intent312.statements.slice(0, 3).map((x) => x.text), "iPhone 真机切后台 20 秒再回来，3 秒内画面继续动、声音恢复 ×5", intent312.statements[4]!.text]);
    expect((await contract("h5player#312")).status).toBe("revoked");
    // 再确认：改选 B → A 的检查项作废、B 的进基线
    tick(5);
    const old = (await contract("h5player#312")).direction?.[0]?.check;
    const r2 = await call(env, "card_decide", { card: nc, decision: "confirm", answers: { dir: "B" }, via: "ui" }, HUMAN);
    const c = await contract("h5player#312");
    expect(c).toMatchObject({ status: "confirmed", card: nc, direction: [expect.objectContaining({ option: "B" })], goal_line: `${intent312.line}（方向：接着从停住处播）` });
    expect(c.history.map((h: { kind: string }) => h.kind)).toEqual(["confirm", "revoke", "confirm"]);
    expect(c.items.find((x: { id: string }) => x.id === "dir:dir").text).toBe(dir312.options[1]!.verify);
    const st = (await env.db.query(`select c.code, c.status from "check" c join task t on t.id = c.task_id where t.issue_iid = 312 order by c.code`)).rows;
    expect(st).toEqual(expect.arrayContaining([{ code: r2.data.effects.checks[0], status: "active" }]));
    const prevCheck = (await env.db.query("select direction from start_confirm where seq = 1 and task_id = (select id from task where issue_iid = 312)")).rows[0].direction[0].check;
    expect(st.find((x: { code: string }) => x.code === prevCheck)).toMatchObject({ status: "void" });
    expect(old).toBe(prevCheck); // revoked 时约定里仍是撤销前的条文和方向，供对照
  });
});

describe("退回重写：新卡只露出改了什么", () => {
  it("revise 带修订 → 智能体重写 → 新卡 rewrite 列出删改；旧卡作废 replaced_by", async () => {
    seedIssue(env, 320, { title: "回放进度条拖动卡" });
    await call(env, "task_open", { task: "#320" });
    const c1 = (await call(env, "plan_submit", { task: "#320", phase: "start", intent: intent312 }, A)).data.start_card as string;
    // 退回重写：没理由也没标错 → need_reason
    expect(await raw(env, "card_decide", { card: c1, decision: "revise", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_reason" });
    await call(env, "card_decide", { card: c1, decision: "revise", via: "cli", revisions: [{ id: "s2", mode: "del" }] }, HUMAN);
    expect((await contract("h5player#320")).status).toBe("unreviewed");
    const st2 = intent312.statements.filter((_, k) => k !== 1).map((x, k) => (k === 2 ? { ...x, text: "回来后画面和声音自己恢复（2 秒内）" } : x));
    const c2 = (await call(env, "plan_submit", { task: "#320", phase: "start", intent: { ...intent312, statements: st2 } }, A)).data.start_card as string;
    const g = (await call(env, "card_get", { card: c2 }, HUMAN)).data;
    expect(g.start.rewrite).toMatchObject({
      of: c1, of_status: "revise", revisions: [{ id: "s2", mode: "del" }],
      // 第三轮 S1-d：先按原文配（s2 删掉后后面的号挪了也不算改），再在同一栏里一对一配成「改了」
      removed: [{ id: "s2", part: "out", text: "Android 不动" }],
      added: [],
      changed: [{ id: "s3", was_id: "s4", part: "done", from: intent312.statements[3]!.text, to: "回来后画面和声音自己恢复（2 秒内）" }],
      same: 3,
      seen: true,
    });
    const old = (await call(env, "card_get", { card: c1 }, HUMAN)).data;
    expect(old).toMatchObject({ status: "void", payload: { replaced_by: c2 } });
  });

  it("立项卡退回后重写：新卡只露出相对旧卡改了什么", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "倍速播放", source_type: "conversation" })).data.code;
    const st = [{ part: "goal", text: "支持 1.5 倍速", source: { kind: "lead", ref: l } }, { part: "out", text: "不做 3 倍速", source: { kind: "inferred" } }];
    const k1 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "倍速", leads: [l], intent: { statements: st, readiness: "needs_alignment", reason: "范围推断" } }, A)).data.card;
    await call(env, "card_decide", { card: k1, decision: "revise", via: "cli", reason: "3 倍速也要", revisions: [{ id: "s2", mode: "rep", text: "也做 3 倍速", part: "goal" }] }, HUMAN);
    const st2 = [st[0], { part: "goal", text: "支持 3 倍速", source: { kind: "human", ref: `${k1} 意见` } }];
    const k2 = (await call(env, "intake_draft", { ...intakeBase, card: k1, kind: "requirement", title: "倍速", leads: [l], intent: { statements: st2, readiness: "ready", reason: "按意见改" } }, A)).data.card;
    const g = (await call(env, "card_get", { card: k2 }, HUMAN)).data;
    expect(g.start.rewrite).toMatchObject({ of: k1, reason: "3 倍速也要", removed: [{ text: "不做 3 倍速" }], added: [{ text: "支持 3 倍速" }], changed: [], same: 1, seen: true });
  });
});

describe("L-36：plan_submit 的 asks 认立项卡、开始门卡", () => {
  it("立项卡确认建成的任务，方案档案 asks 填立项卡号不报错", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "弹幕字号", source_type: "conversation" })).data.code;
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "弹幕字号", leads: [l] }, A)).data.card;
    const ok = await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN);
    const ref = ok.data.effects.task as string;
    const p = await call(env, "plan_submit", { task: ref, body: "方案", impact_paths: ["src/a/**"], asks: [k] }, A);
    expect(p.data.version).toBeGreaterThan(0);
    expect(await raw(env, "plan_submit", { task: ref, body: "方案", impact_paths: ["src/a/**"], asks: ["K-9999"] }, A)).toMatchObject({ ok: false, code: "bad_input" });
  });
});
