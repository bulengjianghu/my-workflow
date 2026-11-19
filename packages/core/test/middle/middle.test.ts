import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 中间第 17 版（落地文档 P2，M1–M7，验收项 a）：
 * - 中途问人在对话里问，GIX 只记「停在对话里等你回答 · 等了多久 · 去哪里答」；钩子采原话；耗时切片的「等人」从这里算；
 * - 回开始门：待授权提案（五种情况、改前改后、四段出题）→ 授权追加一版约定（来历你确认过的、注明来自哪张卡）→ 新验收没有这一版的通过记录不能合；
 *   放行门对照一句话「你已授权」；没答就按原约定合入 → 作废，时间线留发起和作废；
 * - 线索并入在做的任务 = 那个任务的提案；免审；叫停。
 */

let env: TestEnv;
const GL = "web/h5player";
const head = "d".repeat(40);
const S = "sess-517";
const A = agent(S);
const tick = (min = 1) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));
const view = async (ref = "#517") => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data;

const intent517 = {
  line: "起播时声音用 0.5 秒从无到设定音量，不再一出声就很响",
  statements: [
    { part: "now", text: "起播一出声就是设定音量，弱网下 Android 偶发爆音", source: { kind: "issue", ref: "#517" } },
    { part: "goal", text: "起播时声音用 0.5 秒渐入", source: { kind: "issue", ref: "#517" } },
    { part: "out", text: "暂停再播不渐入", source: { kind: "issue", ref: "#517" } },
    { part: "done", text: "Android 弱网下起播不爆音 ×5：录外放声音，人听有没有爆音", source: { kind: "issue", ref: "#517" } },
  ],
  readiness: "ready",
  reason: "issue 写清了",
};

const back517 = {
  task: "#517",
  sessionId: S,
  case: "loosen",
  title: "C4 Android 起播爆音：GIX 取不到证据，验收要改",
  targets: ["s4"],
  situation: "真机平台只能录音频输出的电平，录不了外放声音，GIX 取不到这项证据；能听的人这周不在。",
  options: [
    {
      id: "A", label: "改成读电平曲线", effect: "改作业脚本约 20 分钟，跑 5 次约 15 分钟", pros: "还是有独立证据", cons: "电平平滑不等于人耳听不到爆音",
      after: "C4 · Android 弱网下起播不爆音 ×5：真机平台录电平曲线，0.5 秒内单调升到设定值、没有超过 3 dB 的突跳",
      edits: [{ id: "s4", mode: "rep", text: "Android 弱网下起播不爆音 ×5：真机平台录电平曲线，0.5 秒内单调升到设定值、没有超过 3 dB 的突跳" }],
      checks: { upsert: [{ code: "C1", name: "Android 起播电平曲线无突跳 ×5", category: "manual", criteria: { text: "电平曲线 0.5 秒内单调升到设定值，无 >3dB 突跳" } }] },
    },
    { id: "B", label: "这项去掉", effect: "C4 不再等", cons: "Android 上没人验；验收变松了", after: "（删去 C4）Android 起播爆音这次不验", edits: [{ id: "s4", mode: "del" }], checks: { remove: ["C1"] } },
  ],
  wrong_cost: "选 A 而曲线判不准，最坏漏掉少数机型；选 B 以后想补要再回开始门。没合入前都能改回",
  suggestion: { option: "A", reason: "爆音几乎都出在音量突跳，曲线能看出来" },
};

beforeAll(async () => {
  env = await createTestEnv("middle_v17");
  await seedProject(env);
  seedIssue(env, 517, { title: "起播音量渐入" });
  await call(env, "task_open", { task: "#517" });
  await call(env, "task_claim", { task: "#517", sessionId: S }, A);
  await call(env, "plan_submit", { task: "#517", phase: "start", intent: intent517 }, A);
  await call(env, "checks_upsert", { task: "#517", checks: [{ name: "Android 起播不爆音 ×5", category: "manual", criteria: { text: "人听外放" } }] }, A);
});
afterAll(() => env.cleanup());

