import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** 10-intake-q.js（立项卡 v3）：线索原文分块、范围题新结构渲染。放进 vm 沙箱，只给它用到的全局 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = (() => {
  const ctx = vm.createContext({
    esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!),
    xslot: (file: string) => `<div class="xslot" data-src="/explain/${file}"></div>`,
    document: { addEventListener() {} },
    DR: { mode: null, hist: [] },
  });
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "10-intake-q.js"), "utf8")}\n;globalThis.__M={lvLeadChunks,leadBodyHTML,iqIsV3,iqSideHTML,iqMainHTML};`, ctx);
  return (ctx as { __M: unknown }).__M;
})();

describe("线索原文分块", () => {
  it("原话 / 补充原话 / 当前结论（…）/ 讨论结论 各成一块，当前结论放最前；标记前的文字单独一块", () => {
    const t = "背景一句\n原话：录入线索太随意。\n第二行原话\n补充原话：一轮对话录好几条。\n当前结论（11-18 讨论）：记之前先查重，有结论就改写原线索。\n讨论结论：小事攒批。";
    const ch = M.lvLeadChunks(t);
    expect(ch.map((c: { k: string; label: string }) => [c.k, c.label])).toEqual([
      ["cur", "当前结论（11-18 讨论）"],
      ["other", ""],
      ["quote", "原话"],
      ["quote", "补充原话"],
      ["concl", "讨论结论"],
    ]);
    expect(ch[2].text).toBe("录入线索太随意。\n第二行原话");
    expect(ch[0].text).toBe("记之前先查重，有结论就改写原线索。");
  });
  it("半角冒号 / 半角括号也认；没有标记返回 null，照旧整段", () => {
    expect(M.lvLeadChunks("原话: a\n当前结论(11-18): b").map((c: { k: string; label: string }) => c.label)).toEqual(["当前结论（11-18）", "原话"]);
    expect(M.lvLeadChunks("断线时 ping 被放进离线队列，入队后误报成功。")).toBeNull();
    expect(M.lvLeadChunks("里面提到当前结论：不在行首不算")).toBeNull();
  });
  it("渲染：有标记出分块、当前结论突出；没标记照旧一段 blockquote；服务端 conclusion 字段也放最前", () => {
    expect(M.leadBodyHTML({ text: "原话：a\n当前结论：b" })).toMatch(/lqk cur.*当前结论.*<p>b<\/p>.*lqk quote.*<blockquote>a<\/blockquote>/s);
    expect(M.leadBodyHTML({ text: "整段 <x>" })).toBe("<blockquote>整段 &lt;x&gt;</blockquote>");
    expect(M.leadBodyHTML({ text: "整段", conclusion: "定了" })).toMatch(/lqk cur.*定了.*lqk quote.*整段/s);
  });
});

describe("范围题 v3 渲染", () => {
  const q = {
    id: "q1", text: "要不要提醒你？", situation: "卡一直挂着没人看",
    options: [
      { id: "push", label: "群里 @你", effect: "14:00 @你", pros: "不会忘", cons: "打断" },
      { id: "quiet", label: "只标红", effect: "一直标红", pros: "不打断", cons: "可能拖两天" },
    ],
    suggestion: { option: "quiet", reason: "你每天都开" }, wrong_cost: "不严重，随时改", compare_html: "<svg/>",
  };
  const x = { id: "in-K-3" };
  const p = { project: "gix", code: "K-3" };
  it("旧格式（只有 id / label / 建议）不算新结构；有任一新字段就算", () => {
    expect(M.iqIsV3({ id: "q1", text: "?", options: [{ id: "a", label: "A" }], suggestion: { option: "a", reason: "r" } })).toBe(false);
    expect(M.iqIsV3(q)).toBe(true);
    expect(M.iqIsV3({ id: "q1", text: "?", options: [{ id: "a", label: "A", cons: "c" }] })).toBe(true);
  });
  it("左栏：情境在上、对比图、每个选项都有会怎样 / 好处 / 代价、建议与理由、选错的代价；不预选", () => {
    const h = M.iqMainHTML([q], x, {}, p);
    const order = ["iqsit", "/explain/gix/intake/K-3/q1", "iqgrid", "iqsug", "iqwrong"].map((s) => h.indexOf(s));
    expect(order.every((n: number) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const s of ["14:00 @你", "一直标红", "不会忘", "不打断", "打断", "可能拖两天", "不严重，随时改", "你每天都开"]) expect(h).toContain(s);
    expect((h.match(/class="iqr effect"/g) ?? []).length).toBe(2);
    expect(h).not.toMatch(/iqopt on/);
    expect(M.iqMainHTML([q], x, { q1: "push" }, p)).toMatch(/iqopt on[^"]*"[\s\S]*群里 @你/);
  });
  it("旧格式题左栏不出块；右栏只留选择 + 跳到左边", () => {
    expect(M.iqMainHTML([{ id: "q1", text: "?", options: [{ id: "a", label: "A" }] }], x, {}, p)).toBe("");
    const s = M.iqSideHTML(q, x, {});
    expect(s).toContain('data-act="iq-jump"');
    expect(s).toContain("建议选这个");
    expect(s).not.toContain("14:00 @你");
  });
});
