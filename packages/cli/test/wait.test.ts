import { describe, expect, it } from "vitest";
import type { ClientConfig, Envelope, ToolClient } from "../src/client.ts";
import { parseDuration } from "../src/commands/wait.ts";
import { run } from "../src/run.ts";

/**
 * gix3 wait（gix#10015，L-48）：出卡后等人，有「要智能体动手」的动静就结束并打印；到点没动静也结束（不算出错）；等着时续期。
 * 假 GIX：一份事件表 + 卡状态；假时钟：sleep 推进时间，到点触发预先排好的动静。
 */

interface Ev { id: string; action: string; task: string | null; text: string; payload?: Record<string, unknown> }

function fakeGix(o: { cardStatus?: string; script?: Array<{ at: number; ev: Omit<Ev, "id"> }>; failUpdatesTimes?: number } = {}) {
  let t = 0;
  let nextId = 100;
  const events: Ev[] = [{ id: String(nextId++), action: "milestone.add", task: "#7", text: "#7 节点「开工」" }];
  const script = [...(o.script ?? [])];
  let failUpdates = o.failUpdatesTimes ?? 0;
  const calls: Array<[string, Record<string, unknown>]> = [];
  const fire = () => {
    while (script.length && script[0]!.at <= t) events.push({ id: String(nextId++), ...script.shift()!.ev });
  };
  const client: ToolClient = {
    async call(tool, input = {}) {
      calls.push([tool, input]);
      fire();
      if (tool === "updates") {
        if (failUpdates > 0) {
          failUpdates--;
          throw new Error("fetch failed");
        }
        const since = input.since ? Number(input.since) : null;
        const evs = since === null ? events.slice(-Number(input.limit ?? 50)) : events.filter((e) => Number(e.id) > since);
        return { ok: true, data: { me: "agent:s1", events: evs, cursor: evs.length ? evs.at(-1)!.id : String(since ?? 0), questions: [] } };
      }
      if (tool === "card_get") return { ok: true, data: { code: input.card, status: o.cardStatus ?? "pending", decided: o.cardStatus && o.cardStatus !== "pending" ? { by: "human:qingkong" } : null, payload: {} } };
      if (tool === "task_renew") return { ok: true, data: { task: "gix#7", n: 1, expires_at: new Date(t + 7200_000).toISOString() } };
      return { ok: false, code: "unknown", message: tool, hint: "" } as Envelope;
    },
  };
  const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) };
  return { client, clock, calls, now: () => t };
}

const AGENT: ClientConfig = { baseUrl: "http://x", token: "", actor: "agent:s1" };

async function wait(args: string[], g: ReturnType<typeof fakeGix>, config: ClientConfig = AGENT) {
  const lines: string[] = [];
  const errs: string[] = [];
  const code = await run(["wait", ...args], { client: g.client, clock: g.clock, config, out: (l) => lines.push(l), err: (l) => errs.push(l) });
  const last = lines.at(-1) ?? "";
  return { code, lines, errs, result: last.startsWith("{") ? JSON.parse(last) : null };
}

const decide = (card: string, decision: string, label: string) => ({ action: "card.decide", task: "#7", text: `${card} ${label}（human:qingkong）`, payload: { card, decision, type: "start" } });

