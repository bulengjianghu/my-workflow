import { describe, expect, it } from "vitest";
import { runWalk } from "./walk/scene1.ts";

describe("W4 场景一走查（按技能文字调工具）", () => {
  it("线索 → 立项卡 → 方案与验证卡 → 修复轮 → 汇报 → 合入门通过", async () => {
    const r = await runWalk({ port: 0 });
    const real = r.steps.filter((s) => !s.probe);
    expect(real.filter((s) => !s.ok && !s.expectedFail)).toEqual([]);
    const gate = r.steps.find((s) => s.tool === "gate_check")!;
    expect(gate.summary).toContain("result=pass");
    // F1-6 / F1-8：门判通过不推进阶段；真合入后对账推进到完成
    expect(r.steps.filter((s) => s.tool === "task_get").map((s) => s.summary)).toEqual([expect.stringContaining("门判后 stage=review_verify"), "stage=done"]);
    expect(r.steps.find((s) => s.tool === "deploy/hooks/session-end.sh")!.ok).toBe(true);
  }, 60000);
});
