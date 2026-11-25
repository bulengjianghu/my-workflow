import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArchExec } from "../src/adapters/arch-exec.ts";

/**
 * 第三轮 S2：执行机调 `arch summary --project --ids --json`（契约假设，D 线定稿后核对）。
 * 假架构台：package.json 的 arch 脚本按 FAKE_SUMMARY 输出；记下收到的参数。
 */
function desk(): string {
  const d = mkdtempSync(path.join(tmpdir(), "gix3-r3-summary-"));
  writeFileSync(path.join(d, "package.json"), JSON.stringify({ name: "fake-arch-desk", private: true, scripts: { arch: "node fake.mjs" } }));
  writeFileSync(
    path.join(d, "fake.mjs"),
    `const a = process.argv.slice(2); const m = process.env.FAKE_SUMMARY || "ok";
if (m === "fail") { console.error("boom"); process.exit(3); }
if (m === "junk") { console.log("not json"); process.exit(0); }
const ids = a[a.indexOf("--ids") + 1].split(",");
console.log(JSON.stringify(ids.map((id) => ({ id, name: "名" + id, summary: "干" + id, stratum: "业务模块", parent: null, deepLink: "#/p/" + a[a.indexOf("--project") + 1] + "?sel=m:" + id, args: a }))));`,
  );
  return d;
}

describe("ArchExec.summary", () => {
  it("按契约传参、解析数组", async () => {
    const d = desk();
    const r = await new ArchExec({ env: { ARCH_DESK: d } }).summary({ archProject: "gix3", ids: ["core.plan", "core.task"] });
    expect(r.error).toBeNull();
    expect(r.modules).toEqual([
      { id: "core.plan", name: "名core.plan", summary: "干core.plan", stratum: "业务模块", parent: null, deep_link: "#/p/gix3?sel=m:core.plan" },
      { id: "core.task", name: "名core.task", summary: "干core.task", stratum: "业务模块", parent: null, deep_link: "#/p/gix3?sel=m:core.task" },
    ]);
  }, 30_000);
  it("命令失败 / 输出不是 JSON / 没有 ARCH_DESK：不抛，写 error", async () => {
    const d = desk();
    expect((await new ArchExec({ env: { ARCH_DESK: d, FAKE_SUMMARY: "fail" } }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/退出码 3/);
    expect((await new ArchExec({ env: { ARCH_DESK: d, FAKE_SUMMARY: "junk" } }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/不是 JSON/);
    const saved = process.env.ARCH_DESK;
    delete process.env.ARCH_DESK;
    try {
      expect((await new ArchExec({ env: {} }).summary({ archProject: "gix3", ids: ["a"] })).error).toMatch(/ARCH_DESK/);
    } finally {
      if (saved !== undefined) process.env.ARCH_DESK = saved;
    }
  }, 30_000);
});
