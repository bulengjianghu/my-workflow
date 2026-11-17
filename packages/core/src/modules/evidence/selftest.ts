import { z } from "zod";
import { defineTool } from "../../tools/define.ts";
import { matchCases, parseJunit, parseTestRef } from "./junit.ts";
import { parseTap } from "./tap.ts";
import { judgeL3 } from "./judge-l3.ts";
import { judgeRemote } from "./judge-remote.ts";
import { mapCaseResults, caseResultsSummary } from "./cases.ts";
import { CheckCase } from "../../domain/entities.ts";

/**
 * 取证适配器自检（gix#10002）：装机体检（doctor）用内置样例产物把每个「读报告 / 判证据」的程序空跑一遍，
 * 坏了当场报，不等真取证的时候才暴露。纯函数、不碰库、不连外部服务。
 */

interface AdapterResult {
  adapter: string;
  ok: boolean;
  detail: string;
}

/** 期望与实际都不相等时报差异 */
const expectEq = (what: string, got: unknown, want: unknown): string | null =>
  JSON.stringify(got) === JSON.stringify(want) ? null : `${what}：得到 ${JSON.stringify(got)}，应为 ${JSON.stringify(want)}`;

const JUNIT_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="vitest" tests="4" failures="1">
  <testsuite name="test/demo.test.ts">
    <testcase classname="test/demo.test.ts" name="整包全绿" time="0.001"/>
    <testcase classname="test/demo.test.ts" name="a &gt; 往回拖 10 秒 1 秒内出画面" time="0.010"/>
    <testcase classname="test/demo.test.ts" name="a &gt; 卡住不动" time="0.020"><failure type="AssertionError" message="expected true to be false">AssertionError: expected true to be false</failure></testcase>
    <testcase classname="test/demo.test.ts" name="a &gt; 手动跳过" time="0"><skipped/></testcase>
  </testsuite>
</testsuites>`;

const TAP_SAMPLE = `TAP version 13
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
`;

const NODE_TAP_SAMPLE = `TAP version 13
# Subtest: 套件
    # Subtest: 子用例
    ok 1 - 子用例
      ---
      duration_ms: 0.2
      type: 'test'
      ...
    1..1
ok 1 - 套件
  ---
  duration_ms: 0.5
  type: 'test'
  ...
