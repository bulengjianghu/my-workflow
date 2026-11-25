import { describe, expect, it } from "vitest";
import { BOOT_MARK, buildUiHtml, injectBoot, uiSources } from "../src/build.ts";

describe("界面拼接", () => {
  it("按文件名顺序拼进全部原生 JS，11-live 在原型层之后、12-* / 13-* / 14-* 叠加模块之前；不带原型示例数据", () => {
    const files = uiSources();
    expect(files[0]).toBe("02-core.js");
    // 12-* 是在 11-live 之上包一层的模块（P1 开始门 12-start-gate.js），必须排在 11-live 之后才能包住它的函数
    expect(files.filter((f) => !/^1[23456]-/.test(f)).at(-1)).toBe("11-live.js");
    expect(files.filter((f) => f.startsWith("12-"))).toContain("12-start-gate.js");
    // 13-back-to-start.js（P2 回开始门）包 12-start-gate 的开工约定页，排在它后面
    expect(files).toContain("13-back-to-start.js");
    // 14-board.js（P4 等你 / 任务列表 / 窄屏）包 11-live 的 queue / renderTasks 和 12 的 renderWaiting，排最后
    expect(files.at(-3)).toBe("14-board.js");
    // 15-follow.js（65 号 G-7 跟上动作、G-8 确认条）只加新函数、不包别人的，放最后
    expect(files.at(-2)).toBe("15-follow.js");
    // 16-r3-task.js（第三轮 S4）包合入按钮和放行门页头，用 15-follow 的确认条，排在它后面
    expect(files.at(-1)).toBe("16-r3-task.js");
    const html = buildUiHtml();
    expect(html.startsWith("<!DOCTYPE html>") || html.startsWith("<!doctype html>")).toBe(true);
    for (const f of files) expect(html).toContain(`/* ── ${f} ── */`);
    expect(html).toContain(BOOT_MARK);
    expect(html).not.toContain("const R38c3"); // 原型 03-data 的示例数据
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
  });
  it("注入令牌时转义 <", () => {
    const out = injectBoot(`a${BOOT_MARK}b`, { token: "t</script>", actor: "human:me" });
    expect(out).toBe('a<script>window.GIX3_BOOT={"token":"t\\u003c/script>","actor":"human:me"};</script>b');
  });
});

describe("界面第 4 版", () => {
  it("拼成一个脚本也能编译：各段没有重复声明的 const / let", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const vm = await import("node:vm");
    const { SRC_DIR } = await import("../src/build.ts");
    const all = uiSources().map((f) => readFileSync(path.join(SRC_DIR, f), "utf8").replace(/^"use strict";/m, "")).join("\n;\n");
    expect(() => new vm.Script(all)).not.toThrow();
  });
  it("不再出现第 4 版删掉的说法（V4-SPEC 第一节）", () => {
    const html = buildUiHtml();
    for (const w of ["八格", "档位", "方案卡", "验证卡", "归因卡", "gix-merge", "领取轮次", "方案锁定", "拦下率", "否决率"]) expect(html, w).not.toContain(w);
    expect(html).not.toMatch(/[^A-Za-z.\-][RB]-\d+\b/);
  });
});
