import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * gix#10016：开始门卡上的「怎么审」——默认收成一行（审法 · 谁配的 · GIX 建议和依据），点「改」才展开；
 * 改过的随确认一起提交（review），没改不提交（按预填）；和执行者同一种的审核者不让选；设不了强度的那一种不给选强度。
 */

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = (() => {
  const ctx = vm.createContext({
    document: { head: { appendChild() {} }, createElement: () => ({}), addEventListener() {}, querySelector: () => null },
    esc, renderWaiting: () => "", intakeCard: () => "", pageHTML: () => "", crumbHTML: () => "", S: {}, CUR: { parts: [] }, setTimeout,
  });
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "12-start-gate.js"), "utf8")}\n;globalThis.__G={sgRvHTML,sgRvText,sgRvBody,sgRvEdit,sgSt,sgContractHTML};`, ctx);
  return (ctx as { __G: unknown }).__G;
})();

const options = {
  codex: { models: ["gpt-6.2-sol"], efforts: ["low", "medium", "high", "xhigh", "max"], default_model: null },
  claude: { models: ["opus", "sonnet"], efforts: ["low", "medium", "high", "xhigh", "max"], default_model: "opus" },
  glm: { models: ["glm-5.3"], efforts: [], default_model: "glm-5.3" },
};
const card = (code: string, prefill: Record<string, unknown>) => ({
  code,
  start: {
    review: {
      prefill: { suggestion: { tier: "strong", plan: { mode: "review", rounds: [{ effort: "max" }, {}] }, reasons: ["改了数据库表"] }, project_default: { mode: "skip", rounds: [] }, ...prefill },
      options,
      executor: "claude",
      executor_maybe: ["glm"],
    },
  },
});

describe("开始门「怎么审」", () => {
  it("默认一行：项目默认免审 · 标「项目默认」· 写出 GIX 建议加强和依据；不展开编辑", () => {
    const c = card("K-1", { mode: "skip", rounds: [], by: "project" });
    const h = G.sgRvHTML(c, G.sgSt(c));
    expect(h).toContain("免审，你自己把关");
    expect(h).toContain("项目默认");
    expect(h).toContain("GIX 建议加强：改了数据库表");
    expect(h).not.toContain("sg-rve");
    expect(h).toContain('data-sg="rv-open"');
  });

  it("预填就是 GIX 建议：只写依据", () => {
    const c = card("K-2", { mode: "review", rounds: [{ effort: "max" }, {}], by: "gix", project_default: null });
    const h = G.sgRvHTML(c, G.sgSt(c));
    expect(h).toContain("审 2 轮：第 1 轮 默认审核者 · 强度最高；第 2 轮 默认审核者");
    expect(h).toContain("依据：改了数据库表");
    expect(h).toContain("GIX 建议");
  });

  it("展开编辑：执行者同一种（claude，可能是 glm）不让选；glm 设不了强度；改过标「你改过」，提交体只带填了的字段", () => {
    const c = card("K-3", { mode: "skip", rounds: [], by: "project" });
    const st = G.sgSt(c);
    st.rvOpen = true;
    const e = G.sgRvEdit(c, st);
    e.mode = "review";
    e.rounds = [{ reviewer: "codex", effort: "max" }, { reviewer: "codex", effort: "medium" }];
    e.note = " 重点看撤销确认 ";
    const h = G.sgRvHTML(c, st);
    expect(h).toMatch(/<option value="claude"[^>]*disabled[^>]*>Claude（和执行者同一种）/);
    expect(h).toMatch(/<option value="glm"[^>]*disabled/);
    expect(h).toContain("你改过");
    expect(h).toContain("超出你设的 N 轮");
    expect(G.sgRvBody(e)).toEqual({ mode: "review", rounds: [{ reviewer: "codex", effort: "max" }, { reviewer: "codex", effort: "medium" }], note: "重点看撤销确认" });
    e.rounds = [{ reviewer: "glm" }];
    expect(G.sgRvHTML(c, st)).toContain("这一种设不了强度");
  });

  it("免审的提交体不带轮次；旧卡（没有这块）不显示", () => {
    expect(G.sgRvBody({ mode: "skip", rounds: [{ reviewer: "codex" }], note: "" })).toEqual({ mode: "skip", rounds: [] });
    expect(G.sgRvHTML({ code: "K-4", start: {} }, G.sgSt({ code: "K-4", start: {} }))).toBe("");
  });
});
