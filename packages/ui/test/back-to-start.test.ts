import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 中间第 17 版（落地文档 P2）界面：回开始门页（哪一种情况 → 改前改后并排 → 四段出题 → 你选，不预选；已授权 / 已作废只读同一份 back_to_start），
 * 停在对话里等你回答（只显示状态、等了多久、去哪里答，不出题）。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const X: any = (() => {
  const stub = {
    document: { head: { appendChild() {} }, createElement: () => ({}), addEventListener() {} },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    waitTxt: (m: number) => `${m} 分钟`,
    lvMd: (x: string) => x.slice(5, 16).replace("T", " "),
    isMobile: () => false,
    ICON: { back: "←" },
    tyTag: () => "",
    S: { offline: false, polDone: {} },
    CUR: { page: "back", parts: ["back", "h5player-517", "K-9"] },
    T: () => null,
    pageHTML: () => "base",
    crumbHTML: () => "crumb",
    rgTopHTML: () => "<top>",
    lvSelfTag: () => "",
    sgContractHTML: () => "<div class=page><div>ct</div></div>",
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "13-back-to-start.js"), "utf8")}\n;globalThis.__X={bkPageHTML,bkChatHTML,BK,rgTopHTML,lvSelfTag,sgContractHTML};`, ctx);
  return (ctx as { __X: unknown }).__X;
})();

const proposal = (o: Record<string, unknown> = {}) => ({
  code: "K-9", status: "pending", status_label: "待答", case: "loosen", case_label: "① 验收删了，或改松了", title: "C4 取不到证据，验收要改",
  asked_by: "agent:s1", asked_at: "2026-11-19T07:00:00.000Z", waited_minutes: 40,
  before: [{ id: "s4", part: "done", text: "Android 弱网下起播不爆音 ×5：录外放声音", origin: "agent", check: "C4" }],
  question: {
    id: "q", text: "C4 取不到证据，验收要改", situation: "真机平台录不了外放声音",
    options: [{ id: "A", label: "改成读电平曲线", effect: "跑 5 次约 15 分钟", pros: "有独立证据", cons: "不等于人耳听过" }, { id: "B", label: "这项去掉", effect: "C4 不再等", cons: "验收变松" }],
    suggestion: { option: "A", reason: "爆音都出在音量突跳" }, wrong_cost: "没合入前都能改回",
  },
  after: { A: { text: "C4 · 读电平曲线，0.5 秒内单调升到设定值" }, B: { text: "（删去 C4）" } },
  answer: null, void: null, lead: null, ...o,
});
const task = (backs: unknown[], chat: unknown = { waiting: false }) => ({
  key: "h5player-517", ref: "h5player#517", title: "起播音量渐入", type: "req",
  _v: { back_to_start: backs, chat_wait: chat, start_contract: { goal_line: "起播时声音用 0.5 秒渐入" } },
});

describe("回开始门页", () => {
  it("gix#10016：选项改审法时，改前改后按结构化的审法显示（选项文字写「照旧」也看得出实际要改成免审）", () => {
    const p = proposal({ review_before: "审 1 轮：第 1 轮 Codex（你配的）", after: { A: { text: "照旧", review_text: "免审，你自己把关" }, B: { text: "照旧", review_text: null } } });
    const h = X.bkPageHTML(task([p]), "K-9");
    expect(h).toContain("<b>怎么审：</b>审 1 轮：第 1 轮 Codex（你配的）");
    expect(h).toContain("<b>改成 免审，你自己把关</b>");
    expect(h).toContain("<b>怎么审：</b>不变");
    // 不改审法的提案不出这一行
    expect(X.bkPageHTML(task([proposal()]), "K-9")).not.toContain("怎么审：");
  });

  it("待答：哪一种情况（五种列出、高亮这一种）→ 改前改后并排 → 四段出题 → 你选（不预选，没选不能提交）", () => {
    const h = X.bkPageHTML(task([proposal()]), "K-9");
    expect(h).toContain("回开始门 · 重新授权");
    expect(h).toContain('<b class="bk-case on">① 验收删了，或改松了</b>');
    for (const c of ["② 方向变了", "③ 范围或内容变了", "④ 前提被推翻", "⑤ 要做开始时没提到的难撤回动作"]) expect(h).toContain(c);
    expect(h).toContain("改前（开工约定里现在写的）");
    expect(h).toContain("改后 · 选 A");
    expect(h).toContain("改后 · 选 B");
    expect(h.indexOf("情境")).toBeLessThan(h.indexOf("做法"));
    expect(h.indexOf("代价")).toBeLessThan(h.indexOf("选错的代价和能否撤回"));
    expect(h.indexOf("选错的代价和能否撤回")).toBeLessThan(h.indexOf("建议 A"));
    expect(h).toContain("只是建议，没替你选");
    expect(h).not.toMatch(/type="radio"[^>]*checked/);
    expect(h).toMatch(/data-bk="submit"[^>]*disabled/);
    expect(h).toContain("没答就按原约定合入时这道题自动作废");
    X.BK["K-9"] = { pick: "A", busy: false, hint: null };
    const h2 = X.bkPageHTML(task([proposal()]), "K-9");
    expect(h2).toMatch(/value="A" checked/);
    expect(h2).not.toMatch(/data-bk="submit"[^>]*disabled/);
  });

  it("已授权 / 已作废：同一份记录，只读；不再出「你选」", () => {
    const a = X.bkPageHTML(task([proposal({ status: "authorized", answer: { option: "A", label: "改成读电平曲线", by: "human:qingkong", at: "2026-11-19T07:38:00.000Z" } })]), "K-9");
    expect(a).toContain("已答 · qingkong 11-19 07:38 选了 A「改成读电平曲线」");
    expect(a).not.toContain('id="bk-pick"');
    const v = X.bkPageHTML(task([proposal({ status: "void", void: { at: "2026-11-19T09:00:00.000Z", why: "按原约定合入，没答的回开始门自动作废" } })]), "K-9");
    expect(v).toContain("已作废");
    expect(v).toContain("按原约定合入，没答的回开始门自动作废");
    expect(v).not.toContain('id="bk-pick"');
  });

  it("开工约定页列出全部提案和状态", () => {
    const h = X.sgContractHTML(task([proposal(), proposal({ code: "K-10", status: "void", status_label: "已作废", void: { at: "2026-11-19T09:00:00.000Z", why: "x" } })]));
    expect(h).toContain("回开始门");
    expect(h).toContain("待答");
    expect(h).toContain("已作废");
  });
});

describe("停在对话里等你回答", () => {
  it("任务页顶部只显示状态、等了多久、去哪里答，标原话 / 转述；不出题目按钮", () => {
    const t = task([], { waiting: true, waited_minutes: 25, text: "停在对话里等你回答 · 等了 25 分钟", where_text: "去哪里答：dev-a 的 MacBook · Claude Code · 会话「h5player#520 复现」", question: { text: "存 localStorage 还是 cookie？", quoted: true } });
    const h = X.rgTopHTML(t, false);
    expect(h).toContain("停在对话里等你回答 · 等了 25 分钟");
    expect(h).toContain("去哪里答：dev-a 的 MacBook");
    expect(h).toContain("问的是（原话）");
    expect(h).toContain("GIX 不出题，回答仍在对话里");
    expect(h).not.toContain("<button");
    expect(X.lvSelfTag(t)).toContain("停在对话里等你回答 · 等了 25 分钟");
    expect(X.bkChatHTML(task([]))).toBe("");
  });
  it("回开始门待答：任务页顶部和任务列表都有去授权的入口", () => {
    const t = task([proposal()]);
    expect(X.rgTopHTML(t, false)).toContain('href="#/back/h5player-517/K-9"');
    expect(X.lvSelfTag(t)).toContain("回开始门待答");
  });
});
