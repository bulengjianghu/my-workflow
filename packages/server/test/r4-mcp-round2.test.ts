import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allTools } from "@gix3/core";
import { LocalRunner } from "../src/adapters/local-runner.ts";
import { MCP_WAIT_MAX } from "../src/routes/mcp.ts";
import { startW3, TOKEN, type Env, type W3App } from "./w3-helpers.ts";

/**
 * 第二轮 R4（85 号 §2 R4）走真 MCP 客户端：
 * - L-92：wait_seconds 超过 MCP 上限截到 50 并在返回里说明；HTTP 照旧；公布的定义说清上限；
 * - L-90：review_finding_conclude 校验 fix_commit、可改一次、MCP 只回编号和结论；
 * - card_get 摘要不带全部条文；gate_check 绿灯 MCP 只回结论和 attention。
 */
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
let t: W3App;
let head: string;
const AGENT = "agent:sess-r4";

async function client() {
  const c = new Client({ name: "r4", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": AGENT } } }));
  return c;
}
async function mcp(tool: string, args: Record<string, unknown>): Promise<Env & { raw: string }> {
  const c = await client();
  try {
    const res = await c.callTool({ name: tool, arguments: args });
    const raw = (res.content as Array<{ text: string }>)[0]!.text;
    return { ...(JSON.parse(raw) as Env), raw };
  } finally {
    await c.close();
  }
}

beforeAll(async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gix3-r4-"));
  const dev = path.join(root, "dev");
  g(root, "init", "-q", "-b", "main", dev);
  for (const c of [["config", "user.email", "t@example.com"], ["config", "user.name", "t"]]) g(dev, ...c);
  writeFileSync(path.join(dev, "ok.sh"), "echo fine\n");
  g(dev, "add", ".");
  g(dev, "commit", "-qm", "init");
  head = g(dev, "rev-parse", "HEAD");
  t = await startW3("r4_mcp_round2", { gitlabPath: "g/h5player", localRepoPath: dev, agent: AGENT });
  (t.env.deps.ports as unknown as { runner: LocalRunner }).runner = new LocalRunner({ defaultTimeoutSec: 30 });
  const p = await t.env.db.query(`select id from project where key = 'h5player'`);
  const task = await t.env.db.query(`insert into task(project_id, no, code, kind, title, status, created_by) values ($1, 801, 'B-801', 'defect', 'r4', 'open', 'human:qingkong') returning id`, [p.rows[0].id]);
  await t.env.db.query(`insert into "check"(task_id, code, name, category, criteria, required_level, run_when) values ($1, 'C1', '检查', 'unit', $2, 'independent', 'pre_merge')`, [task.rows[0].id, JSON.stringify({ text: "退出码 0", run: { commands: ["bash ok.sh"] } })]);
  await t.env.db.query(`insert into task_mr(project_id, mr_iid, task_id, head_sha) values ($1, 81, $2, $3)`, [p.rows[0].id, task.rows[0].id, head]);
  t.env.deps.ports.gitlab.seedMr("g/h5player", { iid: 81, sha: head, source_branch: "fix/801" });
});
afterAll(async () => t.close());

describe("L-92：MCP 上 wait_seconds 截到上限", () => {
  it("给 600：只等 50 秒，data.wait_note 和 next 说清；HTTP 照旧不截、不加说明", async () => {
    expect(MCP_WAIT_MAX).toBe(50);
    const m = await mcp("check_run", { project: "h5player", task: "B-801", check: "C1", wait_seconds: 600 });
    expect(m.ok).toBe(true);
    expect(m.data.wait_note).toBe("wait_seconds=600 超过 MCP 上限，只等了 50 秒；还没结果就再调一次");
    expect(m.next?.text.startsWith("wait_seconds=600 超过 MCP 上限")).toBe(true);
    const ok = await mcp("check_run_status", { project: "h5player", task: "B-801", run: m.data.run, wait_seconds: 30 });
    expect(ok.data.wait_note).toBeUndefined();
    const h = await t.ok("check_run_status", { project: "h5player", task: "B-801", run: m.data.run, wait_seconds: 600 });
    expect(h.data.wait_note).toBeUndefined();
  });

  it("公布的定义里带 wait_seconds 的工具都说清 MCP 上限", async () => {
    const c = await client();
    try {
      const tools = (await c.listTools()).tools.filter((x) => (x.inputSchema.properties as Record<string, unknown> | undefined)?.wait_seconds);
      expect(tools.map((x) => x.name).sort()).toEqual(["check_run", "check_run_status", "review_run", "review_run_status"]);
      for (const x of tools) expect(((x.inputSchema.properties as Record<string, { description?: string }>).wait_seconds!.description ?? "")).toContain("MCP 上最多等 50 秒");
    } finally {
      await c.close();
    }
  });
});

describe("L-90：review_finding_conclude", () => {
  it("fix_commit 核不到就拒；MCP 只回编号和结论；结论合入前可改一次", async () => {
    const f = (await t.ok("review_finding_add", { project: "h5player", task: "B-801", text: "下一步仍用旧门判", by_kind: "human", by: "qingkong" }, "human:qingkong")).data.finding as string;
    const bad = await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "fixed", fix_commit: "<占位>" });
    expect(bad).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/不是提交号/) });
    const missing = await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "fixed", fix_commit: "1234567" });
    expect(missing).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/找不到/) });
    // 托管端有这个提交，但不在任务的合入请求上
    t.env.deps.ports.gitlab.seedCommit("g/h5player", { id: "a".repeat(40) }, [99]);
    expect(await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "fixed", fix_commit: "a".repeat(40) })).toMatchObject({ ok: false, code: "bad_input", message: expect.stringMatching(/不在 B-801 的合入请求（!81）上/) });

    const ok = await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "fixed", fix_commit: head.slice(0, 8) });
    expect(ok.ok).toBe(true);
    expect(Object.keys(ok.data).sort()).toEqual(["conclusion", "fix_commit", "id", "lead_code"]);
    expect(ok.data).toMatchObject({ conclusion: "fixed", fix_commit: head });
    expect(ok.raw).not.toContain("下一步仍用旧门判");
    // 改一次：可以；再改：拒
    const ch = await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "wont_fix", detail: "其实是设计如此" });
    expect(ch).toMatchObject({ ok: true, data: { conclusion: "wont_fix" } });
    expect(await mcp("review_finding_conclude", { project: "h5player", finding: f, conclusion: "fixed", fix_commit: head })).toMatchObject({ ok: false, code: "conflict", message: expect.stringMatching(/已改过一次/) });
    // HTTP 照旧回整条
    const f2 = (await t.ok("review_finding_add", { project: "h5player", task: "B-801", text: "第二条", by_kind: "human", by: "qingkong" }, "human:qingkong")).data.finding as string;
    const h = await t.ok("review_finding_conclude", { project: "h5player", finding: f2, conclusion: "fixed", fix_commit: head });
    expect(h.data).toMatchObject({ text: "第二条", conclusion: "fixed" });
  });
});

