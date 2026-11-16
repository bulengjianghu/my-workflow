import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

const fake = (env: Envelope): ToolClient & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, call: async (tool, input) => (calls.push([tool, input]), env) };
};

describe("gix3 decide / cards", () => {
  it("decide 解析答案、动作、理由，via=cli", async () => {
    const client = fake({ ok: true, data: { card: "K-12", status: "revise", task: "h5player#41" }, next: { text: "继续做", waiting_on: "agent", command: "继续做 h5player#41" } });
    const lines: string[] = [];
    expect(await run(["decide", "K-12", "--answer", "q1=a", "-a", "q2=b", "--revise", "--reason", "范围收窄", "--project", "h5player"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([["card_decide", { card: "K-12", decision: "revise", answers: { q1: "a", q2: "b" }, reason: "范围收窄", via: "cli", project: "h5player" }]]);
    expect(lines.join("\n")).toContain("复制指令：继续做 h5player#41");
  });

  it("decide 回答发问：--text 记人写的话", async () => {
    const client = fake({ ok: true, data: { card: "K-3", status: "confirmed", task: "h5player#520" } });
    const lines: string[] = [];
    expect(await run(["decide", "K-3", "--answer", "q=b", "--text", "先加日志看看", "--confirm"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([["card_decide", { card: "K-3", decision: "confirm", answers: { q: "b" }, text: "先加日志看看", via: "cli" }]]);
  });

  it("decide 缺动作或多个动作给用法", async () => {
    const lines: string[] = [];
    expect(await run(["decide", "K-1"], { client: fake({ ok: true, data: null }), out: (l) => lines.push(l) })).toBe(1);
    expect(await run(["decide", "K-1", "--confirm", "--reject"], { client: fake({ ok: true, data: null }), out: (l) => lines.push(l) })).toBe(1);
    expect(lines.join("\n")).toContain("用法");
  });

  it("cards 空队列", async () => {
    const lines: string[] = [];
    expect(await run(["cards"], { client: fake({ ok: true, data: { cards: [] } }), out: (l) => lines.push(l) })).toBe(0);
    expect(lines).toEqual(["没有要你决定的卡"]);
  });
});
