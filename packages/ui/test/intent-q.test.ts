import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** 10-intent-q.js + 10-v5.js intentRows（IQ）：智能体定的单列、待补到行、术语可点。放进 vm 沙箱 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = (() => {
  const ctx = vm.createContext({
    esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!),
    LV: { glossary: { gix: { entries: [{ word: "离线队列", use: "连不上时先存在本机的调用清单" }, { word: "补发" }, { word: "MR", use: "合入请求" }] } } },
  });
  const src = ["10-intent-q.js", "10-v5.js"].map((f) => readFileSync(path.join(SRC_DIR, f), "utf8")).join("\n;\n");
  vm.runInContext(`${src}\n;globalThis.__M={iqNorm,iqWellFormed,iqCounts,iqText,intentRows,infN};`, ctx);
  return (ctx as { __M: unknown }).__M;
})();

const K25 = JSON.parse(readFileSync(path.join(SRC_DIR, "../../core/test/start/fixtures/k25-intent.json"), "utf8"));

describe("旧数据兼容与计数", () => {
  it("inferred + ref「智能体定」→ agent，理由拆到 why", () => {
    const s = M.iqNorm(K25.statements[7]);
    expect(s.source.kind).toBe("agent");
    expect(s.source.why).toMatch(/^这三个调用/);
    expect(s.text).toMatch(/稍后重试」。$/);
  });
  it("没存核对结果时按写法判：K-25 推断 5 + 待补到行 3，智能体定的 1；服务端给了计数就用服务端的", () => {
    expect(M.iqCounts(K25)).toEqual({ inferred: 8, agent: 1, unlocated: 3 });
    expect(M.infN({ ...K25, inferred: 2, agent: 0 })).toBe(2);
  });
  it("写法：path:line、path:a-b、「；」多段、括号说明算合格；目录、没行号、只有行号不算", () => {
    expect(M.iqWellFormed("packages/cli/src/queue.ts:40-58；docs/决策.md:3（ping）")).toBe(true);
    for (const bad of ["gate/", "cli/src/queue.ts", "a.ts:72、:108", "", "看主干"]) expect(M.iqWellFormed(bad)).toBe(false);
  });
});

describe("intentRows", () => {
  const html = M.intentRows(K25, null, { project: "gix" });
  it("智能体定的从「做完」里抽出来单列一组：标「智能体定的 · 你可推翻」，理由单独一行，不带推断底色", () => {
    const grp = html.slice(html.indexOf('class="igrp agrp"'));
    expect(grp).toContain('<div class="ipart">智能体定的</div>');
    expect(grp).toContain("智能体定的 · 你可推翻");
    expect(grp).toMatch(/<span class="agwhy">理由：这三个调用/);
    expect(grp).not.toMatch(/istmt [^"]*inf/);
    const goal = html.slice(html.indexOf(">做完<"), html.indexOf(">不做<"));
    expect(goal).not.toContain("断线时判门");
  });
  it("定位不了的代码出处：标「待补到行」、按推断样式、不出可点链接；合格的照常", () => {
    const unloc = html.match(/<div class="istmt inf unloc">.*?<\/div>/g) ?? [];
    expect(unloc).toHaveLength(3);
    for (const r of unloc) {
      expect(r).toContain(">待补到行<");
      expect(r).not.toContain('data-act="code"');
      expect(r).not.toContain('data-act="src-code"');
    }
    const ok = M.intentRows({ statements: [{ part: "now", text: "x", source: { kind: "code", ref: "packages/a/b.ts:3" } }] }, null, {});
    expect(ok).toContain('data-act="code"');
    expect(ok).not.toContain("待补到行");
  });
  it("服务端核过（lint）以它为准：写法合格但主干上找不到的也标待补到行", () => {
    const i = { statements: [{ part: "now", text: "x", source: { kind: "code", ref: "packages/a/b.ts:3" } }], lint: { ok: false, problems: [{ i: 0, kind: "source", detail: "在主干上找不到" }] } };
    expect(M.intentRows(i, null, {})).toMatch(/istmt inf unloc.*title="在主干上找不到"/s);
    // 核过、没问题：照常可点，不标待补到行
    const clean = M.intentRows({ ...i, lint: { ok: true, problems: [] } }, null, {});
    expect(clean).not.toContain("待补到行");
    expect(clean).toContain('data-act="code"');
  });
  it("词表里的词变成可点按钮，带人话；英文按整词；不在词表的不动", () => {
    expect(html).toContain('<button type="button" class="term" data-act="term" data-w="离线队列" data-use="连不上时先存在本机的调用清单"');
    expect(M.iqText("开 MR，不是 MRS", "gix")).toBe('开 <button type="button" class="term" data-act="term" data-w="MR" data-use="合入请求" aria-haspopup="dialog" aria-expanded="false">MR</button>，不是 MRS');
    expect(M.iqText("<离线队列>", null)).toBe("&lt;离线队列&gt;");
  });
});