describe("gix3 wait", () => {
  it("卡被确认：几秒内结束并打印「K-9 已确认」，退出码 0", async () => {
    const g = fakeGix({ script: [{ at: 25_000, ev: decide("K-9", "confirm", "已确认") }] });
    const r = await wait(["gix", "gix#7", "--card", "K-9"], g);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe("K-9 已确认（human:qingkong）");
    expect(r.lines.join("\n")).toContain("task_get 重读任务接着做");
    expect(r.result).toMatchObject({ woke: true, events: [{ action: "card.decide", card: "K-9" }] });
    expect(g.now()).toBeLessThanOrEqual(40_000); // 默认每 10 秒看一次
    expect(g.calls[0]).toEqual(["updates", { project: "gix", sessionId: "s1", limit: 1 }]);
    expect(g.calls[1]).toEqual(["card_get", { project: "gix", card: "K-9" }]);
  });

  it.each([
    ["退回重写", decide("K-9", "revise", "要改"), "K-9 要改"],
    ["作废", { action: "card.void", task: "#7", text: "K-9 作废：被 K-10 替换", payload: { card: "K-9", replaced_by: "K-10" } }, "K-9 作废"],
    ["人追问", { action: "question.ask", task: "#7", text: "#7 人追问 Q-1（human:qingkong）：为什么这样", payload: { question: "Q-1" } }, "人追问 Q-1"],
    ["人打回", { action: "review.reject", task: "#7", text: "#7 被打回（方向不对，human:qingkong）：重做", payload: {} }, "被打回"],
  ])("%s也叫醒", async (_name, ev, want) => {
    const g = fakeGix({ script: [{ at: 15_000, ev }] });
    const r = await wait(["gix", "#7", "--card", "K-9"], g);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toContain(want);
    expect(r.result.woke).toBe(true);
  });

  it("证据取到、节点、别的任务、别的卡都不叫醒；到点按「没等到」退出（C1：上限临时设成几分钟）", async () => {
    const g = fakeGix({
      script: [
        { at: 10_000, ev: { action: "evidence.fetch", task: "#7", text: "#7 evidence.fetch" } },
        { at: 20_000, ev: { action: "milestone.add", task: "#7", text: "#7 节点「x」" } },
        { at: 30_000, ev: decide("K-3", "confirm", "已确认") }, // 同任务别的卡
        { at: 40_000, ev: { ...decide("K-9", "confirm", "已确认"), task: "#8" } }, // 别的任务
      ],
    });
    const r = await wait(["gix", "gix#7", "--card", "K-9", "--timeout", "3m"], g);
    expect(r.code).toBe(0); // 没等到不算出错
    expect(r.lines[0]).toBe("没等到：等满 3 分钟，K-9 还没动静（不算出错）");
    expect(r.lines[1]).toContain("round_report 结束这一段，remaining 写「等 K-9」");
    expect(r.result).toEqual({ woke: false, reason: "timeout", waited_seconds: 180 });
    expect(g.now()).toBe(180_000);
  });

  it("不带 --card：任务上任何一张卡的确认都叫醒", async () => {
    const g = fakeGix({ script: [{ at: 10_000, ev: decide("K-3", "confirm", "已确认") }] });
    const r = await wait(["gix", "7"], g);
    expect(r.lines[0]).toBe("K-3 已确认（human:qingkong）");
  });

  it("开始等之前卡已经有结果：马上返回", async () => {
    const g = fakeGix({ cardStatus: "confirmed" });
    const r = await wait(["gix", "#7", "--card", "K-9"], g);
    expect(r.lines[0]).toBe("K-9 已确认（human:qingkong）（开始等之前就有结果了）");
    expect(r.result.woke).toBe(true);
    expect(g.now()).toBe(0);
  });

  it("默认最多等 4 小时；等着时每 25 分钟续期一次，不结束这一段", async () => {
    const g = fakeGix();
    const r = await wait(["gix", "gix#7", "--interval", "60s"], g);
    expect(r.lines[0]).toBe("没等到：等满 4 小时，gix#7 还没动静（不算出错）");
    const renews = g.calls.filter(([t]) => t === "task_renew");
    expect(renews).toHaveLength(9); // 25,50,…,225 分钟
    expect(renews[0]![1]).toEqual({ project: "gix", task: "gix#7", sessionId: "s1" });
    expect(g.calls.some(([t]) => t === "round_report")).toBe(false);
  });

  it("暂时连不上 GIX：重试，不退出", async () => {
    const g = fakeGix({ failUpdatesTimes: 3, script: [{ at: 50_000, ev: decide("K-9", "confirm", "已确认") }] });
    const r = await wait(["gix", "#7", "--card", "K-9"], g);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe("K-9 已确认（human:qingkong）");
    expect(r.errs.filter((l) => l.includes("暂时连不上"))).toHaveLength(3);
  });

  it("不是智能体身份、参数不对：给用法，退出码 1", async () => {
    const g = fakeGix();
    expect((await wait(["gix", "#7"], g, { ...AGENT, actor: "human:qingkong" })).lines[0]).toContain("GIX3_ACTOR=agent:");
    expect((await wait(["gix"], g)).code).toBe(1);
    expect((await wait(["gix", "#7", "--card", "9"], g)).code).toBe(1);
    expect((await wait(["gix", "#7", "--timeout", "abc"], g)).code).toBe(1);
  });

  it("时长写法", () => {
    expect(parseDuration("4h")).toBe(14_400_000);
    expect(parseDuration("30m")).toBe(1_800_000);
    expect(parseDuration("90")).toBe(90_000);
    expect(parseDuration("1500ms")).toBe(1500);
    expect(parseDuration("x")).toBeNull();
  });
});
