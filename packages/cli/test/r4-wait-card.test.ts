import { describe, expect, it } from "vitest";
import type { ClientConfig, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

/**
 * 第二轮 R4（L-93）：gix3 wait 只带 --card（立项卡还没有任务）：只盯这张卡，状态一变就结束并打印；到点没动静也结束。
 * 不要求智能体身份、不续期；任务号写法（gix3 wait <项目> <任务> --card）照旧。
 */
function fake(o: { at?: number; status?: string; type?: string; task?: string | null }) {
  let t = 0;
  const calls: Array<[string, Record<string, unknown>]> = [];
  const client: ToolClient = {
    async call(tool, input = {}) {
      calls.push([tool, input]);
      if (tool !== "card_get") return { ok: false, code: "unexpected", message: tool, hint: "" };
      const done = o.at !== undefined && t >= o.at;
      return {
        ok: true,
        data: { code: input.card, type: o.type ?? "intake", status: done ? (o.status ?? "confirmed") : "pending", task: done && o.task ? { ref: o.task } : null, decided: done ? { by: "human:qingkong" } : null, payload: {} },
      };
    },
  };
  return { client, calls, clock: { now: () => t, sleep: async (ms: number) => void (t += ms) } };
}
const NOBODY: ClientConfig = { baseUrl: "http://x", token: "", actor: "" };

async function go(args: string[], g: ReturnType<typeof fake>) {
  const lines: string[] = [];
  const code = await run(["wait", ...args], { client: g.client, clock: g.clock, config: NOBODY, out: (l) => lines.push(l), err: () => {} });
  return { code, lines, result: JSON.parse(lines.at(-1)!) };
}

describe("gix3 wait --card（只等一张卡）", () => {
  it("立项卡被确认：结束、打印建成的任务；不带项目、不要求 GIX3_ACTOR", async () => {
    const g = fake({ at: 30_000, task: "gix3#10030" });
    const r = await go(["--card", "K-60"], g);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe("K-60 已确认（human:qingkong），已建任务 gix3#10030");
    expect(r.result).toMatchObject({ woke: true, events: [{ card: "K-60", status: "confirmed", task: "gix3#10030" }], waited_seconds: 30 });
    expect(g.calls.every(([tool]) => tool === "card_get")).toBe(true);
    expect(g.calls[0]![1]).toEqual({ card: "K-60" });
  });

  it("带项目、退回重写也叫醒；开始等之前就有结果的说清", async () => {
    const r = await go(["gix3", "--card", "K-61"], fake({ at: 0, status: "revise" }));
    expect(r.lines[0]).toBe("K-61 要改（退回重写）（human:qingkong）（开始等之前就有结果了）");
    expect(r.lines[1]).toMatch(/带 card 重写/);
  });

  it("到点没动静：说「没等到」，不算出错", async () => {
    const r = await go(["--card", "K-62", "--timeout", "1m", "--interval", "10s"], fake({}));
    expect(r.code).toBe(0);
    expect(r.lines[0]).toMatch(/^没等到：等满 1 分钟，K-62 还没结果/);
    expect(r.result).toMatchObject({ woke: false, reason: "timeout", waited_seconds: 60 });
  });

  it("卡号写错照旧报用法", async () => {
    const r = await run(["wait", "--card", "62"], { client: fake({}).client, config: NOBODY, out: () => {}, err: () => {} });
    expect(r).toBe(1);
  });
});
