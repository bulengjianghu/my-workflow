import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

const fake = (env: Envelope): ToolClient & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, call: async (tool, input) => (calls.push([tool, input]), env) };
};

describe("gix3 命令分派", () => {
  it("ping 调 ping 工具并打印 data", async () => {
    const client = fake({ ok: true, data: { pong: true } });
    const lines: string[] = [];
    expect(await run(["ping", "hi"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([["ping", { echo: "hi" }]]);
    expect(lines).toEqual(['{"pong":true}']);
  });

  it("失败信封打印 hint、退出码 1", async () => {
    const lines: string[] = [];
    const code = await run(["ping"], { client: fake({ ok: false, code: "unauthorized", message: "缺令牌", hint: "带令牌" }), out: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("带令牌");
  });

  it("未知命令给用法", async () => {
    const lines: string[] = [];
    expect(await run(["nope"], { client: fake({ ok: true, data: null }), out: (l) => lines.push(l) })).toBe(1);
    expect(lines.join("\n")).toContain("用法");
  });
});
