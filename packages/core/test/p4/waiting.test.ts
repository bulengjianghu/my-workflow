import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boardOf, type BoardInput } from "../../src/modules/task/board.ts";
import { releaseStateOf, reviewSummaryOf } from "../../src/modules/task/release-state.ts";
import type { AttnCard } from "../../src/modules/task/release.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * P4（第 17 版 X1 / X2；落地文档第 4 节 P4）：
 * - 任务看板记录 board：任务阶段、门结论、当前待办分开存；任务列表一行、「等你」、角标都读它；
 * - waiting_list：按两道门分组（放行门 → 开始门 → 智能体自建 → 停在对话里等你·只读），标题计数 = 各组之和，单位「件」，按钮是动作词；
 * - 退回重写、叫停、回开始门待答、停在对话里等你在列表里看得到；
 * - intake_draft 用 link 并入已开工的任务 = 在那个任务上发回开始门提案（和 lead_merge 一致）；
 * - 时间线人和门上的事从 event 表生成。
 */

let env: TestEnv;
const now = new Date("2026-11-19T10:00:00Z");
const tick = (min = 1) => (env.clock.now = new Date(env.clock.now.getTime() + min * 60000));
const view = async (ref: string) => (await call(env, "task_get", { task: ref, detail: "full" }, HUMAN)).data;

const ready = (ref: string) => ({
  line: "切后台回来不黑屏",
  statements: [
    { part: "now", text: "切后台 20 秒回来黑屏", source: { kind: "issue", ref } },
    { part: "goal", text: "切回来 1 秒内恢复播放", source: { kind: "issue", ref } },
    { part: "done", text: "iPhone 切后台 20 秒 ×5 都恢复", source: { kind: "issue", ref } },
  ],
  readiness: "ready",
  reason: "issue 写清了",
});
const needsAlign = (ref: string) => ({
  ...ready(ref),
  statements: [
    { part: "now", text: "切后台 20 秒回来黑屏", source: { kind: "issue", ref } },
    { part: "goal", text: "切回来 1 秒内恢复播放", source: { kind: "inferred" } },
    { part: "done", text: "iPhone 切后台 20 秒 ×5 都恢复", source: { kind: "inferred" } },
  ],
  readiness: "needs_alignment",
  reason: "issue 没写怎么验",
});

/* ───────── 纯函数：board ───────── */

const card = (o: Partial<AttnCard> = {}): AttnCard => ({
  id: "d1", type: "agent", group: "dev", what: "指向已有任务时也并入", agreed: "不改", actual: "并入", why: "假成功", impact: null,
  reach: "被并入的任务", worst: "并错", fallback: "没有", back_cost: "约 30 分钟", verify: { claim: "并入", refs: ["check:C1"] }, asked: null, anchor: "m", gix: [], explained: true, ...o,
});
const rsBase = {
  status: "open", mr: { iid: 1, state: "opened" }, gate: { state: "pass", mr_iid: 1, head_sha: "abc", judged_head_sha: "abc", missing: [] }, cards: [] as AttnCard[],
  checks: [{ code: "C1", name: "并入", when: "pre_merge", state: "pass", head_run: { status: "pass", commit: "abc" } }],
  checksSummary: { passed: 1, total: 1 }, regressions: [], review: reviewSummaryOf({ rounds: 1, findings: [], regressions: [], lastRun: null }), rejects: [], agent: "codex", now: "做完", title: "t",
};
const input = (o: Partial<BoardInput> = {}): BoardInput => ({
  ref: "h5player#1", title: "黑屏", status: "open", status_reason: null, updated_at: "2026-11-19T09:00:00Z", release_since: "2026-11-19T09:30:00Z", has_open_mr: true,
  release: releaseStateOf(rsBase), start: { pending: null, rewriting: null }, contract: { status: "confirmed", status_label: "你确认过的" },
  backs: [], chat: { waiting: false, text: null, where_text: null, since: null, waited_minutes: null }, self: null, now: "做完", ...o,
});

