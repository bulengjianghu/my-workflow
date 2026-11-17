import type { CheckCase } from "../../domain/entities.ts";
import { matchCases, type JunitCase } from "./junit.ts";
/**
 * 情形 ↔ 用例（gix#10002）：检查项判据里的每条情形，到跑出来的逐用例清单（junit / TAP）里找它的用例，
 * 出一份「一条情形一个结果」。找不到用例 = not_found（没对上），如实显示，不改变整体结论。
 */

export interface CaseResult {
  situation: string;
  expect: string | null;
  test: string | null;
  status: "passed" | "failed" | "skipped" | "not_found";
  /** 对上的用例名（原始清单里的写法；not_found 为 null） */
  case_name: string | null;
  /** 失败用例的失败说明（junit failure message / TAP YAML message） */
  message: string | null;
}

/** 情形列表里的用例名写成 `文件 › 用例名` 或裸用例名；没写用例的情形算没对上 */
export function mapCaseResults(cases: readonly CheckCase[] | undefined | null, all: JunitCase[]): CaseResult[] {
  return (cases ?? []).map((c) => {
    if (!c.test) return { situation: c.situation, expect: c.expect ?? null, test: null, status: "not_found" as const, case_name: null, message: null };
    const withFile = /[›>]/.test(c.test);
    let hit = withFile
      ? matchCases(all, c.test)
      : all.filter((x) => x.name === c.test!.trim() || x.name.endsWith(` > ${c.test!.trim()}`)); // 裸用例名：跨文件按名找
    // 文件级条目（name = 文件名，junit 的编译失败 / TAP 的顶层 not ok）不是具体用例：有具体命中就只看具体的
    const specific = hit.filter((x) => x.name !== x.classname);
    if (specific.length) hit = specific;
    if (hit.length === 0) return { situation: c.situation, expect: c.expect ?? null, test: c.test, status: "not_found" as const, case_name: null, message: null };
    const failed = hit.find((x) => x.status === "failed");
    if (failed) return { situation: c.situation, expect: c.expect ?? null, test: c.test, status: "failed" as const, case_name: failed.name, message: failed.failure?.message ?? null };
    if (hit.every((x) => x.status === "skipped"))
      return { situation: c.situation, expect: c.expect ?? null, test: c.test, status: "skipped" as const, case_name: hit[0]!.name, message: null };
    return { situation: c.situation, expect: c.expect ?? null, test: c.test, status: "passed" as const, case_name: hit.find((x) => x.status === "passed")!.name, message: null };
  });
}

/** 情形结果的汇总一句话（放证据 reason 后面 / 界面上） */
export function caseResultsSummary(results: readonly CaseResult[]): string {
  if (!results.length) return "";
  const passed = results.filter((r) => r.status === "passed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const miss = results.filter((r) => r.status === "not_found" || r.status === "skipped");
  const parts = [`${results.length} 条情形：${passed} 过${failed ? `、${failed} 败` : ""}`];
  if (miss.length) parts.push(`${miss.length} 条没对上用例（${miss.map((m) => m.situation).join("、").slice(0, 200)}）`);
  return parts.join("；");
}
