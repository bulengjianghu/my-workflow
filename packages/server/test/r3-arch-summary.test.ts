import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArchExec } from "../src/adapters/arch-exec.ts";

/**
 * 第三轮 S2：执行机调 `arch summary --project --ids [--sketch <文件>] --schema 1 --json`（20 号「第三轮补充」S2.1）。
 * 假架构台：package.json 的 arch 脚本按 FAKE_SUMMARY 输出契约形状的 JSON；带 --sketch 时读那个文件，回显第一行。
 */
function desk(): string {
  const d = mkdtempSync(path.join(tmpdir(), "gix3-r3-summary-"));
  writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "fake-arch-desk", private: true, scripts: { arch: "node fake.mjs" } }));
  writeFileSync(
    path.join(d, "fake.mjs"),
    `const a = process.argv.slice(2); const m = process.env.FAKE_SUMMARY || "ok";
if (m === "fail") { console.error("boom"); process.exit(3); }
if (m === "junk") { console.log("not json"); process.exit(0); }
if (m === "bad") { console.log(JSON.stringify({ schemaVersion: 1, kind: "arch.summary", error: { code: "sketch", message: "草图读不到" } })); process.exit(2); }
const fs = await import("node:fs");
const ids = a[a.indexOf("--ids") + 1].split(",");
const p = a[a.indexOf("--project") + 1];
const sk = a.includes("--sketch") ? fs.readFileSync(a[a.indexOf("--sketch") + 1], "utf8").split(String.fromCharCode(10))[0] : null;
if (a[a.indexOf("--schema") + 1] !== "1" || !a.includes("--json")) process.exit(9);
console.log(JSON.stringify({ schemaVersion: 1, kind: "arch.summary", project: p, home: "/#/p/" + p, unknown: ["x.nope"],
  modules: [...ids.map((id) => ({ id, found: true, planned: false, name: "名" + id, summary: sk ? sk : "干" + id, stratum: { id: "flow", name: "业务模块", parent: p }, parent: { id: "flow", name: "业务模块" }, deepLink: "/#/p/" + p + "?level=flow&sel=m:" + id, anchor: null })), { id: "x.nope", found: false, planned: false }] }));`,
  );
  return d;
}

describe("ArchExec.summary", () => {
  it("按契约传参、解析数组", async () => {
    const d = desk();
    const r = await new ArchExec({ env: { ARCH_DESK: d } }).summary({ archProject: "gix3", ids: ["core.plan", "core.task"] });
    expect(r.error).toBeNull();
    expect(r.home).toBe("/#/p/gix3");
    expect(r.modules).toEqual([
      { id: "core.plan", name: "名core.plan", summary: "干core.plan", stratum: "业务模块", parent: "flow", parent_name: "业务模块", planned: false, deep_link: "/#/p/gix3?level=flow&sel=m:core.plan" },
      { id: "core.task", name: "名core.task", summary: "干core.task", stratum: "业务模块", parent: "flow", parent_name: "业务模块", planned: false, deep_link: "/#/p/gix3?level=flow&sel=m:core.task" },
    ]);
    // 带草图：写进临时文件传 --sketch
    const s = await new ArchExec({ env: { ARCH_DESK: d } }).summary({ archProject: "gix3", ids: ["core.x"], sketch: "sketch: 草图第一行\n  id: t" });
    expect(s.modules[0]!.summary).toBe("sketch: 草图第一行");
  }, 30_000);
  it("命令失败 / 输出不是 JSON / 没有 ARCH_DESK：不抛，写 error", async () => {
    const d = desk();
    expect((await new ArchExec({ env: { ARCH_DESK: d, FAKE_SUMMARY: "fail" } }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/退出码 3/);
    expect((await new ArchExec({ env: { ARCH_DESK: d, FAKE_SUMMARY: "junk" } }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/不是 JSON/);
    expect((await new ArchExec({ env: { ARCH_DESK: d, FAKE_SUMMARY: "bad" } }).summary({ archProject: "gix3", ids: ["a"] })).error).toBe("arch summary 退出码 2：草图读不到");
    const saved = process.env.ARCH_DESK;
    delete process.env.ARCH_DESK;
    try {
      expect((await new ArchExec({ env: {} }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/ARCH_DESK/);
    } finally {
      if (saved !== undefined) process.env.ARCH_DESK = saved;
    }
  }, 30_000);
});
