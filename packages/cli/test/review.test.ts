import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

/** gix3 review（gix#10006 / L-25）：参数拼对、等结果、失败给 hint */
const scripted = (envs: Envelope[]): ToolClient & { calls: Array<[string, unknown]> } => {
  const calls: Array<[string, unknown]> = [];
  return { calls, call: async (tool, input) => (calls.push([tool, input]), envs.shift() ?? { ok: false, code: "x", message: "多调了", hint: "" }) };
};
const view = (o: Record<string, unknown>) => ({ run: "RV-1a2b3c4d", n: 1, reviewer: "codex", executor_family: "claude", commit: "abcdef1234", findings: 0, open: 0, card: null, error: null, ...o });

describe("gix3 review", () => {
  it("run：带审核者 / 合入请求，在审就等到结束", async () => {
    const client = scripted([
      { ok: true, data: view({ status: "running" }) },
      { ok: true, data: { runs: [view({ status: "done", findings: 2, open: 2 })] } },
    ]);
    const lines: string[] = [];
    expect(await run(["review", "run", "gix", "#10006", "--reviewer", "codex", "--mr", "10001"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([
      ["review_run", { project: "gix", task: "#10006", reviewer: "codex", mr_iid: 10001 }],
      ["review_run_status", { project: "gix", task: "#10006", run: "RV-1a2b3c4d", wait_seconds: 60 }],
    ]);
    expect(lines.at(-1)).toContain("意见 2 条，没结论 2");
  });

  it("run 失败给 hint；status 列最近几次；参数不对给用法", async () => {
    const lines: string[] = [];
    const bad = scripted([{ ok: false, code: "review_round_limit", message: "已经 2 轮", hint: "等人回答 K-9" }]);
    expect(await run(["review", "run", "gix", "#1", "--no-wait"], { client: bad, out: (l) => lines.push(l) })).toBe(1);
    expect(lines.join("\n")).toContain("等人回答 K-9");
    const st = scripted([{ ok: true, data: { runs: [view({ status: "done", n: 2, card: "K-9", open: 1 }), view({ status: "failed", error: "审核超时" })] } }]);
    const l2: string[] = [];
    expect(await run(["review", "status", "gix", "#1"], { client: st, out: (l) => l2.push(l) })).toBe(0);
    expect(l2[0]).toContain("等你 K-9");
    expect(l2[1]).toContain("审核超时");
    expect(await run(["review", "gix"], { client: st, out: () => undefined })).toBe(1);
  });

  it("allow：带原因调 review_allow；缺原因给用法；失败给 hint", async () => {
    const client = scripted([
      { ok: true, data: { task: "#10007", limit: 3, rounds_done: 2, allowances: 1 } },
      { ok: false, code: "bad_input", message: "智能体不能放行", hint: "只给人" },
    ]);
    const lines: string[] = [];
    const o = { client, out: (l: string) => lines.push(l) };
    expect(await run(["review", "allow", "gix", "#10007", "--reason", "方向改了"], o)).toBe(0);
    expect(client.calls[0]).toEqual(["review_allow", { project: "gix", task: "#10007", reason: "方向改了" }]);
    expect(lines.at(-1)).toBe("已放行：#10007 交叉审核上限 3 轮（已审完 2 轮），执行者可再调 review_run");
    expect(await run(["review", "allow", "gix", "#10007"], o)).toBe(1);
    expect(await run(["review", "allow", "gix", "#10007", "--reason", "x"], o)).toBe(1);
    expect(lines.at(-1)).toContain("只给人");
  });
});
