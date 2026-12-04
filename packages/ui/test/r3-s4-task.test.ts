import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 第三轮 S4（89 号原型 ⑤）：
 * - S4-a 合入前列出会作废的卡（回开始门），「先去答 / 照样合入」，只提醒不拦；没有待答的卡和原来一样；
 * - S4-b 任务页「⋯」：不做 / 先放着 / 改回进行中（已关的才有），必填理由，调 task_set_status。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function load(o: { backs?: unknown[]; bar?: unknown } = {}): any {
  const calls: Array<{ tool: string; body: unknown }> = [];
  const bars: Array<{ text: string; o: Record<string, unknown> }> = [];
  const orig: string[] = [];
  const stub = {
    document: { head: { insertAdjacentHTML() {} }, addEventListener() {} },
    location: { hash: "" },
    esc: (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    S: { offline: false },
    bkPending: () => o.backs ?? [],
    confirmBar: (text: string, opt: Record<string, unknown>) => {
      bars.push({ text, o: opt });
      return Promise.resolve(o.bar ?? true);
    },
    api: (tool: string, body: unknown) => {
      calls.push({ tool, body });
      return Promise.resolve({ ok: true, next: { text: "ok" } });
    },
    toast() {},
    reload: () => Promise.resolve(),
    render() {},
    gate: () => ({ k: "green" }),
    T: () => null,
    mergeLocal: () => (orig.push("mergeLocal"), Promise.resolve()),
    clickGitlab: () => orig.push("clickGitlab"),
    rgTopHTML: () => `<header><h1>#1 标题</h1></header>`,
    // 10-map.js 的托管端名字（真函数在 map.test.ts 里测；这里只载入 16-r3-task.js）
    lvForge: (f: string) => ({ local: "本地托管", github: "GitHub" } as Record<string, string>)[f] ?? "GitLab",
  };
  const ctx = vm.createContext(stub);
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "16-r3-task.js"), "utf8")}\n;globalThis.__X={mergeLocal,clickGitlab,rgTopHTML,r3SetStatus,R3,r3MenuItems};`, ctx);
  return { X: (ctx as { __X: unknown }).__X, calls, bars, orig, ctx };
}
const task = (o: Record<string, unknown> = {}) => ({ key: "gix-10022", ref: "gix#10022", repo: "gix", mr: "!10018", mrIid: 10018, forge: "local", ...o });
const back = { code: "K-58", title: "并入线索 L-66", case_label: "③ 范围或内容变了", lead: { leads: ["L-66"] } };

describe("S4-a 合入时还有待答的卡", () => {
  it("本机合入：一条确认条列出会作废的卡和退回待立项的线索，「先去答」跳去那张卡；确认后才合入", async () => {
    const { X, calls, bars, orig } = load({ backs: [back] });
    await X.mergeLocal(task());
    expect(bars).toHaveLength(1);
    expect(bars[0]!.text).toContain("合入后不能撤销");
    expect(bars[0]!.text).toContain("还有 1 张卡在等你");
    expect(bars[0]!.o.html).toContain("<b>K-58</b> 并入线索 L-66（回开始门）—— 现在合入，这张会作废，L-66 退回待立项");
    expect(bars[0]!.o).toMatchObject({ ok: "照样合入", cancel: "先去答 K-58", cancelHref: "#/back/gix-10022/K-58" });
    expect(calls).toEqual([{ tool: "mr_merge", body: { project: "gix", mr_iid: 10018 } }]);
    expect(orig).toEqual([]);
  });
  it("点「先去答」（取消）就不合入", async () => {
    const { X, calls } = load({ backs: [back], bar: false });
    await X.mergeLocal(task());
    expect(calls).toEqual([]);
  });
  it("没有待答的卡：照原来的合入流程", async () => {
    const { X, bars, orig } = load();
    await X.mergeLocal(task());
    X.clickGitlab(task({ forge: "gitlab" }));
    expect(bars).toEqual([]);
    expect(orig).toEqual(["mergeLocal", "clickGitlab"]);
  });
  it("GitLab 托管：先提醒，确认了才去 GitLab", async () => {
    const { X, bars, orig } = load({ backs: [back] });
    await X.clickGitlab(task({ forge: "gitlab" }));
    expect(bars[0]!.text).toContain("去 GitLab 合入 !10018");
    expect(orig).toEqual(["clickGitlab"]);
  });
  it("GitHub 托管（GH-D1）：提醒里写 GitHub 和 PR 号，确认了才打开", async () => {
    const { X, bars, orig } = load({ backs: [back] });
    await X.clickGitlab(task({ forge: "github", mr: "#12", mrIid: 12 }));
    expect(bars[0]!.text).toContain("去 GitHub 合入 #12");
    expect(orig).toEqual(["clickGitlab"]);
  });
});

describe("S4-b 任务页「⋯」", () => {
  it("进行中的任务：不做 / 先放着；已关的多「改回进行中」；合入 / 完成的没有菜单", () => {
    const { X } = load();
    expect(X.r3MenuItems(task()).map((x: string[]) => x[0])).toEqual(["dropped", "shelved"]);
    expect(X.r3MenuItems(task({ dropped: true })).map((x: string[]) => x[0])).toEqual(["shelved", "open"]);
    expect(X.r3MenuItems(task({ merged: true }))).toEqual([]);
    expect(X.rgTopHTML(task(), null)).toContain('data-act="r3-menu"');
    expect(X.rgTopHTML(task({ done: true }), null)).not.toContain("r3-menu");
  });
  it("选「不做」：确认条要写理由（必填），确认后调 task_set_status", async () => {
    const { X, calls, bars } = load({ bar: "并入上下文瘦身，这一轮不做" });
    await X.r3SetStatus(task(), "dropped");
    expect(bars[0]!.text).toBe("不做 gix#10022？");
    expect(bars[0]!.o.input).toEqual({ placeholder: "不做的理由（必填）", required: true });
    expect(calls).toEqual([{ tool: "task_set_status", body: { project: "gix", task: "gix#10022", status: "dropped", reason: "并入上下文瘦身，这一轮不做" } }]);
  });
  it("取消就不提交", async () => {
    const { X, calls } = load({ bar: false });
    await X.r3SetStatus(task({ shelf: true }), "open");
    expect(calls).toEqual([]);
  });
});