describe("board（纯函数）：任务阶段、门结论、当前待办分开", () => {
  it("可以合、和约定一致 → 放行门「去合入」；有偏离 → 「审查偏离」，次行带补充说明；列表一行「等你合入」", () => {
    const b = boardOf(input(), now);
    expect(b.stage).toEqual({ k: "review", label: "审阅中" });
    expect(b.gate).toMatchObject({ k: "ok", main: "可以合", can_merge: true, dev: false });
    expect(b.todo).toHaveLength(1);
    expect(b.todo[0]).toMatchObject({ group: "release", kind: "release", act: "去合入", waited_minutes: 30, readonly: false });
    expect(b.row).toMatchObject({ g: "hum", label: "等你合入", line: "和约定一致" });
    const d = boardOf(input({ release: releaseStateOf({ ...rsBase, cards: [card()] }) }), now);
    expect(d.todo[0]).toMatchObject({ act: "审查偏离", dev: true });
    expect(d.todo[0]!.sub).toContain("有 1 处和约定不一样");
  });

  it("不能合：卡在智能体 → 不进等你、列表「不能合 · …」；卡在人 → 放行门「去处理」、列表「不能合 · 有项等你」", () => {
    const conflict = releaseStateOf({ ...rsBase, gate: { ...rsBase.gate, state: "fail", merge_check: { state: "conflict", target_branch: "main" }, missing: [{ kind: "merge", state: "conflict" }] } });
    const b = boardOf(input({ release: conflict }), now);
    expect(b.todo).toEqual([]);
    expect(b.row).toMatchObject({ g: "bad", label: "不能合 · 和主干冲突" });
    const human = releaseStateOf({ ...rsBase, gate: { ...rsBase.gate, state: "fail", missing: [{ kind: "review_run", state: "failed", reason: "审核者挂了", who: "human" }] } });
    const h = boardOf(input({ release: human }), now);
    expect(h.todo[0]).toMatchObject({ group: "release", act: "去处理" });
    expect(h.row).toMatchObject({ g: "hum", label: "不能合 · 有项等你" });
  });

  it("整单打回 / 打回某处 / 已合入 / 叫停：列表看得到，不进等你", () => {
    const rej = (scope: "whole" | "part") => ({ id: scope, scope, anchor: scope === "part" ? { kind: "deviation", ref: "d1", what: "那处" } : null, text: "先别做", reason: "other", consequence: null, at: "t", by: "human:x", finding: "open", withdrawn_at: null });
    const w = boardOf(input({ release: releaseStateOf({ ...rsBase, rejects: [rej("whole")] }) }), now);
    expect(w.row).toMatchObject({ g: "doing", label: "已整单打回" });
    expect(w.row.flags).toEqual([]); // 状态词已经说了，不重复列
    // 打回还在、但结论被别的事挡在前面时（比如可以合之外的情况），flags 里仍看得到打回
    const pw = boardOf(input({ release: { ...releaseStateOf({ ...rsBase, rejects: [rej("part")] }), k: "blocked", human: { needed: false, text: "", act: null } } as never }), now);
    expect(pw.row.flags).toContainEqual({ k: "reject", text: "你打回了 1 处" });
    expect(w.todo).toEqual([]);
    const p = boardOf(input({ release: releaseStateOf({ ...rsBase, rejects: [rej("part")] }) }), now);
    expect(p.row).toMatchObject({ g: "doing", label: "等撤出打回的那处" });
    const m = boardOf(input({ status: "merged", has_open_mr: false, release: releaseStateOf({ ...rsBase, status: "merged", mr: { iid: 1, state: "merged" } }) }), now);
    expect(m.stage.k).toBe("merged");
    expect(m.row).toMatchObject({ g: "merged", label: "已合入" });
    // gix#10020：已合入行的「为什么」只写何时合入、哪个合入请求，不再写检查项和提交号
    expect(m.row.line).toBe("合入请求没记下");
    const at = new Date(2026, 10, 18, 15, 30).toISOString();
    const m2 = boardOf(input({ status: "merged", has_open_mr: false, merged_mr: { iid: 10008, at }, release: releaseStateOf({ ...rsBase, status: "merged", mr: { iid: 10008, state: "merged" } }) }), now);
    expect(m2.row.line).toBe("11-18 合入 · !10008");
    // 联调 64 收尾复走 G-10：说明书类任务没有合入请求、凭描述提交收尾——写「完成」和收尾的那句，不写「合入请求没记下」
    const d = boardOf(input({ status: "done", has_open_mr: false, status_reason: "说明书改完：描述分支 fusion/walk 上的提交 bf215e82 带 GIX-Task: gix3#10004（智能体汇报）" } as never), now);
    expect(d.stage.k).toBe("merged");
    expect(d.row).toMatchObject({ g: "merged", label: "完成", line: "说明书改完：描述分支 fusion/walk 上的提交 bf215e82 带 GIX-Task: gix3#10004（智能体汇报）" });
    expect(m2.row.line).not.toMatch(/合入前检查|验的是|和约定/);
    expect(boardOf(input({ status: "merged", merged_mr: { iid: 7, at: null } }), now).row.line).toBe("已合入 · !7（合入时间没记下）");
    const s = boardOf(input({ status: "dropped", status_reason: "智能体自建，人叫停：范围外", self: { by: "agent:x", at: null, ack: { at: "t", by: "me" } } }), now);
    expect(s.stage).toEqual({ k: "closed", label: "已叫停" });
    expect(s.row).toMatchObject({ g: "closed", label: "已叫停", line: "智能体自建，人叫停：范围外" });
    expect(s.todo).toEqual([]);
  });

  it("回开始门待答 + 停在对话里等你：同时可以合时列表仍是「等你合入 · 回开始门待答」，两件事都进 flags；等你里各占一件", () => {
    const b = boardOf(
      input({
        backs: [{ code: "K-9", title: "C4 验收要改", case_label: "① 验收删了或改松了", status: "pending", asked_at: "2026-11-19T09:00:00Z", waited_minutes: 60 }],
        chat: { waiting: true, text: "停在对话里等你回答 · 等了 10 分钟", where_text: "去哪里答：Claude Code", since: "2026-11-19T09:50:00Z", waited_minutes: 10 },
      }),
      now,
    );
    expect(b.row.label).toBe("等你合入 · 回开始门待答");
    expect(b.row.flags.map((f) => f.k)).toEqual(["back", "chat"]);
    expect(b.todo.map((t) => `${t.group}:${t.act}`)).toEqual(["release:去合入", "start:去授权", "chat:看对话位置"]);
    expect(b.todo.find((t) => t.group === "chat")).toMatchObject({ readonly: true });
    expect(b.count).toBe(3);
    // gix#10031（L-102）：回开始门那一行标题以卡号开头，和立项卡那几行一样，人对着智能体说的 K-n 能找到它
    const bk = b.todo.find((t) => t.kind === "back")!;
    console.log(`[C1] 回开始门那一行标题：${bk.title}`);
    expect(bk.title.startsWith("K-9 ")).toBe(true);
    expect(bk.card).toBe("K-9");
  });
});

