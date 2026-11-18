import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { run } from "../src/run.ts";

/** gix3 runner allow / list / revoke：副作用常驻授权（精简改造 B3） */
const fake = (env: Envelope): ToolClient & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, call: async (tool, input) => (calls.push([tool, input]), env) };
};
const G = { grant: "RG-1a2b3c4d", task: "h5player#104", check: "C5", effect: "出声", reason: "静音跑", granted_by: "human:q", created_at: "2026-11-18T08:00:00.000Z", revoked_at: null, check_exists: true };

describe("gix3 runner", () => {
  it("allow 带任务 + 检查项 → runner_allow", async () => {
    const client = fake({ ok: true, data: G });
    const lines: string[] = [];
    expect(await run(["runner", "allow", "h5player", "--effect", "出声", "--task", "#104", "--check", "C5", "--reason", "静音跑"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([["runner_allow", { project: "h5player", effect: "出声", reason: "静音跑", task: "#104", check: "C5" }]]);
    expect(lines.join("\n")).toContain("已授权 RG-1a2b3c4d");
  });
  it("allow 缺理由 / 给检查项不给任务 → 用法", async () => {
    const client = fake({ ok: true, data: G });
    const out = () => undefined;
    expect(await run(["runner", "allow", "h5player", "--effect", "出声"], { client, out })).toBe(1);
    expect(await run(["runner", "allow", "h5player", "--effect", "出声", "--check", "C5", "--reason", "x"], { client, out })).toBe(1);
    expect(client.calls).toEqual([]);
  });
  it("--task / --check / --effect / --reason 出现但没给值 → 报错，不当成没给（授权范围不静默扩大）", async () => {
    const client = fake({ ok: true, data: G });
    const lines: string[] = [];
    const out = (l: string) => void lines.push(l);
    const base = ["runner", "allow", "h5player", "--effect", "出声", "--reason", "理由"];
    expect(await run([...base, "--task", "#104", "--check"], { client, out })).toBe(1);
    expect(await run([...base, "--task"], { client, out })).toBe(1);
    expect(await run(["runner", "allow", "h5player", "--task", "--check", "C5", "--effect", "出声", "--reason", "理由"], { client, out })).toBe(1);
    expect(await run([...base, "--task", ""], { client, out })).toBe(1);
    expect(await run(["runner", "allow", "h5player", "--reason", "理由", "--effect"], { client, out })).toBe(1);
    expect(await run(["runner", "revoke", "RG-1a2b3c4d", "--reason"], { client, out })).toBe(1);
    expect(client.calls).toEqual([]);
    expect(lines[0]).toContain("--check 没给值");
    expect(lines[1]).toContain("--task 没给值");
  });
  it("行内赋值 --task=#104 / --check=C5 / --effect=… / --reason=… 照样生效（r2 F7：不再被静默忽略成全项目授权）", async () => {
    const client = fake({ ok: true, data: G });
    expect(await run(["runner", "allow", "h5player", "--effect=出声", "--task=#104", "--check=C5", "--reason=静音 跑"], { client, out: () => undefined })).toBe(0);
    expect(client.calls).toEqual([["runner_allow", { project: "h5player", effect: "出声", reason: "静音 跑", task: "#104", check: "C5" }]]);
    const c2 = fake({ ok: true, data: G });
    expect(await run(["runner", "revoke", "RG-1a2b3c4d", "--reason=不要了"], { client: c2, out: () => undefined })).toBe(0);
    expect(c2.calls).toEqual([["runner_revoke", { grant: "RG-1a2b3c4d", reason: "不要了" }]]);
  });
  it("行内赋值空值 / 重复的范围参数 / 未知参数 / 子命令不认的参数 / 多余位置参数 → 报错，不发请求", async () => {
    const client = fake({ ok: true, data: G });
    const lines: string[] = [];
    const out = (l: string) => void lines.push(l);
    const base = ["runner", "allow", "h5player", "--effect", "出声", "--reason", "理由"];
    const bad: [string[], string][] = [
      [[...base, "--task="], "--task 没给值"],
      [[...base, "--task", "#104", "--task", "#105"], "--task 重复"],
      [[...base, "--task=#104", "--task", "#105"], "--task 重复"],
      [[...base, "--task", "#104", "--check", "C5", "--check=C6"], "--check 重复"],
      [[...base, "--effect", "震动"], "--effect 重复"],
      [[...base, "--reason=再说一遍"], "--reason 重复"],
      [[...base, "--project", "x"], "不认 --project"],
      [[...base, "--tsak=#104"], "不认 --tsak"],
      [[...base, "--all"], "不认 --all"],
      [[...base, "#104"], "多余的参数 #104"],
      [["runner", "revoke", "RG-1a2b3c4d", "--task", "#104"], "不认 --task"],
      [["runner", "revoke", "RG-1a2b3c4d", "--reason", "a", "--reason", "b"], "--reason 重复"],
      [["runner", "list", "h5player", "--all", "--all"], "--all 重复"],
      [["runner", "list", "h5player", "--all=yes"], "--all 不带值"],
      [["runner", "list", "h5player", "--effect", "出声"], "不认 --effect"],
    ];
    for (const [argv, msg] of bad) {
      lines.length = 0;
      expect(await run(argv, { client, out }), argv.join(" ")).toBe(1);
      expect(lines.join("\n"), argv.join(" ")).toContain(msg);
    }
    expect(client.calls).toEqual([]);
  });
  it("list（含 allow list 写法）与 revoke", async () => {
    const client = fake({ ok: true, data: { grants: [G] } });
    const lines: string[] = [];
    expect(await run(["runner", "allow", "list", "h5player", "--all"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(await run(["runner", "list", "h5player"], { client, out: (l) => lines.push(l) })).toBe(0);
    expect(client.calls).toEqual([["runner_grant_list", { project: "h5player", include_revoked: true }], ["runner_grant_list", { project: "h5player" }]]);
    expect(lines[0]).toContain("RG-1a2b3c4d\th5player#104 C5\t「出声」");
    const c2 = fake({ ok: true, data: { ...G, revoked_at: "2026-11-18T09:00:00.000Z" } });
    expect(await run(["runner", "revoke", "RG-1a2b3c4d", "--reason", "不要了"], { client: c2, out: () => undefined })).toBe(0);
    expect(c2.calls).toEqual([["runner_revoke", { grant: "RG-1a2b3c4d", reason: "不要了" }]]);
  });
});
