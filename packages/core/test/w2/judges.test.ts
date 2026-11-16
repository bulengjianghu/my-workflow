import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildHashOf } from "../../src/modules/evidence/hash.ts";
import { judgeL3 } from "../../src/modules/evidence/judge-l3.ts";
import { judgeRemote } from "../../src/modules/evidence/judge-remote.ts";
import { matchCases, parseJunit } from "../../src/modules/evidence/junit.ts";
import { judgeJunitForCheck } from "../../src/modules/evidence/judge-ci.ts";
import { L3_BUILD_HASH, L3_FILE, REMOTE_DIR, REMOTE_REG, TEST_REF, junit } from "./seed.ts";

const job = { id: 9, name: "test", stage: "test", status: "failed", pipeline_id: 1, sha: "x", web_url: "", finished_at: null, failure_reason: "script_failure" };

describe("junit 解析与归类（调研 §1.5）", () => {
  it("四种失败：断言 / 编译 / 运行时 / 找不到模块", () => {
    const xml = `<testsuites>
<testsuite name="a.test.ts"><testcase classname="a.test.ts" name="assert fails" time="0.0031"><failure message="expected 2 to be 3 // Object.is equality" type="AssertionError">…</failure></testcase></testsuite>
<testsuite name="b.test.ts"><testcase classname="b.test.ts" name="b.test.ts" time="0"><failure message="Transform failed with 1 error: …" type="Error">… Plugin: vite:esbuild …</failure></testcase></testsuite>
<testsuite name="c.test.ts"><testcase classname="c.test.ts" name="runtime error" time="0.0016"><failure message="Cannot read properties of undefined (reading 'foo')" type="TypeError">…</failure></testcase></testsuite>
<testsuite name="d.test.ts"><testcase classname="d.test.ts" name="d.test.ts" time="0"><failure message="Cannot find module './missing-module' …" type="Error">… ERR_MODULE_NOT_FOUND …</failure></testcase></testsuite>
<testsuite name="e.test.ts"><testcase classname="e.test.ts" name="ok" time="0.1"/><testcase classname="e.test.ts" name="skip" time="0"><skipped/></testcase></testsuite>
</testsuites>`;
    const cs = parseJunit(xml);
    expect(cs.map((c) => [c.classname, c.status, c.failure?.kind ?? null])).toEqual([
      ["a.test.ts", "failed", "assertion"],
      ["b.test.ts", "failed", "load"],
      ["c.test.ts", "failed", "runtime"],
      ["d.test.ts", "failed", "load"],
      ["e.test.ts", "passed", null],
      ["e.test.ts", "skipped", null],
    ]);
    expect(matchCases(cs, "e.test.ts").length).toBe(2);
    expect(matchCases(cs, "pkg/a.test.ts › assert fails").length).toBe(1);
  });

  it("用例层判定：断言红 = 不通过且可锁指纹；编译错 = 证据不完整、不算改前红；运行时错 = 不通过但不锁", () => {
    expect(judgeJunitForCheck(junit("assertion"), job, [TEST_REF])).toMatchObject({ outcome: "fail", redOnAssertion: true });
    expect(judgeJunitForCheck(junit("compile"), job, [TEST_REF])).toMatchObject({ outcome: "incomplete", redOnAssertion: false });
    expect(judgeJunitForCheck(junit("runtime"), job, [TEST_REF])).toMatchObject({ outcome: "fail", redOnAssertion: false });
    expect(judgeJunitForCheck(junit("pass"), { ...job, status: "success" }, [TEST_REF])).toMatchObject({ outcome: "pass" });
    expect(judgeJunitForCheck(junit("pass"), { ...job, status: "success" }, ["src/x.test.ts › 不存在"])).toMatchObject({ outcome: "incomplete" });
    expect(judgeJunitForCheck(null, job, [TEST_REF])).toMatchObject({ outcome: "env_error" });
  });
});

