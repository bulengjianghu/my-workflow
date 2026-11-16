import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { explainFile } from "../../src/modules/plan/explain.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";
import { GL_PATH, seedTask } from "../w2/seed.ts";

/**
 * GIX3 真会话走查 P1–P12 里要改工具的几条（F3）：
 * P1 执行段没带 mr_iid 汇报：next 写清还没登记合入请求（K1：不再分实现 / 返工）。
 * P4 plan_submit 支持 explain_path（本机文件，服务端读、存档、算 sha256）。
 * （P6 档位题随 K1 删掉档位，用例删除。）
 * P12 服务不在默认实例时 next.command 里的 gix3 命令带上 GIX3_HOME / GIX3_URL。
 */

let env: TestEnv;
let dir: string;
beforeAll(async () => {
  env = await createTestEnv("f3_fix3");
  await seedProject(env);
  await env.db.query("update project set gitlab_path = $1 where key = 'h5player'", [GL_PATH]);
  dir = mkdtempSync(path.join(tmpdir(), "gix3-f3-"));
});
afterAll(async () => env.cleanup());

const S = "sess-b17";
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

describe("P1 执行段没带合入请求汇报", () => {
  it("不带 mr_iid：next 写还没登记合入请求；再领拿到的是同一个任务包，不分实现 / 返工", async () => {
    await seedTask(env, { task: "B-501", checks: [{ code: "C1", category: "manual", criteria: { text: "看" } }] });
    const rep = await call(env, "round_report", { project: "h5player", task: "B-501", sessionId: S, done: "写了测试和修复，本地提交" }, agent(S));
    expect(rep.data.has_mr).toBe(false);
    expect(rep.next.text).toContain("还没登记合入请求");
    expect(rep.next.text).not.toContain("返工");
    const c = await call(env, "task_claim", { project: "h5player", task: "B-501", sessionId: S }, agent(S));
    expect(c.data.package.segment.n).toBe(2);
    expect(c.data.package.last_segment).toMatchObject({ n: 1, end_kind: "report", abnormal: false });
    expect(c.data.package.missing).toEqual([expect.objectContaining({ code: "C1", state: "missing" })]);
  });

  it("带 mr_iid：登记合入请求，任务事实态变审阅中", async () => {
    await seedTask(env, { task: "B-503", checks: [] });
    const rep = await call(env, "round_report", { project: "h5player", task: "B-503", sessionId: S, done: "x", mr_iid: 503 }, agent(S));
    expect(rep.data.has_mr).toBe(true);
    const g = await call(env, "task_get", { project: "h5player", task: "B-503" }, HUMAN);
    expect(g.data).toMatchObject({ state: "in_review", state_label: "审阅中" });
  });
});

describe("P4 explain_path", () => {
  const html = "<!doctype html><html><body>方案图解</body></html>";

  it("P4a plan_submit 给本机文件路径：服务端读取存档，返回 explain_url 与 sha256", async () => {
    await seedTask(env, { task: "R-511", checks: [], explain: false });
    const f = path.join(dir, "R-511-plan.html");
    writeFileSync(f, html);
    const r = await call(env, "plan_submit", { project: "h5player", task: "R-511", body: "方案", impact_paths: ["src/x/**"], explain_path: f });
    expect(r.data.explain_url).toMatch(/\/explain\/h5player\/R-511\/v1$/);
    expect(r.data.explain_sha256).toBe(sha256(html));
    expect(readFileSync(explainFile(env.deps.config, "h5player", "R-511", 1), "utf8")).toBe(html);
    const ev = await env.db.query("select payload from event where action = 'plan.submit' and payload->>'task' = 'R-511'");
    expect(ev.rows[0].payload.explain_sha256).toBe(sha256(html));
  });

  it("P4b 再报一版：方案档案追加 v2，v1 原样留着", async () => {
    const r = await call(env, "plan_submit", { project: "h5player", task: "R-511", body: "方案 v2", impact_paths: ["src/x/**", "src/y/**"], explain_html: html.replace("方案", "方案二") });
    expect(r.data.version).toBe(2);
    expect(readFileSync(explainFile(env.deps.config, "h5player", "R-511", 1), "utf8")).toBe(html);
    const g = await call(env, "task_get", { project: "h5player", task: "R-511" }, HUMAN);
    expect(g.data.plan).toMatchObject({ version: 2, body: "方案 v2", impact_paths: ["src/x/**", "src/y/**"] });
    expect(g.data.plan_history.map((x: { version: number }) => x.version)).toEqual([1, 2]);
    expect(await raw(env, "plan_submit", { project: "h5player", task: "R-511", body: "x", impact_paths: [] })).toMatchObject({ ok: false, code: "bad_input" });
    await expect(env.db.query("update plan_doc set body = 'x'")).rejects.toThrow(/只追加/);
  });

  it("P4c explain_html 也返回 sha256；两个都给 / 相对路径 / 目录 / 符号链接 / 不是 .html / 超过 2MB → bad_input", async () => {
    await seedTask(env, { task: "R-512", checks: [] });
    const base = { project: "h5player", task: "R-512", body: "方案", impact_paths: ["src/x/**"] };
    const ok = await call(env, "plan_submit", { ...base, explain_html: html });
    expect(ok.data.explain_sha256).toBe(sha256(html));

    const f = path.join(dir, "ok.html");
    writeFileSync(f, html);
    const sub = path.join(dir, "d.html");
    mkdirSync(sub);
    const link = path.join(dir, "link.html");
    symlinkSync(f, link);
    const txt = path.join(dir, "a.txt");
    writeFileSync(txt, html);
    const big = path.join(dir, "big.html");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    for (const extra of [{ explain_html: html, explain_path: f }, { explain_path: "rel/ok.html" }, { explain_path: sub }, { explain_path: link }, { explain_path: txt }, { explain_path: big }, { explain_path: path.join(dir, "none.html") }]) {
      const r = await raw(env, "plan_submit", { ...base, ...extra });
      expect(r, JSON.stringify(extra)).toMatchObject({ ok: false, code: "bad_input" });
    }
  });
});

describe("P12 非默认实例：next.command 里的 gix3 命令带实例环境", () => {
  it("config.cliEnv 设了 → gix3 命令前加上；不是 gix3 开头的命令不动", async () => {
    env.deps.config.cliEnv = "GIX3_HOME=/tmp/walk GIX3_URL=http://127.0.0.1:7339";
    try {
      const l = (await call(env, "lead_record", { project: "h5player", kind: "requirement", text: "P12", source_type: "conversation" })).data.code;
      const d = await call(env, "intake_draft", { project: "h5player", ...intakeBase, kind: "requirement", title: "P12", leads: [l], paths: ["src/p6/b.ts"] });
      expect(d.next.command).toBe(`GIX3_HOME=/tmp/walk GIX3_URL=http://127.0.0.1:7339 gix3 card ${d.data.card}`);
      const c = await call(env, "card_decide", { project: "h5player", card: d.data.card, decision: "confirm", via: "cli" }, HUMAN);
      expect(c.next.command).toMatch(/^做 h5player#\d+$/);
    } finally {
      delete env.deps.config.cliEnv;
    }
  });
});
