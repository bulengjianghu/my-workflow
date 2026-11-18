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

  it("glossary：list / add（带改用）/ rm / reset 调对工具（K3）", async () => {
    const client = fake({ ok: true, data: { project: "media-platform", is_default: false, entries: [{ word: "起播", use: "开始播放" }] } });
    const lines: string[] = [];
    expect(await run(["glossary", "media-platform"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(await run(["glossary", "media-platform", "add", "起播", "开始", "播放"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(await run(["glossary", "media-platform", "rm", "关口"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(await run(["glossary", "media-platform", "reset"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([
      ["glossary_get", { project: "media-platform" }],
      ["glossary_set", { project: "media-platform", add: [{ word: "起播", use: "开始 播放" }] }],
      ["glossary_set", { project: "media-platform", remove: ["关口"] }],
      ["glossary_set", { project: "media-platform", reset: true }],
    ]);
    expect(lines).toContain("起播\t改用：开始播放");
    expect(await run(["glossary"], { client, out: (l) => lines.push(l) })).toBe(1);
  });
  it("gix3 card K-n：发问卡显示背景 / 选项对比 / 能否回退；旧卡不显示后两块", async () => {
    const ask = (extra: Record<string, unknown>) => ({
      code: "K-7", type_label: "发问", status: "pending", title: "入口放哪？", reason_text: null, mode: "blocking", task: { ref: "h5player#1", title: "回看" }, explain_url: null,
      questions: [{ id: "q", text: "入口放哪？", options: [{ id: "a", label: "播放器里" }, { id: "b", label: "节目单里" }], suggestion: { option: "a", reason: "近" } }],
      payload: {}, decided: null, ...extra,
    });
    const lines: string[] = [];
    const neu = ask({ ask: { context: "用户想看错过的直播。", why_human: "产品取舍", suggestion: { option: "a", reason: "近" },
      options: [{ id: "a", label: "播放器里", effect: "进度条可回拖", change_cost: "约 2 天" }, { id: "b", label: "节目单里", effect: "多个按钮", change_cost: null }],
      reversible: { can: true, done_so_far: "只看了代码", rework_if_switch: "不返工" } } });
    expect(await run(["card", "K-7"], { client: fake({ ok: true, data: neu }), out: (l) => lines.push(l) })).toBe(0);
    const t = lines.join("\n");
    expect(t).toContain("背景：用户想看错过的直播。");
    expect(t).toContain("a) 播放器里〔建议〕 / 进度条可回拖 / 约 2 天");
    expect(t).toContain("b) 节目单里 / 多个按钮 / —");
    expect(t).toContain("能否回退：能 · 已做到：只看了代码 · 换选项要返工：不返工");
    expect(t.indexOf("背景")).toBeLessThan(t.indexOf("选项对比"));
    expect(t.indexOf("选项对比")).toBeLessThan(t.indexOf("能否回退"));
    const old: string[] = [];
    expect(await run(["card", "K-7"], { client: fake({ ok: true, data: ask({ ask: { context: "旧", why_human: null, suggestion: null } }) }), out: (l) => old.push(l) })).toBe(0);
    expect(old.join("\n")).not.toMatch(/选项对比|能否回退/);
  });
});