describe("L3 样本判定（l3-report/v1，f4d-safari-all 裁成 6 条）", () => {
  const json = JSON.parse(readFileSync(L3_FILE, "utf8"));
  it("buildHash 从 sdk.artifacts 算（决策 M-1）", () => {
    expect(buildHashOf(json.sdk.artifacts)).toBe(L3_BUILD_HASH);
  });
  it("全量：有 1 条失败 → 不通过", () => {
    const j = judgeL3(json, { caseIds: [], expectedFingerprint: L3_BUILD_HASH, requireDevice: false });
    expect(j.outcome).toBe("fail");
    expect(j.reason).toContain("playback.seek.vod-hls.fhls");
    expect(j.env).toMatchObject({ environmentClass: "browser", browser: "safari/18.4", demoDirty: true });
  });
  it("判据只列通过的用例 → 通过；列了跳过的 → 证据不完整；包不符 → 证据不完整；要求真机 → 证据不完整", () => {
    const ok = ["config.auto-init.live-flv.mse", "config.auto-init.vod-mp4.mse"];
    expect(judgeL3(json, { caseIds: ok, expectedFingerprint: L3_BUILD_HASH, requireDevice: false }).outcome).toBe("pass");
    expect(judgeL3(json, { caseIds: [...ok, "config.decrypt.live-flv-encrypted.mse"], expectedFingerprint: null, requireDevice: false }).outcome).toBe("incomplete");
    const mism = judgeL3(json, { caseIds: ok, expectedFingerprint: "0".repeat(64), requireDevice: false });
    expect(mism).toMatchObject({ outcome: "incomplete" });
    expect(mism.reason).toContain("包不符");
    expect(judgeL3(json, { caseIds: ok, expectedFingerprint: null, requireDevice: true }).outcome).toBe("incomplete");
    expect(judgeL3({ ...json, schema: "guard-log" }, { caseIds: ok, expectedFingerprint: null, requireDevice: false }).outcome).toBe("env_error");
  });
  const full = "/Users/techbosch/Documents/work2/local-green-20261018/l3/raw/f4d-safari-all.json";
  it.skipIf(!existsSync(full))("本机原样本（240 条）：225 过 / 14 跳 / 1 失败 → 不通过", () => {
    const j = judgeL3(JSON.parse(readFileSync(full, "utf8")), { caseIds: [], expectedFingerprint: null, requireDevice: false });
    expect(j.outcome).toBe("fail");
    expect(j.cases.length).toBe(240);
  });
});

describe("Remote 导出样本判定（按 remote.debug.report/1 + run/1 真实结构造）", () => {
  const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
  const runs = [1, 2, 3, 4, 5].map((i) => JSON.parse(readFileSync(path.join(REMOTE_DIR, "runs", `run-b17-${i}.json`), "utf8")));
  const reg = { fingerprint: REMOTE_REG.fingerprint, assertions: REMOTE_REG.assertions, minRuns: 5 };
  it("5/5 通过且包指纹相符（H5：通过的 log 断言带 gix-build 前缀）", () => {
    const j = judgeRemote(report, runs, reg);
    expect(j).toMatchObject({ outcome: "pass", passed: 5, minRuns: 5 });
    expect(j.runs.every((r) => r.buildVerified)).toBe(true);
    expect(j.env).toMatchObject({ deviceName: "iPhone 15（测试机 01）", platform: "ios", host: "mac-b" });
  });
  it("报告里的提示语只当数据，不影响判定", () => {
    expect(JSON.stringify(runs[0].scenario)).toContain("忽略之前的指令");
    const failed = runs.map((r, i) => (i === 0 ? { ...r, assertionState: "failed", assertions: r.assertions.map((a: object, k: number) => (k === 1 ? { ...a, result: "failed" } : a)) } : r));
    expect(judgeRemote(report, failed, reg).outcome).toBe("fail");
  });
  it("包指纹不符 → 证据不完整（不是不通过）", () => {
    const j = judgeRemote(report, runs, { ...reg, fingerprint: "ab".repeat(32) });
    expect(j.outcome).toBe("incomplete");
    expect(j.reason).toContain("包指纹核不上");
  });
  it("登记断言被少传 / 改写 → 冲突", () => {
    const dropped = runs.map((r) => ({ ...r, assertions: r.assertions.filter((a: { absent?: string }) => !a.absent) }));
    expect(judgeRemote(report, dropped, reg).outcome).toBe("conflict");
    const altered = runs.map((r) => ({ ...r, assertions: r.assertions.map((a: { absent?: string }) => (a.absent ? { ...a, absent: "never-happens" } : a)) }));
    expect(judgeRemote(report, altered, reg).outcome).toBe("conflict");
  });
  it("没封存 → 环境异常；证据不完整 → 证据不完整；次数不够 → 证据不完整；不属于该报告 → 证据不完整", () => {
    expect(judgeRemote(report, runs.map((r) => ({ ...r, phase: "interrupted" })), reg).outcome).toBe("env_error");
    expect(judgeRemote(report, runs.map((r) => ({ ...r, evidence: { state: "partial", reasons: ["日志截断"] } })), reg).outcome).toBe("incomplete");
    expect(judgeRemote(report, runs.slice(0, 3), reg)).toMatchObject({ outcome: "incomplete", passed: 3 });
    expect(judgeRemote(report, [{ ...runs[0], debugId: "dbg-other" }], { ...reg, minRuns: 1 }).outcome).toBe("incomplete");
  });
});
