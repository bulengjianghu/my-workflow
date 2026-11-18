import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** 发问卡三块（gix#10008 发问卡模板）：lvAsk 带出 effect / change_cost / reversible，askBlocks 按背景 → 选项对比 → 能否回退渲染 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = (() => {
  const ctx = vm.createContext({});
  const src = (f: string) => readFileSync(path.join(SRC_DIR, f), "utf8");
  vm.runInContext(`const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));\n${src("06-waiting.js")}\n${src("10-map.js")}\n;globalThis.__M={askBlocks,lvAsk};`, ctx);
  return (ctx as { __M: unknown }).__M;
})();

const card = (ask: Record<string, unknown>) => ({ code: "K-7", mode: "blocking", waited_minutes: 5, ask: { question: "入口放哪？", why_human: "产品取舍", ...ask } });

describe("发问卡三块", () => {
  it("新卡：背景 → 选项对比（建议只标不选）→ 能否回退", () => {
    const a = M.lvAsk(card({
      context: "用户想看错过的直播。",
      options: [{ id: "a", label: "播放器里", effect: "进度条可往回拖", change_cost: "约 2 天" }, { id: "b", label: "节目单里", effect: "多一个回看按钮", change_cost: "半天" }],
      suggestion: { option: "a", reason: "离用户近" },
      reversible: { can: false, done_so_far: "已改完播放器", rework_if_switch: "要撤掉播放器改动，约 1 天" },
    }), "h5player-1");
    expect(a.opts[0]).toMatchObject({ effect: "进度条可往回拖", cost: "约 2 天", rec: 1 });
    expect(a.rev).toMatchObject({ can: false });
    const h: string = M.askBlocks(a);
    const iBg = h.indexOf("<h3>背景</h3>"), iCmp = h.indexOf("<h3>选项对比</h3>"), iRev = h.indexOf("<h3>能否回退</h3>");
    expect(iBg).toBeGreaterThanOrEqual(0);
    expect(iCmp).toBeGreaterThan(iBg);
    expect(iRev).toBeGreaterThan(iCmp);
    expect(h).toContain("<th>业务上会看到什么</th><th>以后改的代价</th>");
    expect(h).toContain("A 播放器里</b> <span class=\"tg rec\">建议</span>");
    expect(h).toContain("多一个回看按钮");
    expect(h).toContain("回退不了");
    expect(h).toContain("要撤掉播放器改动，约 1 天");
    expect(h).not.toMatch(/checked|class="opt on"/);
  });
  it("旧卡没有新字段：只有背景，不报错", () => {
    const a = M.lvAsk(card({ context: "旧背景", options: [{ id: "a", label: "甲" }] }), "x");
    expect(a.rev).toBeNull();
    const h: string = M.askBlocks(a);
    expect(h).toContain("旧背景");
    expect(h).not.toContain("选项对比");
    expect(h).not.toContain("能否回退");
    expect(M.askBlocks(M.lvAsk({ code: "K-1", ask: {} }, "x"))).toContain("<p>—</p>");
  });
  it("转义 HTML", () => {
    const a = M.lvAsk(card({ context: "<b>x</b>", options: [{ id: "a", label: "甲", effect: "<i>" }] }), "x");
    expect(M.askBlocks(a)).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(M.askBlocks(a)).toContain("&lt;i&gt;");
  });
});
