import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { reconcileAll } from "@gix3/core";
import { createApp } from "../src/app.ts";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, hex64, junit, seedCi, seedTask, sha, type Seeded } from "../../core/test/w2/seed.ts";

/**
 * 场景一后半（方案页 03 节 ⑭–㉑），B-17「iPhone 切后台 20 秒回来，画面卡住」：
 * ⑭ 先推测试 → ⑮ CI 首次红在断言上、自动锁测试指纹 → 推修复 CI 绿 → verify_register →
 * ⑯⑰ Remote 跑 5 次封存 → ⑱ 汇报（作业号）→ ⑲ GIX 按作业号取报告 5/5、包指纹相符 → ⑳ 合入门通过 → ㉑ MR 备注「GIX 通过 · 版本 …」。
 * 全程假 GitLab / 假 Remote；智能体走 HTTP 与 MCP 两面。
 */

const TOKEN = "gix3_test_token";
let env: TestEnv;
let app: FastifyInstance;
let base: string;
let s: Seeded;

beforeAll(async () => {
  env = await createTestEnv("w2_scene1");
  app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  base = await app.listen({ host: "127.0.0.1", port: 0 });
  s = await seedTask(env, { task: "B-17", mrIid: 307 });
});
afterAll(async () => {
  await app.close();
  await env.cleanup();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tool = async (name: string, body: unknown, actor = "agent:sess-b17"): Promise<any> => {
  const r = await fetch(`${base}/api/tools/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor },
    body: JSON.stringify(body),
  });
  return r.json();
};

const HEAD_TEST = sha("1");
const HEAD_FIX = sha("2");
const FP = REMOTE_REG.fingerprint;
const RUNS = [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`);

describe("场景一后半：B-17 从推测试到合入门通过", () => {
  let registration = "";

  it("⑭⑮ 先推测试：CI 红在断言上 → 自动锁定测试指纹", async () => {
    seedCi(env, { mrIid: 307, head: HEAD_TEST, pipelineId: 44361, jobId: 90001, junit: junit("assertion"), testFileSha: hex64("7") });
    const r = await tool("evidence_fetch", { project: "h5player", task: "B-17", source: "ci", mr_iid: 307 });
    expect(r.ok).toBe(true);
    expect(r.data.fetched).toEqual([expect.objectContaining({ check: "C1", source: "ci", level: "independent", outcome: "fail", job_ref: "ci:pipeline/44361/job/90001" })]);
    expect(r.data.locked).toEqual([expect.objectContaining({ check: "C1", commit: HEAD_TEST })]);
    const c = await env.db.query(`select test_fingerprint from "check" where id = $1`, [s.checks.C1]);
    expect(c.rows[0].test_fingerprint).toBe(r.data.locked[0].fingerprint);
  });

  it("推修复：头提交换了，CI 绿（测试文件没动）", async () => {
    seedCi(env, { mrIid: 307, head: HEAD_FIX, pipelineId: 44362, jobId: 90002, junit: junit("pass"), testFileSha: hex64("7") });
    const st = await tool("check_status", { project: "h5player", task: "B-17", mr_iid: 307 });
    expect(st.data.head_sha).toBe(HEAD_FIX);
    expect(st.data.checks.map((c: { code: string; state: string }) => `${c.code}:${c.state}`)).toEqual(["C1:missing", "C2:missing"]);
  });

  it("⑯ 跑真机前登记（经 MCP）：包指纹 + 断言 + 5 次", async () => {
    const client = new Client({ name: "w2-e2e", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "agent:sess-b17" } } }));
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["evidence_fetch", "verify_register", "check_status", "review_finding_add", "review_finding_conclude", "gate_check"]));
      expect(names).not.toContain("gate_bypass_scan");
      const res = await client.callTool({
        name: "verify_register",
        arguments: { project: "h5player", task: "B-17", check: "C2", scenario: { name: "切后台 20 秒回前台" }, package_fingerprint: FP, commit: HEAD_FIX, assertions: REMOTE_REG.assertions, min_runs: 5 },
      });
      expect(res.isError).toBe(false);
      const env1 = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
      registration = env1.data.registration;
      expect(registration).toMatch(/^V-[0-9a-f]{8}$/);
    } finally {
      await client.close();
    }
  });

  it("没汇报真机前，合入门不过：C2 缺证据，带补证据指引", async () => {
    const g = await tool("gate_check", { project: "h5player", mr_iid: 307 });
    expect(g.ok).toBe(true);
    expect(g.data.result).toBe("fail");
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C2", state: "missing", hint: expect.stringContaining("verify_register") })]);
    // 门判时自动取了头提交的 CI：C1 已过
    expect(g.data.checks.find((c: { code: string }) => c.code === "C1")).toMatchObject({ state: "pass", subject_ref: HEAD_FIX });
    // K3（X8）：不过也写——头提交提交状态 gix/gate=failed + MR 上一条 GIX 备注（缺项清单 + 审阅页链接）
    const notes = env.deps.ports.gitlab.notesOf(GL_PATH, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("还不能合");
    expect(env.deps.ports.gitlab.statusesOf(GL_PATH, HEAD_FIX)).toEqual([expect.objectContaining({ name: "gix/gate", state: "failed" })]);
  });

  it("⑰⑱ Remote 封存 5 次运行；智能体汇报 MR + 作业号（不转述结果）", async () => {
    const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
    for (const id of RUNS) env.deps.ports.remote.put(id, readFileSync(path.join(REMOTE_DIR, "runs", `${id}.json`), "utf8"), { report });
    // W1 的 round_report 会原样存 report；这里直接按 round 表写（W2 不依赖 W1）
    await env.db.query(`update round set report = $2, ended_at = now(), end_kind = 'report' where task_id = $1`, [
      s.taskId,
      JSON.stringify({ mr_url: `https://gitlab.iptco.me/${GL_PATH}/-/merge_requests/307`, done: "先推测试再推修复；iPhone 跑了 5 次", evidence_refs: ["ci:mr/307", `remote:${registration}:dbg-b17:${RUNS.join(",")}`] }),
    ]);
  });

  it("⑲⑳㉑ GIX 按作业号取报告 5/5、包指纹相符 → 合入门通过 → MR 备注", async () => {
    // 门判时间要晚于上一次（不过）的门判：绕过核对按合入前最近一次门判算（Codex 审核 F9），同一时刻有过有不过按不过
    env.clock.now = new Date(env.clock.now.getTime() + 10 * 60000);
    const g = await tool("gate_check", { project: "h5player", mr_iid: 307 });
    expect(g.ok).toBe(true);
    expect(g.data.auto_fetch.fetched).toContainEqual(expect.objectContaining({ check: "C2", source: "remote", level: "sealed", outcome: "pass", reason: "5/5 次通过，包指纹相符" }));
    expect(g.data).toMatchObject({ result: "pass", head_sha: HEAD_FIX, version: FP.slice(0, 8), missing: [] });
    expect(g.data.checks.map((c: { code: string; state: string; evidence_ids: string[] }) => [c.code, c.state, c.evidence_ids.length])).toEqual([
      ["C1", "pass", 1],
      ["C2", "pass", 1],
    ]);
    // K3：智能体不合入，等人在 GitLab 点；同一条 GIX 备注改成通过，提交状态 success
    expect(g.next).toMatchObject({ waiting_on: "human" });
    expect(g.next.command).toBeUndefined();
    const notes = env.deps.ports.gitlab.notesOf(GL_PATH, 307);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain(`GIX 通过 · 版本 ${FP.slice(0, 8)}`);
    expect(env.deps.ports.gitlab.statusesOf(GL_PATH, HEAD_FIX)).toEqual([expect.objectContaining({ name: "gix/gate", state: "success" })]);
    const d = await env.db.query(`select result, head_sha, package_fingerprint, mr_note_id from gate_decision where mr_iid = 307 and result = 'pass'`);
    expect(d.rows[0]).toEqual({ result: "pass", head_sha: HEAD_FIX, package_fingerprint: FP, mr_note_id: String(notes[0]!.id) });
    // F1-6：门判通过只记 gate_decision，不改任务事实；MR 真合入后由对账记（见下一条）
    const t = await env.db.query(`select status from task where id = $1`, [s.taskId]);
    expect(t.rows[0].status).toBe("open");
    const ev = await env.db.query(`select action from event where action in ('evidence.test_locked','evidence.register','evidence.fetch','gate.check') order by id`);
    expect(new Set(ev.rows.map((r) => r.action))).toEqual(new Set(["evidence.test_locked", "evidence.register", "evidence.fetch", "gate.check"]));
    // 再判一次不重复写备注
    await tool("gate_check", { project: "h5player", mr_iid: 307 });
    expect(env.deps.ports.gitlab.notesOf(GL_PATH, 307)).toHaveLength(1);
  });

  it("按门判时的头提交合入后，绕过核对不出卡（HTTP 手动触发，人调）", async () => {
    env.deps.ports.gitlab.seedMr(GL_PATH, { iid: 307, sha: HEAD_FIX, state: "merged", merged_at: "2026-11-16T09:30:00.000Z", merge_commit_sha: sha("9") }); // 门判在测试时钟 09:00，合入在其后
    // 精简改造 B6：人先声明门已强制的时间（HTTP，只给人）
    const en = await fetch(`${base}/api/gate/enforce`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "human:qingkong" },
      body: JSON.stringify({ project: "h5player", at: "2026-11-01T00:00:00.000Z" }),
    }).then((x) => x.json());
    expect(en).toMatchObject({ ok: true, data: { gate_enforced_at: "2026-11-01T00:00:00.000Z" } });
    const r = await fetch(`${base}/api/gate/bypass-scan`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": "human:qingkong" },
      body: JSON.stringify({ project: "h5player" }),
    }).then((x) => x.json());
    expect(r).toMatchObject({ ok: true, data: { scanned: 1, passed: 1, bypassed: [] } });
    // F1-8：对账同步到 MR 已合入 → merged（没有合入后验收项 → done）
    await reconcileAll(env.deps, {}, { project: "h5player" });
    const ev = await env.db.query(`select payload->>'to' as to from event where action = 'task.status' and subject_id = $1 order by id`, [s.taskId]);
    expect(ev.rows.map((x) => x.to)).toEqual(["merged", "done"]);
  });
});
