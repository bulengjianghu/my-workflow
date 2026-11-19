import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * P4（第 17 版 X1–X3）界面：「等你」只渲染服务端 waiting_list（按两道门分组、计数 = 各组之和、单位「件」、按钮是动作词）；
 * 任务列表一行只读 task_get.board.row（任务阶段 / 门结论 / 当前待办分开存），不在客户端另算。
 */
const item = (o: Record<string, unknown>) => ({ readonly: false, dev: false, waited_minutes: 10, project: "h5player", task: null, card: null, ...o });
const W = {
  total: 6, unit: "件",
  groups: [
    { id: "release", label: "放行门", note: "检查没过、冲突、在跑的不在这里，你不用做什么", count: 1, items: [item({ id: "rel-h5player#530", group: "release", kind: "release", pill: "放行门", act: "审查偏离", title: "h5player#530 黑屏", sub: "可以合 · 有 1 处和约定不一样", dev: true, task: "h5player#530" })] },
    { id: "start", label: "开始门", note: null, count: 3, items: [
      item({ id: "st-K-8", group: "start", kind: "start", pill: "issue 开始门", act: "看验收", title: "h5player#540 卡住", sub: "一句话", task: "h5player#540", card: "K-8" }),
      item({ id: "bk-K-6", group: "start", kind: "back", pill: "回开始门", act: "去授权", title: "h5player#517 渐入", sub: "① 验收改松了", task: "h5player#517", card: "K-6" }),
      item({ id: "in-K-4", group: "start", kind: "intake", pill: "立项卡", act: "看立项", title: "K-4 首帧", sub: "线索 L-1", card: "K-4" }),
    ] },
    { id: "self", label: "智能体自建", note: null, count: 1, items: [item({ id: "sm-h5player#543", group: "self", kind: "self", pill: "智能体自建", act: "去处理", title: "h5player#543 埋点", sub: "留着还是叫停", task: "h5player#543" })] },
    { id: "chat", label: "停在对话里等你", note: "只读", count: 1, items: [item({ id: "cw-h5player#520", group: "chat", kind: "chat", pill: "对话里", act: "看对话位置", title: "h5player#520 音量", sub: "停在对话里等你回答 · 去哪里答：Claude Code", readonly: true, task: "h5player#520" })] },
  ],
};
const task = (key: string, board: Record<string, unknown>) => ({ key, ref: "#" + key.split("-")[1], title: "t" + key, type: "req", repo: "h5player", mr: null, checks: [], _v: { board, updated_at: null } });
const tasks = [
  task("h5player-530", { row: { g: "hum", label: "等你合入", line: "有 1 处和约定不一样", flags: [] }, todo: [{ kind: "release", act: "审查偏离" }], count: 1 }),
  task("h5player-541", { row: { g: "doing", label: "开始门 · 智能体在重写", line: "你退回了 K-9", flags: [] }, todo: [], count: 0 }),
  task("h5player-542", { row: { g: "closed", label: "已叫停", line: "智能体自建，人叫停：范围外", flags: [] }, todo: [], count: 0 }),
  task("h5player-517", { row: { g: "hum", label: "等你合入 · 回开始门待答", line: "和约定一致", flags: [{ k: "back", text: "回开始门待你授权：C2 验收要改" }] }, todo: [{ kind: "release", act: "去合入" }], count: 3 }),
  task("h5player-540", { row: { g: "hum", label: "开始门 · 等你确认", line: "一句话", flags: [] }, todo: [{ kind: "start", act: "看验收", card: "K-8" }], count: 1 }),
  task("h5player-543", { row: { g: "doing", label: "进行中", line: "", flags: [{ k: "self", text: "智能体自建，等你留着或叫停" }] }, todo: [{ kind: "self", act: "去处理" }], count: 1 }),
  task("h5player-520", { row: { g: "hum", label: "停在对话里等你回答", line: "去哪里答：Claude Code", flags: [] }, todo: [{ kind: "chat", act: "看对话位置" }], count: 1 }),
];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const X: any = (() => {
  const stub: Record<string, unknown> = {
    document: { head: { insertAdjacentHTML() {} }, querySelectorAll: () => [] },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    waitTxt: (m: number) => `${m} 分钟`,
    tyTag: () => "",
    loadAll: () => Promise.resolve(),
    api: () => new Promise(() => {}),
    render: () => "r",
    renderWaiting: () => "base",
    LV: { waiting: W, loaded: true },
    S: {
      polDone: {}, answers: {}, tasks, startCards: [{ code: "K-8" }], backCards: [{ code: "K-6" }], askList: [],
      pol: { "in-K-4": { id: "in-K-4", code: "K-4", kind: "intake" } },
    },
    T: (k: string) => tasks.find((t) => t.key === k) ?? null,
    lvRefKey: (ref: string) => ref.replace("#", "-"),
    CUR: { page: "tasks", parts: ["tasks"], qs: new URLSearchParams() },
    TQ: "",
    segHTML: () => "",
    repoOpts: () => "",
    ckSum: () => "—",
    lvAgo: () => "—",
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "14-board.js"), "utf8")}\n;globalThis.__X={queue,qcounts,queueHTML,railHTML,renderTasks};`, ctx);
  return (ctx as { __X: unknown }).__X;
})();

describe("等你：只渲染服务端 waiting_list", () => {
  it("四组按两道门排：放行门 → 开始门 → 智能体自建 → 停在对话里等你；计数 = 各组之和，写明「件」；角标同口径", () => {
    const q = X.queue();
    expect(q.map((x: { id: string }) => x.id)).toEqual(["rv-h5player-530", "st-K-8", "bk-K-6", "in-K-4", "sm-h5player-543", "cw-h5player-520"]);
    expect(X.qcounts()).toMatchObject({ all: 6, release: 1, start: 3, self: 1, chat: 1 });
    const h = X.queueHTML(null);
    expect(h).toContain('等你 <span class="count">6</span><small class="faint"> 件</small>');
    expect(h).toContain("6 件等你 · 放行门 1 · 开始门 3 · 智能体自建 1 · 停在对话里等你 1");
    for (const g of ["放行门 · 1 件", "开始门 · 3 件", "智能体自建 · 1 件", "停在对话里等你 · 1 件"]) expect(h).toContain(g);
    expect(h.indexOf("放行门 · 1 件")).toBeLessThan(h.indexOf("开始门 · 3 件"));
    expect(h.indexOf("智能体自建 · 1 件")).toBeLessThan(h.indexOf("停在对话里等你 · 1 件"));
    // 按钮是动作词；对话里那一件只读（不放题目、不放回答按钮）
    for (const a of ["审查偏离", "看验收", "去授权", "看立项", "去处理", "看对话位置"]) expect(h).toContain(`>${a}</span>`);
    expect(h).toMatch(/class="qi bdq\s+ro"[^>]*href="#\/tasks\/h5player-520\?from=waiting"/);
    expect(h).not.toContain("发问 · 停着等你");
    expect(X.railHTML(null)).toContain('<span class="count">6</span>');
  });
});

describe("任务列表：一行读 board.row，不在客户端另算", () => {
  it("退回重写、叫停、回开始门待答、停在对话里等你都看得到；当前待办给动作词链接", () => {
    const h = X.renderTasks();
    for (const l of ["开始门 · 智能体在重写", "已叫停", "等你合入 · 回开始门待答", "停在对话里等你回答"]) expect(h).toContain(l);
    expect(h).toContain("回开始门待你授权：C2 验收要改");
    expect(h).toContain("审查偏离 →");
    expect(h).toContain("停在对话里等你回答 <b>1</b>");
    expect(h).toContain("回开始门待答 <b>1</b>");
    expect(h).toContain("关了 <b>1</b>");
    // 排序：要你出手的在前，关了的在最后
    expect(h.indexOf("已叫停")).toBeGreaterThan(h.indexOf("开始门 · 智能体在重写"));
  });
});
