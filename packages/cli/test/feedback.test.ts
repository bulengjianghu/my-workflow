import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

const fake = (env: Envelope): ToolClient & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, call: async (tool, input) => (calls.push([tool, input]), env) };
};
const collect = () => {
  const lines: string[] = [];
  return { lines, out: (l: string) => lines.push(l) };
};

describe("gix3 question / reject / calibrate（S7、S8）", () => {
  it("question：多词问题拼起来，--anchor 拆成 kind / ref", async () => {
    const client = fake({ ok: true, data: { question: "Q-3", task: "media-platform#104" }, next: { text: "已追问", waiting_on: "agent" } });
    const o = collect();
    expect(await run(["question", "media-platform", "#104", "缓存", "为什么是", "5 分钟", "--anchor", "check:C2"], { client, out: o.out })).toBe(0);
    expect(client.calls).toEqual([["review_question", { project: "media-platform", task: "#104", text: "缓存 为什么是 5 分钟", anchor: { kind: "check", ref: "C2" } }]]);
    expect(o.lines[0]).toBe("已追问 Q-3 · media-platform#104");
    // 文件路径里带冒号也只按第一个冒号拆
    await run(["question", "p", "#1", "这行？", "--anchor", "file:src/a.ts:12"], { client, out: o.out });
    expect(client.calls[1]).toEqual(["review_question", { project: "p", task: "#1", text: "这行？", anchor: { kind: "file", ref: "src/a.ts:12" } }]);
  });

  it("question：缺问题或 anchor 写错给用法，不调工具", async () => {
    const client = fake({ ok: true, data: null });
    const o = collect();
    expect(await run(["question", "p", "#1"], { client, out: o.out })).toBe(1);
    expect(await run(["question", "p", "#1", "问", "--anchor", "foo:x"], { client, out: o.out })).toBe(1);
    expect(await run(["question", "p", "#1", "问", "--anchor", "check:"], { client, out: o.out })).toBe(1);
    expect(client.calls).toEqual([]);
    expect(o.lines.join("\n")).toContain("用法");
  });

  it("reject：带回意见号和重判结果", async () => {
    const client = fake({ ok: true, data: { task: "p#1", reason_label: "方向不对", mr_iid: 9, finding: "0123456789abcdef", regate: { mr_iid: 9, result: "fail" }, note: { ok: true } } });
    const o = collect();
    expect(await run(["reject", "p", "#1", "--reason", "direction", "不对"], { client, out: o.out })).toBe(0);
    expect(o.lines).toEqual(["已打回 p#1（方向不对）", "记为人工审核意见 01234567：智能体下结论前挡合入门", "!9 门已重判：fail", "已在 !9 上写打回备注"]);
  });

  it("reject：理由、原话、--mr；备注写失败也算成功并说明", async () => {
    const client = fake({ ok: true, data: { task: "p#1", reason_label: "看不懂", mr_iid: 9, note: { ok: false, error: "403" } } });
    const o = collect();
    expect(await run(["reject", "p", "#1", "--reason", "unclear", "追问了", "还是不懂", "--mr", "9"], { client, out: o.out })).toBe(0);
    expect(client.calls).toEqual([["review_reject", { project: "p", task: "#1", reason: "unclear", text: "追问了 还是不懂", mr_iid: 9 }]]);
    expect(o.lines).toEqual(["已打回 p#1（看不懂）", "MR 备注没写上：403（打回已记）"]);
  });

  it("reject：缺理由 / 理由不对 / --mr 不是数，给用法", async () => {
    const client = fake({ ok: true, data: null });
    const o = collect();
    expect(await run(["reject", "p", "#1", "原话"], { client, out: o.out })).toBe(1);
    expect(await run(["reject", "p", "#1", "--reason", "bad", "原话"], { client, out: o.out })).toBe(1);
    expect(await run(["reject", "p", "#1", "--reason", "other", "原话", "--mr", "x"], { client, out: o.out })).toBe(1);
    expect(client.calls).toEqual([]);
  });

  it("calibrate：逐任务一行 + 汇总比例；--since 透传", async () => {
    const client = fake({
      ok: true,
      data: {
        tasks: [
          { task: "p#1", title: "甲", readiness: "ready", rejects: { total: 1, direction: 1, unclear: 0, evidence: 0, other: 0 } },
          { task: "p#2", title: null, readiness: "needs_alignment", rejects: { total: 0, direction: 0, unclear: 0, evidence: 0, other: 0 } },
        ],
        summary: { ready: { tasks: 1, rejected_direction: 1, ratio: 1 }, needs_alignment: { tasks: 1, rejected_direction: 0, ratio: 0 }, no_start: { tasks: 0, rejected_direction: 0, ratio: null } },
      },
    });
    const o = collect();
    expect(await run(["calibrate", "p", "--since", "2026-11-01T00:00:00Z"], { client, out: o.out })).toBe(0);
    expect(client.calls).toEqual([["start_calibration", { project: "p", since: "2026-11-01T00:00:00Z" }]]);
    expect(o.lines[0]).toBe("p#1\t齐备直接开工\t打回：方向不对 1\t甲");
    expect(o.lines[1]).toBe("p#2\t找人对齐\t没打回");
    expect(o.lines).toContain("判断齐备直接开工 1 个，其中以方向不对打回 1 个（100%）");
    expect(o.lines.some((l) => l.startsWith("没有开始档案"))).toBe(false);
  });

  it("calibrate：没项目给用法；没数据说明", async () => {
    const o = collect();
    expect(await run(["calibrate"], { client: fake({ ok: true, data: null }), out: o.out })).toBe(1);
    const empty = fake({ ok: true, data: { tasks: [], summary: {} } });
    expect(await run(["calibrate", "p"], { client: empty, out: o.out })).toBe(0);
    expect(o.lines).toContain("还没有开始档案或打回记录");
  });
});
