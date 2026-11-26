import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalRunner } from "../src/adapters/local-runner.ts";
import { startW3, TOKEN, type Env, type W3App } from "./w3-helpers.ts";

/**
 * 瘦身 S3（82 号方案）：返回瘦身只对 MCP 通道（智能体）生效，HTTP（界面、CLI）拿到的一个字段都不变（D2）。
 * 同一次调用分别走 HTTP 和 MCP，核两点：HTTP 的 data 和瘦身前一样全；MCP 的 data 去掉回显 / 给摘要，但编号、状态、next 都在。
 */

const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();

let t: W3App;
let head: string;
const AGENT = "agent:sess-slim";

async function mcp(tool: string, args: Record<string, unknown>): Promise<Env & { raw: string }> {
  const client = new Client({ name: "slim", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": AGENT } } }));
  try {
    const res = await client.callTool({ name: tool, arguments: args });
    const raw = (res.content as Array<{ text: string }>)[0]!.text;
    return { ...(JSON.parse(raw) as Env), raw };
  } finally {
    await client.close();
  }
}

beforeAll(async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gix3-slim-"));
  const dev = path.join(root, "dev");
  g(root, "init", "-q", "-b", "main", dev);
  for (const c of [["config", "user.email", "t@example.com"], ["config", "user.name", "t"]]) g(dev, ...c);
  writeFileSync(path.join(dev, "ok.sh"), "echo fine\n");
  writeFileSync(path.join(dev, "bad.sh"), "for i in $(seq 1 60); do echo \"line $i\"; done\necho 'boom: expected 1 got 2' >&2\nexit 3\n");
  g(dev, "add", ".");
  g(dev, "commit", "-qm", "init");
  head = g(dev, "rev-parse", "HEAD");
  t = await startW3("mcp_slim_result", { gitlabPath: "g/h5player", localRepoPath: dev, agent: AGENT });
  (t.env.deps.ports as unknown as { runner: LocalRunner }).runner = new LocalRunner({ defaultTimeoutSec: 30 });
  const p = await t.env.db.query(`select id from project where key = 'h5player'`);
  const task = await t.env.db.query(`insert into task(project_id, no, code, kind, title, status, created_by) values ($1, 701, 'B-701', 'defect', 'slim e2e', 'open', 'human:qingkong') returning id`, [p.rows[0].id]);
  for (const [code, cmd] of [["C1", "bash ok.sh"], ["C2", "bash bad.sh"]])
    await t.env.db.query(`insert into "check"(task_id, code, name, category, criteria, required_level, run_when) values ($1, $2, $3, 'unit', $4, 'independent', 'pre_merge')`, [task.rows[0].id, code, `检查 ${code}`, JSON.stringify({ text: "退出码 0", run: { commands: [cmd] } })]);
  await t.env.db.query(`insert into task_mr(project_id, mr_iid, task_id) values ($1, 71, $2)`, [p.rows[0].id, task.rows[0].id]);
  t.env.deps.ports.gitlab.seedMr("g/h5player", { iid: 71, sha: head, source_branch: "fix/701" });
});
afterAll(async () => t.close());

describe("写调用：HTTP 照旧回显，MCP 不回显入参", () => {
  it("lead_record / lead_amend", async () => {
    const text = "原话：开始门上出处老被判找不到，按托管端算分支";
    const h = await t.ok("lead_record", { project: "h5player", kind: "defect", text, source_type: "conversation", new: true });
    expect(h.data).toMatchObject({ code: "L-1", text, recorded: true });
    expect(h.data.id).toBeDefined();
    const m = await mcp("lead_record", { project: "h5player", kind: "defect", text: text + "（二）", source_type: "conversation", new: true });
    expect(m.ok).toBe(true);
    expect(m.data).toMatchObject({ code: "L-2", recorded: true, status: "pending" });
    expect(m.data.text).toBeUndefined();
    expect(m.data.id).toBeUndefined();
    expect(m.next?.text).toContain("L-2");
    const a = await mcp("lead_amend", { project: "h5player", lead: "L-2", conclusion: "改后的结论，很长很长" });
    expect(a.ok).toBe(true);
    expect(a.data).toMatchObject({ code: "L-2" });
    expect(a.raw).not.toContain("改后的结论");
  });

  it("check_run：HTTP 带命令原文；MCP 不带命令；没过时两个通道都带失败输出最后 40 行（L-82、L-106）", async () => {
    const h = await t.ok("check_run", { project: "h5player", task: "B-701", check: "C1", wait_seconds: 60 });
    expect(h.data).toMatchObject({ outcome: "pass", commands: ["bash ok.sh"], commit: head });
    expect(h.data.fail_output).toBeUndefined();
    const ok = await mcp("check_run", { project: "h5player", task: "B-701", check: "C1", wait_seconds: 60 });
    expect(ok.data).toMatchObject({ outcome: "pass", run: expect.stringMatching(/^RUN-/) });
    expect(ok.data.commands).toBeUndefined();
    expect(ok.data.fail_output).toBeUndefined();
    const bad = await mcp("check_run", { project: "h5player", task: "B-701", check: "C2", wait_seconds: 60 });
    expect(bad.data).toMatchObject({ outcome: "fail" });
    const tail = bad.data.fail_output as { tail: string; exit_code: number; omitted_lines: number };
    expect(tail.exit_code).toBe(3);
    expect(tail.tail.split("\n")).toHaveLength(40);
    expect(tail.tail).toContain("line 60");
    expect(tail.tail).toContain("boom: expected 1 got 2");
    expect(tail.tail).not.toContain("line 20\n");
    expect(tail.omitted_lines).toBe(21);
    // check_run_status 同样带
    const st = await mcp("check_run_status", { project: "h5player", task: "B-701", check: "C2" });
    expect((st.data.runs as Array<{ fail_output?: unknown }>)[0]!.fail_output).toBeDefined();
    // L-106：HTTP（命令行 gix3 call 走的通道）同样带，内容和 MCP 一致；命令原文照旧带
    const hs = await t.ok("check_run_status", { project: "h5player", task: "B-701", check: "C2" });
    const httpTail = hs.data.runs[0].fail_output;
    console.log(`[L-106] HTTP check_run_status 没过的执行：fail_output ${httpTail ? "有" : "无"}`);
    expect(httpTail).toEqual((st.data.runs as Array<{ fail_output?: unknown }>)[0]!.fail_output);
    expect(hs.data.runs[0].commands).toEqual(["bash bad.sh"]);
    // 按执行号查（L-106 的原场景）也带
    const byRun = await t.ok("check_run_status", { project: "h5player", task: "B-701", run: hs.data.runs[0].run });
    expect(byRun.data.runs[0].fail_output).toEqual(httpTail);
    // HTTP 的 check_run 没过时也带
    const hb = await t.ok("check_run", { project: "h5player", task: "B-701", check: "C2", wait_seconds: 60 });
    expect(hb.data).toMatchObject({ outcome: "fail", commands: ["bash bad.sh"] });
    expect(hb.data.fail_output).toMatchObject({ exit_code: 3, omitted_lines: 21 });
    // 通过的不带
    const hp = await t.ok("check_run_status", { project: "h5player", task: "B-701", check: "C1" });
    expect(hp.data.runs[0].fail_output).toBeUndefined();
  });
});

describe("读调用：card_get / task_get 在 MCP 上给摘要，HTTP 不变", () => {
  let card: string;
  it("立项卡：HTTP 全卡；MCP 默认摘要，detail: full 与 HTTP 一样", async () => {
    const d = await t.ok("intake_draft", {
      project: "h5player", kind: "defect", title: "按托管端算分支", leads: ["L-1"], summary: "intent-lint 改用 targetRefFor",
      scope: { do: ["intent-lint.ts"], not: ["不改判法"] }, priority: { level: "medium", reason: "开始门出假问题" }, issue: { mode: "create" },
    });
    card = d.data.card;
    expect(card).toMatch(/^K-/);
    const h = await t.ok("card_get", { card }, "human:qingkong");
    expect(h.data.payload).toBeDefined();
    const s = await mcp("card_get", { card });
    expect(s.data).toMatchObject({ detail: "summary", code: card, type: "intake", status: "pending" });
    expect(s.data.payload).toBeUndefined();
    // 第二轮 R4（84 §5-3）：摘要不再逐条带条文，只给条数（全文 detail: "full"）
    expect(s.data.items).toBeUndefined();
    expect(s.data.items_n).toBe(h.data.start.items.length);
    expect(s.raw.length).toBeLessThan(JSON.stringify(h).length / 2);
    const f = await mcp("card_get", { card, detail: "full" });
    const { detail, waited_minutes: _w1, ...full } = f.data;
    const { waited_minutes: _w2, ...http } = h.data;
    expect(detail).toBe("full");
    expect(full).toEqual(http);
  });

  it("task_get：HTTP（人）全量；MCP 摘要里约定条文只给要点、审法只出现一次", async () => {
    await t.ok("card_decide", { card, decision: "confirm", via: "ui" }, "human:qingkong");
    const ref = "h5player#" + (await t.env.db.query(`select issue_iid from task where title = '按托管端算分支'`)).rows[0].issue_iid;
    const h = await t.ok("task_get", { task: ref }, "human:qingkong");
    expect(h.data.detail).toBe("full");
    const ha = await t.ok("task_get", { task: ref });
    expect(ha.data.detail).toBe("summary");
    const m = await mcp("task_get", { task: ref });
    expect(m.data.detail).toBe("summary");
    expect(m.data.start_contract.history).toBeUndefined();
    expect(m.data.start_contract.items.length).toBe(ha.data.start_contract.items.length);
    expect(m.data.review_summary.plan_text).toBeUndefined();
    expect(m.data.start_contract.review_text).toBe(ha.data.start_contract.review_text);
    expect(m.raw.split(ha.data.start_contract.review_text).length - 1).toBe(1);
    // full 在两个通道一样
    const mf = await mcp("task_get", { task: ref, detail: "full" });
    const hf = await t.ok("task_get", { task: ref, detail: "full" });
    expect(Object.keys(mf.data).sort()).toEqual(Object.keys(hf.data).sort());
  });
});