describe("M1 对话里问答：GIX 只记状态、等了多久、去哪里答", () => {
  it("chat_wait waiting → 任务等你；视图有「停在对话里等你回答 · 等了多久」和去哪里答；不出卡", async () => {
    tick();
    const r = await call(env, "chat_wait", { task: "#517", session_id: S, state: "waiting", question: "出声许可能不能先按静音起播？", where: { who: "dev-a 的 MacBook", executor: "claude_code", session_name: "h5player#517 渐入" } }, A);
    expect(r.data).toMatchObject({ recorded: true, state: "waiting", changed: true });
    tick(25);
    const v = await view();
    expect(v.state).toBe("waiting_human");
    expect(v.chat_wait).toMatchObject({ waiting: true, waited_minutes: 25, text: "停在对话里等你回答 · 等了 25 分钟", where: { who: "dev-a 的 MacBook", executor: "claude_code", session: "h5player#517 渐入" } });
    expect(v.chat_wait.where_text).toBe("去哪里答：dev-a 的 MacBook · Claude Code · 会话「h5player#517 渐入」");
    // 摘要是转述（智能体记的）
    expect(v.chat_wait.question).toMatchObject({ text: "出声许可能不能先按静音起播？", quoted: false });
    expect(v.next.text).toContain("停在对话里等你回答");
    // 不出卡：等你里没有这个任务的卡
    expect((await call(env, "card_list", {}, HUMAN)).data.cards.filter((c: { task: string }) => c.task === "h5player#517")).toEqual([]);
    // 摘要 / 列表一行
    const s = (await call(env, "task_get", { task: "#517" }, HUMAN)).data;
    expect(s.chat_wait).toMatchObject({ text: "停在对话里等你回答 · 等了 25 分钟" });
    const row = (await call(env, "task_list", {}, HUMAN)).data.tasks.find((t: { ref: string }) => t.ref === "h5player#517");
    expect(row.chat_wait).toMatchObject({ waited_minutes: 25 });
  });

  it("钩子按会话补原话（不带任务）；人答了钩子记「已继续」和回答原话；耗时切片的等人从这里算", async () => {
    const q = await call(env, "chat_wait", { session_id: S, question: "出声许可：先按静音起播，等你点开声音再渐入，行吗？", source: "hook" }, A);
    expect(q.data).toMatchObject({ recorded: true, task: "h5player#517" });
    let v = await view();
    expect(v.chat_wait.question).toMatchObject({ text: "出声许可：先按静音起播，等你点开声音再渐入，行吗？", quoted: true });
    tick(5);
    await call(env, "chat_wait", { session_id: S, state: "resumed", answer: "可以，静音起播", source: "hook" }, A);
    // 智能体再报一次 resumed 不重复记
    const again = await call(env, "chat_wait", { task: "#517", session_id: S, state: "resumed", answer: "人说可以静音起播" }, A);
    expect(again.data.changed).toBe(false);
    v = await view();
    expect(v.chat_wait).toMatchObject({ waiting: false, state: "resumed", text: null });
    expect(v.state).not.toBe("waiting_human");
    expect(v.chat_wait.history[0]).toMatchObject({ answer: { text: "可以，静音起播", quoted: true } });
    const kinds = v.process.timeline.map((x: { kind: string }) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(["chat_wait", "chat_resume"]));
    // 等人 30 分钟（25 + 5）计入 human.ask_ms
    expect(v.process.summary.slices.human.ask_ms).toBe(30 * 60000);
    // 只追加
    expect(String(await env.db.query("update chat_wait set text = 'x'").catch((e: Error) => e))).toContain("只追加");
  });

  it("和 GIX 任务无关的会话不记", async () => {
    expect((await call(env, "chat_wait", { session_id: "nobody", state: "waiting" }, agent("nobody"))).data).toMatchObject({ recorded: false });
  });

  it("ask_human 仍可用（旧会话不报错），但返回提示改走对话 + chat_wait", async () => {
    seedIssue(env, 900);
    await call(env, "task_open", { task: "#900" });
    const r = await call(env, "ask_human", { task: "#900", question: "旧会话发问", why_human: "x", mode: "proceeding", options: [{ id: "a", label: "a" }], suggestion: { option: "a", reason: "r" } }, A);
    expect(r.data.notice).toContain("chat_wait");
  });
});