/* ───────── 接上真实工具 ───────── */

beforeAll(async () => {
  env = await createTestEnv("p4_waiting");
  await seedProject(env);
  for (const [iid, title] of [[601, "开始门待确认"], [602, "对话里等人"], [603, "回开始门待答"], [605, "退回重写"], [606, "已开工的任务被立项指向"], [607, "已合入"]] as const) {
    seedIssue(env, iid, { title });
    await call(env, "task_open", { task: `#${iid}` }, HUMAN); // 人发起的任务（智能体 task_claim 自动建的算自建）
  }
  // #601：issue 没写怎么验 → 开始门卡
  await call(env, "task_claim", { task: "#601", sessionId: "s601" }, agent("s601"));
  await call(env, "plan_submit", { task: "#601", phase: "start", intent: needsAlign("#601") }, agent("s601"));
  // #602：开工后停在对话里等人
  await call(env, "task_claim", { task: "#602", sessionId: "s602" }, agent("s602"));
  await call(env, "plan_submit", { task: "#602", phase: "start", intent: ready("#602") }, agent("s602"));
  await call(env, "chat_wait", { task: "#602", session_id: "s602", state: "waiting", question: "静音起播行吗？", where: { executor: "claude_code", session_name: "h5player#602" } }, agent("s602"));
  // #603：回开始门待答
  await call(env, "task_claim", { task: "#603", sessionId: "s603" }, agent("s603"));
  await call(env, "plan_submit", { task: "#603", phase: "start", intent: ready("#603") }, agent("s603"));
  await call(env, "start_back", {
    task: "#603", sessionId: "s603", case: "loosen", title: "s3 验收要改", targets: ["s3"], situation: "取不到证据",
    options: [
      { id: "A", label: "改成读电平", effect: "20 分钟", cons: "不等于人耳", after: "读电平曲线", edits: [{ id: "s3", mode: "rep", text: "读电平曲线无突跳" }] },
      { id: "B", label: "去掉", effect: "不等", cons: "没人验", after: "（删去）", edits: [{ id: "s3", mode: "del" }] },
    ],
    wrong_cost: "没合入前能改回", suggestion: { option: "A", reason: "有证据" },
  }, agent("s603"));
  // #604：智能体自建
  seedIssue(env, 604, { title: "智能体自建" });
  await call(env, "task_open", { task: "#604" }, agent("s604"));
  // #605：开始门卡整张退回重写
  await call(env, "task_claim", { task: "#605", sessionId: "s605" }, agent("s605"));
  await call(env, "plan_submit", { task: "#605", phase: "start", intent: needsAlign("#605") }, agent("s605"));
  // #606：已开工（没人看过的约定）
  await call(env, "task_claim", { task: "#606", sessionId: "s606" }, agent("s606"));
  await call(env, "plan_submit", { task: "#606", phase: "start", intent: ready("#606") }, agent("s606"));
});
afterAll(() => env.cleanup());