`;

const L3_SAMPLE = {
  schema: "l3-report/v1",
  runId: "smoke-selftest",
  sdk: { sdkCommit: "0123456789abcdef0123456789abcdef01234567", artifacts: [{ path: "dist/player.js", sha256: "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899" }], manifestDigest: "digest-selftest" },
  demo: { commit: "9999999999999999999999999999999999999999", dirty: false },
  cases: [
    { caseId: "首屏", revision: 1, status: "passed" },
    { caseId: "回拖", revision: 2, status: "passed" },
  ],
  stats: { total: 2, passed: 2 },
  environment: { environmentClass: "local-browser", browser: "Chrome", os: "macOS", driver: "selftest" },
  owner: { conclusion: "自己跑的", name: "selftest" },
};

const REMOTE_FP = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
const REMOTE_REPORT = {
  schemaVersion: "remote.debug.report/1",
  debugId: "dbg-selftest",
  deviceName: "iPhone 自检",
  platform: "ios",
  runs: [{ runId: "run-selftest-1" }],
};
const REMOTE_RECORD = {
  schemaVersion: "remote.debug.run/1",
  runId: "run-selftest-1",
  debugId: "dbg-selftest",
  phase: "finished",
  assertionState: "passed",
  platform: "ios",
  app: { id: "app-selftest" },
  evidence: { state: "complete" },
  package: { sha256: REMOTE_FP },
  assertions: [{ kind: "app", key: "packageSha", value: REMOTE_FP, result: "passed" }, { kind: "log", contains: `gix-build ${REMOTE_FP.slice(0, 16)}`, result: "passed" }],
};

export function runSelftest(): { ok: boolean; adapters: AdapterResult[] } {
  const out: AdapterResult[] = [];
  const check = (adapter: string, fn: () => string | null) => {
    try {
      const problem = fn();
      out.push({ adapter, ok: problem === null, detail: problem ?? "样例产物按预期解析 / 判定" });
    } catch (e) {
      out.push({ adapter, ok: false, detail: `抛错：${(e as Error).message}` });
    }
  };

  check("junit 解析", () => {
    const cs = parseJunit(JUNIT_SAMPLE);
    const eq =
      expectEq("用例数", cs.length, 4) ??
      expectEq("状态分布", cs.map((c) => c.status), ["passed", "passed", "failed", "skipped"]) ??
      expectEq("失败归类", cs[2]?.failure?.kind, "assertion") ??
      expectEq("describe 链对得上", matchCases(cs, "test/demo.test.ts › 卡住不动").length, 1);
    return eq ?? null;
  });

  check("TAP 解析", () => {
    const cs = parseTap(TAP_SAMPLE);
    let eq =
      expectEq("用例数", cs.length, 4) ??
      expectEq("顶层文件名", [...new Set(cs.map((c) => c.classname))], ["test/demo.test.ts", "test/other.test.ts"]) ??
      expectEq("状态分布", cs.map((c) => c.status), ["passed", "failed", "skipped", "failed"]) ??
      expectEq("describe 链", cs[0]?.name, "test/demo.test.ts > 首屏 1 秒内出画面") ??
      expectEq("失败信息", cs[1]?.failure?.message, "AssertionError: expected 5000 to be 1000");
    // node --test 真实输出：声明在前、子结果先于父结果（RV 第 1 轮意见）
    const ns = parseTap(NODE_TAP_SAMPLE);
    eq =
      expectEq("node 用例数", ns.length, 1) ??
      expectEq("node 套件链", ns[0]?.name, "套件 > 子用例") ??
      expectEq("node classname", ns[0]?.classname, "套件") ??
      expectEq("node 状态", ns[0]?.status, "passed");
    return eq ?? null;
  });

  check("L3 冒烟报告判定", () => {
    const j = judgeL3(L3_SAMPLE, { caseIds: ["首屏", "回拖"], expectedFingerprint: null, requireDevice: false });
    return (
      expectEq("结论", j.outcome, "pass") ??
      expectEq("包指纹", j.buildHash?.length, 64) ??
      expectEq("构建提交", j.sdkCommit, "0123456789abcdef0123456789abcdef01234567")
    );
  });

  check("Remote 封存报告判定", () => {
    const j = judgeRemote(REMOTE_REPORT, [REMOTE_RECORD], { fingerprint: REMOTE_FP, assertions: REMOTE_RECORD.assertions, minRuns: 1 });
    return expectEq("结论", j.outcome, "pass") ?? expectEq("包身份核实", j.runs[0]?.buildVerified, true);
  });

  check("情形 ↔ 用例对应", () => {
    const cs = parseJunit(JUNIT_SAMPLE);
    const cases = CheckCase.array().parse([
      { situation: "往回拖 10 秒出画面", test: "test/demo.test.ts › 往回拖 10 秒 1 秒内出画面" },
      { situation: "卡住", test: "test/demo.test.ts › 卡住不动" },
      { situation: "没写用例的情形", expect: "出画面" },
    ]);
    const r = mapCaseResults(cases, cs);
    return (
      expectEq("结果", r.map((x) => x.status), ["passed", "failed", "not_found"]) ??
      expectEq("汇总", caseResultsSummary(r), "3 条情形：1 过、1 败；1 条没对上用例（没写用例的情形）") ??
      expectEq("测试引用拆解", parseTestRef("test/demo.test.ts › 用例名"), { file: "test/demo.test.ts", name: "用例名" })
    );
  });

  return { ok: out.every((x) => x.ok), adapters: out };
}

export const adaptersSelftest = defineTool({
  name: "adapters_selftest",
  description:
    "取证适配器自检（只读）：用 GIX 内置的样例产物（junit、TAP、L3 冒烟报告、Remote 封存报告）把每个「读报告 / 判证据」的程序空跑一遍，坏了当场报。" +
    "装机体检（gix3 doctor）与项目登记后排查取证问题时调；全部通过 ok=true。",
  input: z.object({}),
  readOnly: true,
  async handler() {
    const r = runSelftest();
    const bad = r.adapters.filter((x) => !x.ok);
    return {
      data: r,
      next: {
        text: r.ok ? `取证适配器自检：${r.adapters.length} 个全部按预期（${r.adapters.map((x) => x.adapter).join("、")}）` : `取证适配器自检：${bad.length} 个坏了（${bad.map((x) => x.adapter).join("、")}）：${bad.map((x) => x.detail).join("；")}`,
        waiting_on: r.ok ? "none" : "human",
      },
    };
  },
});