describe("M2–M5 回开始门：提案 → 授权 → 约定追加一版 → 合入判定；另一个提案没答就合入 → 作废", () => {
  let k1 = "";
  let k2 = "";
  it("提案校验：改别的任务 / 不存在的条文 → bad_input；建议不在选项里 → bad_input；少于两个选项 → 入参错", async () => {
    expect(await raw(env, "start_back", { ...back517, options: back517.options.map((o) => ({ ...o, edits: [{ id: "s9", mode: "del" }] })) }, A)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "start_back", { ...back517, suggestion: { option: "Z", reason: "x" } }, A)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "start_back", { ...back517, options: [back517.options[0]] }, A)).toMatchObject({ ok: false });
    // 检查项只认本任务的
    const other = { ...back517, options: [{ ...back517.options[1]!, checks: { remove: ["C9"] } }, back517.options[0]!] };
    expect(await raw(env, "start_back", other, A)).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("发起：进「等你」（不让任务停下）；卡上有哪一种情况、改前改后、四段出题；不预选", async () => {
    tick();
    const r = await call(env, "start_back", back517, A);
    k1 = r.data.card;
    expect(r.data).toMatchObject({ status: "pending", case: "loosen" });
    const g = (await call(env, "card_get", { card: k1 }, HUMAN)).data;
    expect(g).toMatchObject({ type: "back", type_label: "回开始门", status: "pending", decided: null });
    expect(g.back).toMatchObject({ status: "pending", status_label: "待答", case_label: "① 验收删了，或改松了", before: [{ id: "s4", text: intent517.statements[3]!.text, origin: "agent" }] });
    expect(g.back.after.A.text).toContain("电平曲线");
    expect(g.questions[0]).toMatchObject({ situation: back517.situation, wrong_cost: back517.wrong_cost, suggestion: back517.suggestion });
    expect(g.questions[0].options.map((o: { id: string; effect: string; cons: string }) => [o.id, !!o.effect, !!o.cons])).toEqual([["A", true, true], ["B", true, true]]);
    expect(g.start_contract.status).toBe("unreviewed");
    const v = await view();
    expect(v.state).not.toBe("waiting_human"); // 待答期间智能体照原约定做
    expect(v.back_to_start).toEqual([expect.objectContaining({ code: k1, status: "pending" })]);
    expect(v.next.text).toContain(`回开始门 ${k1} 等人授权`);
    expect(v.release_state.notes.join("")).toContain(`回开始门 ${k1} 待你授权`);
    expect((await call(env, "card_list", {}, HUMAN)).data.cards.map((c: { code: string }) => c.code)).toContain(k1);
    // 另一笔（③ 范围变了），稍后没答就合入
    const r2 = await call(env, "start_back", {
      ...back517, case: "scope", title: "要不要顺手把暂停再播也做成渐入", targets: ["s3"],
      options: [
        { id: "A", label: "也做", effect: "多半天", cons: "范围变大", after: "暂停再播也渐入", edits: [{ id: "s3", mode: "rep", part: "goal", text: "暂停再播也渐入" }] },
        { id: "B", label: "不做", effect: "照原约定", cons: "暂停再播仍直接出声", after: "（不变）", edits: [] },
      ],
      suggestion: { option: "B", reason: "范围外" },
    }, A);
    k2 = r2.data.card;
  });

  it("交方案、建合入请求、门绿：可以合（回开始门待答不挡合入）", async () => {
    await call(env, "plan_submit", { task: "#517", body: "渐入", impact_paths: ["src/**"], outcome: "起播渐入", explain_html: minimalExplainHtml({ summary: "x" }) }, A);
    env.deps.ports.gitlab.seedMr(GL, { iid: 517, sha: head, source_branch: "feat/517" });
    env.deps.ports.gitlab.seedMrChanges(GL, 517, ["src/a.ts"]);
    await call(env, "round_report", { task: "#517", sessionId: S, done: "实现", mr_iid: 517, head_sha: head }, A);
    await call(env, "evidence_fetch", { project: "h5player", task: "#517", source: "manual", check: "C1", outcome: "pass", quote: "听过了", commit: head }, HUMAN);
    tick();
    expect((await call(env, "gate_check", { project: "h5player", mr_iid: 517, auto_fetch: false })).data.result).toBe("pass");
    const v = await view();
    expect(v.release_state).toMatchObject({ k: "ok", can_merge: true });
    expect(v.release_state.back.pending.map((b: { code: string }) => b.code)).toEqual([k1, k2]);
  });

  it("授权：约定追加一版（改了的来历 you、注明来自 K-n）；改过判据的验收没有这一版的通过记录 → 门重判、不能合", async () => {
    tick(10);
    // 只能选一个选项；不能退回 / 不做
    expect(await raw(env, "card_decide", { card: k1, decision: "reject", reason: "x", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "card_decide", { card: k1, decision: "confirm", via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "need_answer" });
    const r = await call(env, "card_decide", { card: k1, decision: "confirm", answers: { q: "A" }, via: "ui" }, HUMAN);
    expect(r.data.effects).toMatchObject({ option: "A", checks: { updated: ["C1"] } });
    expect(r.next.text).toContain("C1 要有这一版的通过记录才能合");
    const v = await view();
    // 约定：只有一份；s4 改了，来历 you、注明来自 K-n；其余仍是开工时智能体的理解
    expect(v.start_contract).toMatchObject({ status: "unreviewed", amended: [expect.objectContaining({ card: k1 })] });
    const s4 = v.start_contract.items.find((x: { id: string }) => x.id === "s4");
    expect(s4).toMatchObject({ origin: "you", auth: k1, was: intent517.statements[3]!.text, source: { kind: "human", ref: `${k1} 授权（回开始门）` } });
    expect(v.start_contract.items.find((x: { id: string }) => x.id === "s1").origin).toBe("agent");
    expect(v.start_contract.history.map((h: { kind: string }) => h.kind)).toEqual(["amend"]);
    // 合入判定：C1 判据改了，旧证据不算 → 不能合
    expect(v.release_state).toMatchObject({ k: "blocked", can_merge: false, blocker: { kind: "check" } });
    expect(v.release_state.sub).toContain("C1");
    // 放行门对照：授权过的一句话带过，不算和约定不一样
    const auth = v.brief.attention.cards.filter((c: { group: string }) => c.group === "authorized");
    expect(auth).toEqual([expect.objectContaining({ asked: k1, what: back517.title, actual: back517.options[0]!.after })]);
    expect(v.release_state.deviations).toMatchObject({ n: 0, authorized: 1 });
    // 所有页面同一份：提案状态
    expect(v.back_to_start.find((b: { code: string }) => b.code === k1)).toMatchObject({ status: "authorized", status_label: "已授权 · 选了 A「改成读电平曲线」", answer: { option: "A" } });
    expect((await call(env, "card_get", { card: k1 }, HUMAN)).data.back.status).toBe("authorized");
    // 已授权的卡不能再答
    expect(await raw(env, "card_decide", { card: k1, decision: "confirm", answers: { q: "B" }, via: "cli" }, HUMAN)).toMatchObject({ ok: false, code: "card_not_pending" });
    // 授权不改写已发生的运行（固化的运行范围还在）
    expect(v.run_scopes.length).toBeGreaterThan(0);
  });

  it("新验收有这一版的通过记录后才能合；另一个提案没答就合入 → 自动作废，时间线留发起和作废", async () => {
    await call(env, "evidence_fetch", { project: "h5player", task: "#517", source: "manual", check: "C1", outcome: "pass", quote: "看了电平曲线", commit: head }, HUMAN);
    tick();
    const gg = await call(env, "gate_check", { project: "h5player", mr_iid: 517, auto_fetch: false });
    expect(gg.data.result).toBe("pass");
    let v = await view();
    expect(v.release_state).toMatchObject({ k: "ok", can_merge: true });
    // 模拟人在 GitLab 点合入 → 对账
    const mr = await env.deps.ports.gitlab.getMr(GL, 517);
    env.deps.ports.gitlab.seedMr(GL, { ...mr!, iid: 517, state: "merged", merged_at: env.clock.now.toISOString(), merge_commit_sha: "f".repeat(40) } as never);
    await reconcileAll(env.deps, {}, { project: "h5player" });
    v = await view();
    expect(["merged", "done"]).toContain(v.status);
    const b2 = v.back_to_start.find((b: { code: string }) => b.code === k2);
    expect(b2).toMatchObject({ status: "void", status_label: "已作废", void: { why: "按原约定合入，没答的回开始门自动作废" } });
    expect(b2.void.at).toBeTruthy();
    const tl = v.process.timeline.filter((x: { card?: string }) => x.card === k2).map((x: { kind: string }) => x.kind);
    expect(tl).toEqual(["back_open", "back_void"]);
    expect(v.process.timeline.some((x: { kind: string; card?: string }) => x.kind === "back_authorize" && x.card === k1)).toBe(true);
    expect((await call(env, "card_list", {}, HUMAN)).data.cards.map((c: { code: string }) => c.code)).not.toContain(k2);
    expect(v.release_state.back.pending).toEqual([]);
  });

  it("开始门还没确认完 / 关了的任务不能发提案", async () => {
    expect(await raw(env, "start_back", back517, A)).toMatchObject({ ok: false, code: "task_closed" });
    seedIssue(env, 901);
    await call(env, "task_open", { task: "#901" });
    expect(await raw(env, "start_back", { ...back517, task: "#901" }, A)).toMatchObject({ ok: false, code: "no_contract" });
  });
});

describe("确认过的约定被授权改过：仍是「你确认过的」；撤销确认时以授权后的条文出新开始门卡", () => {
  it("confirm → start_back → 授权 → status confirmed、amended 一条；start_revoke 的新卡带授权后的条文", async () => {
    seedIssue(env, 312, { title: "切后台回来卡住" });
    await call(env, "task_open", { task: "#312" });
    const st = await call(env, "plan_submit", { task: "#312", phase: "start", intent: { ...intent517, readiness: "needs_alignment", reason: "验收是推断", statements: intent517.statements.map((x) => (x.part === "done" ? { ...x, source: { kind: "inferred" } } : x)) } }, A);
    await call(env, "card_decide", { card: st.data.start_card, decision: "confirm", via: "ui" }, HUMAN);
    const k = (await call(env, "start_back", { ...back517, task: "#312", options: back517.options.map((o) => ({ ...o, checks: undefined })) }, A)).data.card;
    tick();
    await call(env, "card_decide", { card: k, decision: "confirm", answers: { q: "B" }, via: "chat", humanQuote: "这项去掉吧" }, A);
    const v = await view("#312");
    expect(v.start_contract).toMatchObject({ status: "confirmed", confirmed_by: "human:qingkong", card: st.data.start_card, amended: [expect.objectContaining({ card: k })] });
    expect(v.start_contract.items.find((x: { id: string }) => x.id === "s4")).toBeUndefined();
    expect(v.start_contract.history.map((h: { kind: string }) => h.kind)).toEqual(["confirm", "amend"]);
    // 授权后对照基线从授权那版起：授权的改动不再算「任务模型改过」
    expect(v.brief.attention.cards.filter((c: { group: string }) => c.group === "dev")).toEqual([]);
    expect((await call(env, "card_get", { card: k }, HUMAN)).data.decided.quote).toBe("这项去掉吧");
    const rv = await call(env, "start_revoke", { task: "#312", via: "ui", reason: "重新看" }, HUMAN);
    const g = (await call(env, "card_get", { card: rv.data.card }, HUMAN)).data;
    expect(g.start.items.map((x: { text: string }) => x.text)).not.toContain(intent517.statements[3]!.text);
  });
});

describe("M3 线索并入在做的任务：在那个任务上发提案，授权「并入」后才并", () => {
  it("lead_merge → 回开始门提案（③）；线索仍待立项、不能再并别处；授权 A → 线索已并入、约定加一条", async () => {
    seedIssue(env, 10011, { title: "线索到任务的入口" });
    await call(env, "task_open", { task: "#10011" });
    await call(env, "plan_submit", { task: "#10011", phase: "start", intent: { statements: [{ part: "goal", text: "把线索到任务这条路的断点补上", source: { kind: "issue", ref: "#10011" } }], readiness: "ready", reason: "x" } }, A);
    const lead = (await call(env, "lead_record", { kind: "requirement", text: "把线索并进在做的任务以后，正在做的智能体根本不知道范围多了一条。", source_type: "conversation", new: true }, HUMAN)).data.code;
    const m = await call(env, "lead_merge", { task: "#10011", leads: [lead] }, HUMAN);
    expect(m.data).toMatchObject({ pending_authorization: true, back: expect.stringMatching(/^K-\d+$/) });
    expect(m.next.text).toContain("回开始门");
    expect((await call(env, "lead_get", { lead }, HUMAN)).data.status).toBe("pending");
    const g = (await call(env, "card_get", { card: m.data.back }, HUMAN)).data;
    expect(g.back).toMatchObject({ case: "scope", lead: { leads: [lead] } });
    expect(g.questions[0].suggestion.option).toBe("B");
    // 待授权期间不能并到别处
    seedIssue(env, 10012);
    await call(env, "task_open", { task: "#10012" });
    expect(await raw(env, "lead_merge", { task: "#10012", leads: [lead] }, HUMAN)).toMatchObject({ ok: false, code: "lead_not_pending" });
    await call(env, "card_decide", { card: m.data.back, decision: "confirm", answers: { q: "A" }, via: "ui" }, HUMAN);
    expect((await call(env, "lead_get", { lead }, HUMAN)).data.status).toBe("merged");
    const v = await view("#10011");
    expect(v.start_contract.items.filter((x: { auth?: string }) => x.auth === m.data.back)).toEqual([expect.objectContaining({ part: "goal", origin: "you" })]);
  });
});

describe("M7 免审 / M6 叫停", () => {
  it("review_skip：审核摘要「智能体判断任务很简单，免了」带理由；方案动到代码时提示常规任务要审", async () => {
    seedIssue(env, 511, { title: "更新接入文档" });
    await call(env, "task_open", { task: "#511" });
    await call(env, "plan_submit", { task: "#511", body: "x", impact_paths: ["docs/接入.md"], explain_html: minimalExplainHtml({ summary: "x" }) }, A);
    const r = await call(env, "review_skip", { task: "#511", reason: "只改接入文档的一节，没有代码改动" }, A);
    expect(r.data.hint).toBeUndefined();
    const v = await view("#511");
    expect(v.review_summary).toMatchObject({ state: "waived", waived_by: "agent", waive_reason: "只改接入文档的一节，没有代码改动", text: "智能体判断任务很简单，免了" });
    expect(v.process.timeline.some((x: { kind: string }) => x.kind === "review_skip")).toBe(true);
    expect((await call(env, "task_get", { task: "#511" }, HUMAN)).data.review_summary.state).toBe("waived");
    const c = await call(env, "review_skip", { task: "#10011", reason: "很简单" }, A);
    expect(c.data.hint ?? "").toBe("");
    seedIssue(env, 512);
    await call(env, "task_open", { task: "#512" });
    await call(env, "plan_submit", { task: "#512", body: "x", impact_paths: ["src/player.ts"], explain_html: minimalExplainHtml({ summary: "x" }) }, A);
    expect((await call(env, "review_skip", { task: "#512", reason: "很简单" }, A)).data.hint).toContain("常规任务都要审");
  });

  it("智能体自建任务：叫停要写理由，后果写清（任务改为不做、改动不合入）", async () => {
    seedIssue(env, 600, { title: "智能体发现的小问题" });
    await call(env, "task_open", { task: "#600" }, A);
    expect(await raw(env, "task_self_made_ack", { task: "#600", decision: "stop" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    const r = await call(env, "task_self_made_ack", { task: "#600", decision: "stop", reason: "不值得做" }, HUMAN);
    expect(r.data).toMatchObject({ status: "dropped", stopped: true });
    expect(r.next.text).toContain("已叫停");
    expect(r.next.text).toContain("改动不合入");
  });
});
