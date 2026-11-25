import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HUMAN, startW3, type W3App } from "./w3-helpers.ts";

/** W5 客户端界面：/ui/ 托管与令牌注入、Host 校验、图解转发、界面补的只读接口。 */

let t: W3App;
beforeAll(async () => {
  t = await startW3("w5_ui", { gitlabPath: "web/h5player" });
});
afterAll(async () => t.close());

describe("W5 界面托管", () => {
  it("/ 跳 /ui/；/ui/ 免令牌、注入令牌与 human 身份；非本机 Host 拒绝", async () => {
    const r0 = await fetch(`${t.base}/`, { redirect: "manual" });
    expect(r0.status).toBe(302);
    expect(r0.headers.get("location")).toBe("/ui/");
    const r = await fetch(`${t.base}/ui/`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("window.GIX3_BOOT=");
    expect(html).toContain('"token":"gix3_test_token"');
    expect(html).toMatch(/"actor":"human:[^"]+"/);
    expect(html).toContain("11-live.js");
    expect(html).not.toContain("<!--GIX3_BOOT-->");
    expect(r.headers.get("cache-control")).toBe("no-store");
    // fetch 不让改 Host 头，用 node:http 模拟 DNS 重绑定来的请求
    const u = new URL(t.base);
    const bad = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const rq = request({ host: u.hostname, port: u.port, path: "/ui/", headers: { host: "evil.example:80" } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      rq.on("error", reject);
      rq.end();
    });
    expect(bad.status).toBe(403);
    expect(bad.body).not.toContain("gix3_test_token");
  });

  it("/ui/explain/* 转到 /explain/*；/api 仍要令牌", async () => {
    const r = await fetch(`${t.base}/ui/explain/R-1/plan/v1?theme=dark`, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/explain/R-1/plan/v1?theme=dark");
    const api = await fetch(`${t.base}/api/tools/card_list`, { method: "POST", headers: { "content-type": "application/json", "x-gix3-actor": HUMAN }, body: "{}" });
    expect(api.status).toBe(401);
  });

  it("evidence_list 列证据（不挂 MCP）；task_get 带 review_findings", async () => {
    const { ok, env } = t;
    await ok("lead_record", { project: "h5player", kind: "requirement", text: "界面样例", source_type: "conversation", decided: true, decided_quote: "就做" });
    const d = await ok("intake_draft", { project: "h5player", kind: "requirement", title: "界面样例", leads: ["L-1"], summary: "x", scope: { do: ["x"] }, priority: { level: "low", reason: "x" }, issue: { mode: "create" }, decided_reason: "就做" });
    const task = d.data.task as string;
    await ok("review_finding_add", { project: "h5player", task, text: "缓存没上限", by_kind: "human", by: "qingkong" });
    const g = await ok("task_get", { task, detail: "full" });
    expect(g.data.review_findings).toEqual([expect.objectContaining({ text: "缓存没上限", by_kind: "human", conclusion: "open", lead: null })]);
    const tk = await env.db.query("select id from task where issue_iid = $1", [Number(task.split("#")[1])]);
    const ck = await env.db.query(`insert into "check"(task_id, code, name, category) values ($1, 'C1', '单测', 'unit') returning id`, [tk.rows[0].id]);
    await env.db.query(`insert into evidence(check_id, source, level, outcome, job_ref, facts, created_by) values ($1, 'ci', 'independent', 'pass', 'ci:job/1', '{"reason":"1 条通过"}', 'agent:x')`, [ck.rows[0].id]);
    const ev = await ok("evidence_list", { project: "h5player", task }, HUMAN);
    expect(ev.data.evidence).toEqual([expect.objectContaining({ check: "C1", source: "ci", outcome: "pass", job_ref: "ci:job/1", facts: { reason: "1 条通过" } })]);
    const { allTools } = await import("@gix3/core");
    expect(allTools().find((x) => x.name === "evidence_list")?.expose?.mcp).toBe(false);
  });
  it("立项卡说明图：/explain/<项目>/intake/<K-n> 免令牌取图；没图 / 不是立项卡 404；code_snippet 不挂 MCP", async () => {
    const { ok } = t;
    await ok("lead_record", { project: "h5player", kind: "requirement", text: "说明图样例", source_type: "conversation" });
    const html = "<!doctype html><meta charset=utf-8><p>一张图讲整条流程。</p>";
    const d = await ok("intake_draft", { project: "h5player", kind: "requirement", title: "带图", leads: ["L-2"], summary: "x", scope: { do: ["x"] }, priority: { level: "low", reason: "x" }, issue: { mode: "create" }, explain_html: html });
    expect(d.data.explain_url).toBe(`${t.env.deps.config.publicUrl.replace(/\/$/, "")}/explain/h5player/intake/${d.data.card}`);
    const r = await fetch(`${t.base}/explain/h5player/intake/${d.data.card}`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(html);
    expect((await fetch(`${t.base}/explain/h5player/intake/${String(d.data.card).toLowerCase()}`)).status).toBe(200);
    expect((await fetch(`${t.base}/explain/h5player/intake/K-999`)).status).toBe(404);
    const { allTools } = await import("@gix3/core");
    expect(allTools().find((x) => x.name === "code_snippet")?.expose?.mcp).toBe(false);
  });
  it("立项卡 v3 范围题对比图：/explain/<项目>/intake/<K-n>/<题号> 取 compare_html；没图的题 404；任务说明图路由不受影响", async () => {
    const { ok } = t;
    const l = (await ok("lead_record", { project: "h5player", kind: "requirement", text: "对比图样例", source_type: "conversation" })).data.code;
    const cmp = "<!doctype html><meta charset=utf-8><p>两条时间线。</p>";
    const opt = (id: string) => ({ id, label: `做法 ${id}`, effect: "10:00 出卡，14:00 有人看到", pros: "快", cons: "吵", verify: `选 ${id} 时看到提醒` });
    const q = (id: string, extra = {}) => ({ id, text: "要不要提醒你？", situation: "立项卡一直挂着没人看，提醒会打断你", options: [opt("a"), opt("b")], wrong_cost: "不严重，随时能改", ...extra });
    const d = await ok("intake_draft", { project: "h5player", kind: "requirement", title: "带对比图", leads: [l], summary: "x", scope: { do: ["x"] }, priority: { level: "low", reason: "x" }, issue: { mode: "create" }, questions: [q("q1", { compare_html: cmp }), q("q2")] });
    const r = await fetch(`${t.base}/explain/h5player/intake/${d.data.card}/q1`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(cmp);
    expect((await fetch(`${t.base}/explain/h5player/intake/${d.data.card}/q2`)).status).toBe(404);
    expect((await fetch(`${t.base}/explain/h5player/intake/${d.data.card}/q9`)).status).toBe(404);
    expect((await fetch(`${t.base}/explain/h5player/intake/${d.data.card}`)).status).toBe(404); // 没附任务说明图
  });
});
