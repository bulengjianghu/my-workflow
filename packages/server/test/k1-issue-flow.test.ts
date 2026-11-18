import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HUMAN, TOKEN, startW3, type W3App } from "./w3-helpers.ts";
import { minimalExplainHtml } from "@gix3/core/testing";

/**
 * K1 端到端（HTTP + MCP + CLI）：MCP 工具表换成新表；「做 h5player#104」经 MCP 领取 → 自动建任务 → 发问 → 人在 CLI 回答 →
 * 方案档案 + 图解托管 → 检查项 → 汇报 → 合入门过 → 合入后对账记 merged / done。
 */

let t: W3App;
const GL = "web/h5player";
const S = "sess-e2e";
beforeAll(async () => {
  t = await startW3("k1_e2e", { gitlabPath: GL, agent: `agent:${S}` });
});
afterAll(async () => t.close());

async function mcp() {
  const client = new Client({ name: "k1", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": `agent:${S}` } } }));
  return client;
}
const call = async (client: Client, name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
};

describe("K1 工具表与一条 issue 的全流程", () => {
  it("MCP 有新工具、没有删掉的工具", async () => {
    const client = await mcp();
    try {
      const names = (await client.listTools()).tools.map((x) => x.name);
      for (const n of ["ask_human", "checks_upsert", "milestone", "task_open", "plan_submit", "task_claim", "round_report", "gate_check"]) expect(names).toContain(n);
      // 精简改造 B7 / C1–C3 / C5：只给人的工具不上 MCP
      for (const n of ["trace", "attribution_propose", "rule_list", "rule_match", "scenario_upsert", "release_create", "release_status", "stats", "glossary_get"]) expect(names).not.toContain(n);
      for (const n of ["verify_submit", "defect_update", "intake_draft"]) expect(names.includes(n)).toBe(n === "intake_draft");
      expect(names).not.toContain("task_set_status"); // 只许人
    } finally {
      await client.close();
    }
  });

  it("做 h5player#104 → 发问 → 人回答 → 方案档案 + 图解 → 检查项 → 汇报 → 门过 → 合入 → 完成", async () => {
    const gl = t.env.deps.ports.gitlab;
    gl.seedIssue(GL, { iid: 104, title: "时移事件对外通知", labels: ["feature"] });
    const client = await mcp();
    try {
      const c = await call(client, "task_claim", { task: "h5player#104", sessionId: S });
      expect(c).toMatchObject({ ok: true, data: { created: true, package: { task: { ref: "h5player#104" } } } });
      const ask = await call(client, "ask_human", { task: "h5player#104", sessionId: S, question: "事件名用 timeshift:enter 还是 ts-enter？", options: [{ id: "a", label: "timeshift:enter" }, { id: "b", label: "ts-enter" }], suggestion: { option: "a", reason: "和现有命名一致" }, why_human: "对外接口命名", mode: "blocking" });
      expect(ask.ok).toBe(true);
      const cards = await t.gix3("cards");
      expect(cards.out).toContain("智能体停着等你");
      const dec = await t.gix3("decide", ask.data.card, "--answer", "q=a", "--text", "用 timeshift:enter", "--confirm");
      expect(dec.code).toBe(0);
      const got = await call(client, "card_get", { card: ask.data.card });
      expect(got.data.decided).toMatchObject({ answer_label: "timeshift:enter", quote: "用 timeshift:enter", via: "cli" });

      const p = await call(client, "plan_submit", { task: "h5player#104", body: "在切换点发事件", impact_paths: ["src/timeshift/**"], asks: [ask.data.card], explain_html: minimalExplainHtml({ summary: "进出时移时发事件。" }) });
      expect(p.data.explain_url).toBe(`${t.base}/explain/h5player/104/v1`);
      const html = await fetch(p.data.explain_url).then((r) => r.text());
      expect(html).toContain("进出时移时发事件");
      await call(client, "checks_upsert", { task: "h5player#104", checks: [{ name: "人工看事件", category: "manual", criteria: { text: "进出各一条" } }] });
      gl.seedMr(GL, { iid: 307, sha: "a".repeat(40) });
      gl.seedMrChanges(GL, 307, ["src/timeshift/controller.ts"]);
      const rep = await call(client, "round_report", { task: "h5player#104", sessionId: S, done: "实现", mr_iid: 307 });
      expect(rep.data.has_mr).toBe(true);
      await t.ok("evidence_fetch", { project: "h5player", task: "#104", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
      const g = await call(client, "gate_check", { project: "h5player", mr_iid: 307 });
      expect(g.data).toMatchObject({ result: "pass", task: "#104" });
    } finally {
      await client.close();
    }
    const v = (await t.ok("task_get", { task: "h5player#104" }, HUMAN)).data;
    expect(v).toMatchObject({ state: "in_review", gate: { state: "pass" }, plan: { ask_codes: [expect.stringMatching(/^K-/)] }, stats: { asked_in_plan: true } });
    expect(v.process.timeline.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(["ask", "answer", "plan", "gate"]));
    // 人在 GitLab 点合入 → 对账记 merged → 没有合入后项 → done
    gl.seedMr(GL, { iid: 307, sha: "a".repeat(40), state: "merged", merged_at: new Date().toISOString() });
    await t.ok("reconcile_run", { project: "h5player" }, HUMAN);
    expect((await t.ok("task_get", { task: "h5player#104" }, HUMAN)).data).toMatchObject({ status: "done", state: "done", gate: { state: "merged" } });
  });
});