describe("返回瘦身补丁（84 §5-3）", () => {
  it("card_get 摘要不带全部条文：给条数和怎么验收条数；全卡照旧", async () => {
    const l = (await t.ok("lead_record", { project: "h5player", kind: "requirement", text: "摘要测试", source_type: "conversation", new: true })).data.code;
    const k = (await t.ok("intake_draft", {
      project: "h5player", kind: "requirement", title: "摘要测试", leads: [l], summary: "s", scope: { do: ["d"], not: [] }, priority: { level: "low", reason: "r" }, issue: { mode: "create" },
      intent: { statements: [{ part: "now", text: "很长很长的现在".repeat(10), source: { kind: "lead", ref: l } }, { part: "goal", text: "做完", source: { kind: "lead", ref: l } }], readiness: "ready", reason: "r" },
      checks: [{ name: "单测", category: "unit", criteria: { text: "过" } }],
    })).data.card as string;
    const s = await mcp("card_get", { project: "h5player", card: k });
    expect(s.data).toMatchObject({ detail: "summary", code: k, status: "pending", items_n: 2, accept_n: 1 });
    expect(s.data.items).toBeUndefined();
    expect(s.raw).not.toContain("很长很长的现在");
    const full = await mcp("card_get", { project: "h5player", card: k, detail: "full" });
    expect(full.data.start.items).toHaveLength(2);
    await t.ok("card_decide", { project: "h5player", card: k, decision: "revise", via: "ui", revisions: [{ id: "s1", mode: "rep", text: "改短" }] }, "human:qingkong");
    const r = await mcp("card_get", { project: "h5player", card: k });
    expect(r.data).toMatchObject({ status: "revise", revised: ["s1:rep"] });
  });

  it("gate_check 绿灯：MCP 只回结论和 attention；没绿照旧整份", () => {
    const gateCheckTool = allTools().find((x) => x.name === "gate_check")!;
    const d = { result: "pass", task: "h5player#1", mr_iid: 1, head_sha: "h", version: 3, attention: [{ kind: "x" }], checks: [{ code: "C1" }], pipeline: { id: 1 }, gitlab: { status: { ok: true } }, review_url: "u", merge_where: "w", missing: [] };
    const slim = gateCheckTool.mcpResult!(d, {}, {} as never) as Record<string, unknown>;
    expect(slim).toEqual({ result: "pass", task: "h5player#1", mr_iid: 1, head_sha: "h", version: 3, attention: [{ kind: "x" }], review_url: "u", merge_where: "w", gitlab_ok: true });
    const red = { ...d, result: "fail", missing: [{ ref: "C1" }] };
    expect(gateCheckTool.mcpResult!(red, {}, {} as never)).toEqual(red);
  });
});
