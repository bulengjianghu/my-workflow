import { describe, expect, it } from "vitest";
import { parseJunit } from "../../src/modules/evidence/junit.ts";
import { parseTap } from "../../src/modules/evidence/tap.ts";
import { caseResultsSummary, mapCaseResults } from "../../src/modules/evidence/cases.ts";
import { runSelftest } from "../../src/modules/evidence/selftest.ts";
import { CheckCase } from "../../src/domain/entities.ts";

/** TAP 逐用例解析、情形 ↔ 用例对应、取证适配器自检（gix#10002） */

describe("parseTap", () => {
  it("vitest 风格：顶层文件、子测试 describe 链、失败 YAML、# SKIP、# time 注释", () => {
    const cs = parseTap(`TAP version 13
1..2
ok 1 - test/demo.test.ts # time=3942.24ms {
    1..3
    ok 1 - 首屏 1 秒内出画面 # time=1.13ms
    not ok 2 - 往回拖 10 秒后画面卡住 # time=2.85ms
      ---
        message: 'AssertionError: expected 5000 to be 1000'
        severity: fail
      ...
    ok 3 - 弱网降清晰度 # SKIP
}
not ok 2 - test/other.test.ts # time=10ms
`);
    expect(cs.map((c) => [c.classname, c.name, c.status])).toEqual([
      ["test/demo.test.ts", "test/demo.test.ts > 首屏 1 秒内出画面", "passed"],
      ["test/demo.test.ts", "test/demo.test.ts > 往回拖 10 秒后画面卡住", "failed"],
      ["test/demo.test.ts", "test/demo.test.ts > 弱网降清晰度", "skipped"],
      ["test/other.test.ts", "test/other.test.ts", "failed"],
    ]);
    expect(cs[1]!.failure?.message).toBe("AssertionError: expected 5000 to be 1000");
    expect(cs[1]!.failure?.kind).toBe("assertion");
  });

  it("node --test 风格（真实输出，RV 意见）：# Subtest 声明、子结果先出、父套件结果后出", () => {
    const cs = parseTap(`TAP version 13
# Subtest: a suite
    # Subtest: a child
    ok 1 - a child
      ---
      duration_ms: 0.21475
      type: 'test'
      ...
    1..1
ok 1 - a suite
  ---
  duration_ms: 0.518375
  type: 'test'
  ...
# Subtest: b top
not ok 2 - b top
  ---
  duration_ms: 0.2715
  failureType: 'testCodeFailure'
  error: 'expected 5000 to be 1000'
  name: 'AssertionError'
  code: 'ERR_ASSERTION'
  ...
`);
    // a suite 有子用例：按套件处理不单独算；套件链、classname 都来自声明栈
    expect(cs.map((c) => [c.classname, c.name, c.status])).toEqual([
      ["a suite", "a suite > a child", "passed"],
      ["b top", "b top", "failed"],
    ]);
    expect(cs[1]!.failure?.message).toBe("expected 5000 to be 1000");
    expect(cs[1]!.failure?.kind).toBe("assertion");
    expect(cs[1]!.failure?.type).toBe("AssertionError");
  });

  it("node --test 多文件：顶层平铺声明（无文件级套件）、连续编号", () => {
    const cs = parseTap(`TAP version 13
# Subtest: a suite
    # Subtest: a child
    ok 1 - a child
      ---
      duration_ms: 0.2
      type: 'test'
      ...
ok 1 - a suite
  ---
  duration_ms: 0.5
  type: 'test'
  ...
# Subtest: b top
ok 2 - b top
  ---
  duration_ms: 0.3
  type: 'test'
  ...
`);
    expect(cs.map((c) => [c.classname, c.name, c.status])).toEqual([
      ["a suite", "a suite > a child", "passed"],
      ["b top", "b top", "passed"],
    ]);
  });

  it("Node 22 真实输出回归（fixtures/node22-tap-sample.tap）：嵌套、断言红、skip、跨文件平铺", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const path = await import("node:path");
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "node22-tap-sample.tap");
    const cs = parseTap(readFileSync(file, "utf8"));
    expect(cs.map((c) => [c.classname, c.name, c.status])).toEqual([
      ["平铺顶层", "平铺顶层", "passed"],
      ["外层套件", "外层套件 > 内层通过", "passed"],
      ["外层套件", "外层套件 > 内层断言红", "failed"],
      ["外层套件", "外层套件 > 内层跳过", "skipped"],
    ]);
    const red = cs[2]!;
    expect(red.failure?.kind).toBe("assertion");
    expect(red.failure?.message).toContain("5000");
  });

  it("不是 TAP / 空文本 → 0 个用例，不抛错", () => {
    expect(parseTap("")).toEqual([]);
    expect(parseTap("hello world\nnot tap at all")).toEqual([]);
  });
});

