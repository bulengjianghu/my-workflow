import { describe, expect, it } from "vitest";
import { BOOT_MARK, buildUiHtml, injectBoot, uiSources } from "../src/build.ts";

describe("界面拼接", () => {
  it("按文件名顺序拼进全部原生 JS，11-live 在最后；不带原型示例数据", () => {
    const files = uiSources();
    expect(files[0]).toBe("02-core.js");
    expect(files.at(-1)).toBe("11-live.js");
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
