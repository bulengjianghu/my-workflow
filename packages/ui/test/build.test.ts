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