describe("mapCaseResults：情形 ↔ 用例", () => {
  const all = parseJunit(`<?xml version="1.0"?><testsuites><testsuite name="test/demo.test.ts">
    <testcase classname="test/demo.test.ts" name="a &gt; 往回拖 10 秒 1 秒内出画面" time="1"/>
    <testcase classname="test/demo.test.ts" name="a &gt; 卡住不动" time="1"><failure type="AssertionError" message="期望 1 秒内出画面">AssertionError: expected 5000 to be 1000</failure></testcase>
    <testcase classname="test/other.test.ts" name="跨文件裸名用例" time="1"/>
  </testsuite></testsuites>`);

  it("带文件的用例名 → 每条情形自己的结果", () => {
    const cases = CheckCase.array().parse([
      { situation: "往回拖 10 秒出画面", test: "test/demo.test.ts › 往回拖 10 秒 1 秒内出画面" },
      { situation: "卡住", test: "test/demo.test.ts › 卡住不动" },
      { situation: "没写用例", expect: "出画面" },
      { situation: "对不上", test: "test/demo.test.ts › 不存在的用例" },
    ]);
    const r = mapCaseResults(cases, all);
    expect(r.map((x) => x.status)).toEqual(["passed", "failed", "not_found", "not_found"]);
    expect(r[0]!.case_name).toBe("a > 往回拖 10 秒 1 秒内出画面");
    expect(r[1]!.message).toContain("期望 1 秒内出画面");
  });

  it("裸用例名跨文件找；判据没情形 → 空列表", () => {
    const r = mapCaseResults(CheckCase.array().parse([{ situation: "裸名", test: "跨文件裸名用例" }]), all);
    expect(r[0]).toMatchObject({ status: "passed", case_name: "跨文件裸名用例" });
    expect(mapCaseResults(undefined, all)).toEqual([]);
  });

  it("汇总一句话：过 / 败 / 没对上", () => {
    const cases = CheckCase.array().parse([
      { situation: "过", test: "test/demo.test.ts › 往回拖 10 秒 1 秒内出画面" },
      { situation: "败", test: "test/demo.test.ts › 卡住不动" },
      { situation: "缺", test: "test/demo.test.ts › 不存在" },
    ]);
    expect(caseResultsSummary(mapCaseResults(cases, all))).toBe("3 条情形：1 过、1 败；1 条没对上用例（缺）");
    expect(caseResultsSummary([])).toBe("");
  });
});

describe("adapters_selftest：样例产物空跑各取证适配器", () => {
  it("全部按预期", () => {
    const r = runSelftest();
    expect(r.ok, r.adapters.filter((x) => !x.ok).map((x) => `${x.adapter}: ${x.detail}`).join("; ")).toBe(true);
    expect(r.adapters.map((x) => x.adapter)).toEqual(["junit 解析", "TAP 解析", "L3 冒烟报告判定", "Remote 封存报告判定", "情形 ↔ 用例对应"]);
  });
});