describe("waiting_list：按两道门分组，计数 = 各组之和", () => {
  it("开始门（issue 开始门 · 看验收 / 回开始门 · 去授权 / 立项卡 · 看立项）→ 智能体自建 · 去处理 → 停在对话里等你 · 只读", async () => {
    const card605 = (await view("#605")).board.todo[0].card as string;
    await call(env, "card_decide", { card: card605, decision: "revise", reason: "done 写得不对，重写", via: "ui" }, HUMAN);
    const l = (await call(env, "lead_record", { kind: "requirement", text: "倍速菜单加 0.75 倍", source_type: "conversation", new: true }, HUMAN)).data.code;
    const intake = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "倍速 0.75", leads: [l] }, agent("U"))).data.card;
    tick(5);
    const w = (await call(env, "waiting_list", {}, HUMAN)).data;
    expect(w.groups.map((g: { label: string }) => g.label)).toEqual(["放行门", "开始门", "说明书", "智能体自建", "停在对话里等你"]);
    const by = Object.fromEntries(w.groups.map((g: { id: string; items: Array<{ task: string | null; card: string | null; act: string; kind: string; readonly: boolean }> }) => [g.id, g.items]));
    expect(by.release).toEqual([]);
    expect(by.start.map((x: { kind: string; act: string; task: string | null }) => `${x.kind}:${x.act}:${x.task}`).sort()).toEqual(["back:去授权:h5player#603", "intake:看立项:null", "start:看验收:h5player#601"]);
    expect(by.start.find((x: { kind: string }) => x.kind === "intake").card).toBe(intake);
    expect(by.self.map((x: { task: string; act: string }) => `${x.task}:${x.act}`)).toEqual(["h5player#604:去处理"]);
    expect(by.chat).toHaveLength(1);
    expect(by.chat[0]).toMatchObject({ task: "h5player#602", act: "看对话位置", readonly: true });
    expect(by.chat[0].sub).toContain("去哪里答");
    // 发问两组没有了；计数 = 各组之和，写明单位
    expect(w.groups.map((g: { id: string }) => g.id)).not.toContain("ask");
    expect(w.total).toBe(w.groups.reduce((n: number, g: { count: number }) => n + g.count, 0));
    expect(w.total).toBe(5);
    expect(w.unit).toBe("件");
    expect(w.text).toBe("等你 5 件：开始门 3 · 智能体自建 1 · 停在对话里等你 1");
    // 等你里每一件都出自任务的看板记录（同一份）
    for (const ref of ["#601", "#602", "#603", "#604"]) {
      const v = await view(ref);
      for (const t of v.board.todo) expect(w.groups.flatMap((g: { items: Array<{ id: string }> }) => g.items.map((x) => x.id))).toContain(t.id);
    }
  });

  it("任务列表一行：开始门 · 等你确认 / 停在对话里等你回答 / 进行中 · 回开始门待答 / 开始门 · 智能体在重写 / 已叫停", async () => {
    const row = async (ref: string) => (await view(ref)).board.row;
    expect(await row("#601")).toMatchObject({ g: "hum", label: "开始门 · 等你确认" });
    expect(await row("#602")).toMatchObject({ g: "hum", label: "停在对话里等你回答" });
    const r603 = await row("#603");
    expect(r603).toMatchObject({ g: "hum", label: "进行中 · 回开始门待答" });
    expect(r603.line).toContain("s3 验收要改");
    expect(r603.flags).toEqual([]);
    const v605 = await view("#605");
    expect(v605.board.stage).toEqual({ k: "rewrite", label: "开始门 · 智能体在重写" });
    expect(v605.board.row).toMatchObject({ g: "doing", label: "开始门 · 智能体在重写" });
    expect(v605.board.todo).toEqual([]);
    // 叫停
    await call(env, "task_self_made_ack", { task: "#604", decision: "stop", reason: "范围外的小事，录线索" }, HUMAN);
    const v604 = await view("#604");
    expect(v604.board.row).toMatchObject({ g: "closed", label: "已叫停" });
    expect(v604.board.todo).toEqual([]);
    // gix#10020：已合入（合入请求记了合入时间）→ 「为什么」写何时合入、哪个合入请求
    const t607 = (await env.db.query<{ id: string; project_id: string }>("select id, project_id from task where issue_iid = 607")).rows[0]!;
    const mergedAt = new Date(2026, 10, 18, 15, 30);
    await env.db.query("insert into task_mr(project_id, mr_iid, task_id, source_branch, state, merged_at) values ($1, 10008, $2, 'gix/607', 'merged', $3)", [t607.project_id, t607.id, mergedAt]);
    await env.db.query("update task set status = 'merged' where id = $1", [t607.id]);
    expect((await view("#607")).board.row).toMatchObject({ g: "merged", label: "已合入", line: "11-18 合入 · !10008" });
    expect(v604.process.timeline.at(-1)).toMatchObject({ kind: "status", text: "叫停：智能体自建，人叫停：范围外的小事，录线索" });
    // 摘要也带同一份
    expect((await call(env, "task_get", { task: "#603" }, HUMAN)).data.board.row.label).toBe("进行中 · 回开始门待答");
    expect((await call(env, "waiting_list", { project: "h5player" }, HUMAN)).data.total).toBe(4);
  });
});

