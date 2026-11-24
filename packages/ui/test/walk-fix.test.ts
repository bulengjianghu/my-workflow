import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/**
 * 整场景联调 64（fx-walk）：
 * G-a 直达说明书卡 #/waiting/ar-K-n 时面包屑崩（09-global crumbHTML 只认 x.t / x.p，说明书卡是 x.c），整页白屏；
 * G-b 图解 iframe 发来不带 ref 的 gix-ref 消息时 openRef 读 undefined.startsWith 报错（05-review）。
 */
const fnSrc = (file: string, name: string): string => {
  const s = readFileSync(path.join(SRC_DIR, file), "utf8");
  const i = s.indexOf(`function ${name}(`);
  let depth = 0;
  for (let j = s.indexOf("{", i); j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return s.slice(i, j + 1);
  }
  throw new Error(name);
};
const esc = (v: unknown) => String(v ?? "").replace(/</g, "&lt;");

describe("G-a 等你直达卡的面包屑", () => {
  const crumb = (items: unknown[], k: string) => {
    const ctx = vm.createContext({ CUR: { page: "waiting", parts: ["waiting", k], qs: new URLSearchParams() }, queue: () => items, esc, T: () => null });
    vm.runInContext(`${fnSrc("09-global.js", "crumbHTML")};globalThis.__c=crumbHTML;`, ctx);
    return (ctx as unknown as { __c: () => string }).__c();
  };
  it("说明书卡（没有任务、只有 c）显示卡标题，不崩", () => {
    expect(crumb([{ id: "ar-K-3", kind: "arch", c: { code: "K-3", title: "确认「开始档案」的描述改动" } }], "ar-K-3")).toContain("确认「开始档案」的描述改动");
  });
  it("队列里还没有这张卡时退回卡号", () => {
    expect(crumb([], "ar-K-9")).toContain("ar-K-9");
  });
  it("立项卡（p）照旧", () => {
    expect(crumb([{ id: "in-K-1", p: { title: "立项标题" } }], "in-K-1")).toContain("立项标题");
  });
});

describe("G-b 图解发来的 gix-ref 没带 ref", () => {
  it("不调 openRef", () => {
    const s = readFileSync(path.join(SRC_DIR, "05-review.js"), "utf8");
    expect(s).toMatch(/if\(t&&typeof d\.ref==="string"\)openRef\(t,d\.ref\)/);
    const calls: string[] = [];
    const ctx = vm.createContext({ calls, openEv: (_t: unknown, r: string) => calls.push(`ev:${r}`), openCode: (_t: unknown, r: string) => calls.push(`code:${r}`) });
    vm.runInContext(`${fnSrc("05-review.js", "openRef")};globalThis.__o=openRef;`, ctx);
    (ctx as unknown as { __o: (t: unknown, r: string) => void }).__o({}, "check:C1");
    expect(calls).toEqual(["ev:C1"]);
  });
});