describe("intake_draft link 指向已开工的任务：发回开始门提案，不直接并（P2-D9 的尾巴）", () => {
  it("线索不并、任务范围不变；那个任务上多一笔 ③ 提案，等你里「去授权」；授权「并入」后才并", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "切回来也要恢复字幕", source_type: "conversation", new: true }, HUMAN)).data.code;
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "字幕恢复", leads: [l], scope: { do: ["切回来恢复字幕"], not: [] }, issue: { mode: "link", main: 606 } }, agent("U"));
    expect(r.data.merged_into).toBeNull();
    expect(r.data.back).toMatchObject({ task: "h5player#606" });
    expect(r.next).toMatchObject({ waiting_on: "human" });
    expect(r.data.skipped_reason).toContain("已开工");
    expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("pending");
    const v = await view("#606");
    const b = v.back_to_start.find((x: { code: string }) => x.code === r.data.back.card);
    expect(b).toMatchObject({ status: "pending", case: "scope" });
    expect(v.board.todo.map((x: { act: string }) => x.act)).toContain("去授权");
    // 待授权期间线索不能并到别处
    expect(await raw(env, "lead_merge", { leads: [l], task: "#602" }, agent("U"))).toMatchObject({ ok: false });
    await call(env, "card_decide", { card: r.data.back.card, decision: "confirm", answers: { q: "A" }, via: "ui" }, HUMAN);
    expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("merged");
    const v2 = await view("#606");
    const kinds = v2.process.timeline.map((x: { kind: string }) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(["back_open", "back_authorize", "scope_append"]));
  });
});

describe("时间线：人和门上的事从 event 表生成", () => {
  it("确认、退回重写、对话里等人 / 继续都带事件号，按发生先后排；事件没有就不出现", async () => {
    // #601：开始门确认
    const c601 = (await view("#601")).board.todo[0].card as string;
    tick();
    await call(env, "card_decide", { card: c601, decision: "confirm", via: "ui" }, HUMAN);
    tick();
    await call(env, "chat_wait", { task: "#602", session_id: "s602", state: "resumed", answer: "行，静音起播", source: "hook" }, agent("s602"));
    const v601 = await view("#601");
    const tl601 = v601.process.timeline.filter((x: { event?: string }) => x.event);
    expect(tl601.map((x: { kind: string }) => x.kind)).toContain("start_confirm");
    expect(v601.board.stage.k).not.toBe("start");
    const v602 = await view("#602");
    const tl602 = v602.process.timeline.filter((x: { kind: string }) => x.kind.startsWith("chat_"));
    expect(tl602.map((x: { kind: string; text: string }) => `${x.kind}:${x.text}`)).toEqual(["chat_wait:停在对话里等人回答：静音起播行吗？", "chat_resume:已继续：行，静音起播"]);
    expect(tl602.every((x: { event?: string }) => !!x.event)).toBe(true);
    const v605 = await view("#605");
    expect(v605.process.timeline.find((x: { kind: string }) => x.kind === "start_revise")).toMatchObject({ text: expect.stringContaining("整张退回重写") });
    // 事件节点数 = 这些动作在 event 表里的条数（没有就不出现，不从别的表补）
    const n = (await env.db.query("select count(*)::int as n from event where payload->>'task_id' = (select id::text from task where issue_iid = 602) and action = 'chat.wait'")).rows[0].n;
    expect(n).toBe(2);
    const sorted = [...v602.process.timeline].sort((a: { at: string }, b: { at: string }) => Date.parse(a.at) - Date.parse(b.at));
    expect(v602.process.timeline.map((x: { at: string }) => x.at)).toEqual(sorted.map((x: { at: string }) => x.at));
  });
});
