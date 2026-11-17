import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createTestDb, TEST_DATABASE_URL, type TestDb } from "@gix3/core/testing";

/**
 * L5 端到端：临时数据目录 + 独立 schema 起真服务，把四个新能力连成一条链——
 * 启动等库 → 健康检查 → 写调用带会话号落库 → 退出留因 → 停服期间 CLI 写操作入队 → 恢复后补发。
 * 不碰在用的 ~/.gix3 与 7331 服务。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER_BIN = path.join(REPO_ROOT, "packages/server/src/bin.ts");
const CLI_BIN = path.join(REPO_ROOT, "packages/cli/src/bin.ts");

let home: string;
let t: TestDb;
let port: number;
let child: ChildProcess | null = null;
let stdoutAll: string;
let collecting = false;

const childEnv = (extra: Record<string, string> = {}) => ({
  ...process.env,
  GIX3_HOME: home,
  GIX3_PORT: String(port),
  GIX3_DATABASE_URL: TEST_DATABASE_URL,
  GIX3_URL: `http://127.0.0.1:${port}`,
  ...extra,
});

const startServer = async (): Promise<void> => {
  stdoutAll = "";
  collecting = true;
  child = spawn(process.execPath, [SERVER_BIN], { env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (c: Buffer) => {
    if (collecting) stdoutAll += c.toString();
  });
  child.stderr!.on("data", (c: Buffer) => {
    if (collecting) stdoutAll += c.toString();
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/healthz`);
      if (r.ok) return;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`服务 15 秒内没有健康。日志：\n${stdoutAll.slice(-2000)}`);
};

const stopServer = async (signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): Promise<void> => {
  if (!child) return;
  const c = child;
  child = null;
  const exited = new Promise<number | null>((r) => c.once("exit", (code) => r(code)));
  c.kill(signal);
  await exited;
  await new Promise((r) => setTimeout(r, 300)); // 端口释放
};

const runCli = async (args: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string }> => {
  const r = await new Promise<{ code: number; out: string }>((resolve) => {
    const c = spawn(process.execPath, [CLI_BIN, ...args], { env: childEnv(extraEnv), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d: Buffer) => (out += d));
    c.stderr.on("data", (d: Buffer) => (out += d));
    c.once("exit", (code) => resolve({ code: code ?? -1, out }));
  });
  return r;
};

const TOKEN = "gix3_e2e_token";

beforeAll(async () => {
  t = await createTestDb("e2e_self_heal");
  home = mkdtempSync(path.join(tmpdir(), "gix3-e2e-self-heal-"));
  port = 21000 + Math.floor(Math.random() * 30000);
  writeFileSync(path.join(home, "token"), TOKEN);
  writeFileSync(path.join(home, "config.yaml"), `port: ${port}\nschema: ${t.schema}\n`);
  await startServer();
}, 120000);

afterAll(async () => {
  collecting = false;
  await stopServer("SIGKILL");
  await t.cleanup();
  rmSync(home, { recursive: true, force: true });
}, 60000);

const authFetch = (tool: string, body: Record<string, unknown>, actor: string, sessionId?: string) =>
  fetch(`http://127.0.0.1:${port}/api/tools/${tool}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${TOKEN}`,
      "x-gix3-actor": actor,
    },
    body: JSON.stringify(sessionId ? { ...body, sessionId } : body),
  }).then((r) => r.json() as Promise<{ ok: boolean; data?: Record<string, unknown>; code?: string; message?: string }>);

describe("gix3 自愈与兜底全链路（L5）", () => {
  it("起服务 → 健康 → 写调用带会话号落库", { timeout: 90000 }, async () => {
    expect(stdoutAll).toContain("迁移完成");
    const reg = await authFetch("project_register", { key: "e2eproj", gitlab_path: "x/e2eproj" }, "human:tester");
    expect(reg.ok).toBe(true);
    const r = await authFetch("lead_record", { project: "e2eproj", kind: "defect", text: "端到端线索", source_type: "during_work" }, "agent:zcode-e2e", "cc-e2e-1");
    expect(r.ok).toBe(true);
    const row = (await t.db.query("select recorder from lead where text = '端到端线索'")).rows[0] as { recorder: string };
    expect(row.recorder).toBe("agent:cc-e2e-1");
  });

  it("CLI 走同一接口调成功（spawn 进程级）", { timeout: 90000 }, async () => {
    const r = await runCli(["call", "lead_record", JSON.stringify({ project: "e2eproj", kind: "requirement", text: "CLI 线索", source_type: "during_work", sessionId: "cc-e2e-2" })], {
      GIX3_ACTOR: "agent:cli-e2e",
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true });
    const row = (await t.db.query("select recorder from lead where text = 'CLI 线索'")).rows[0] as { recorder: string };
    expect(row.recorder).toBe("agent:cc-e2e-2");
  });

  it("SIGTERM 退出留因：日志里有收到信号与退出码", { timeout: 90000 }, async () => {
    await stopServer("SIGTERM");
    expect(stdoutAll).toContain("收到 SIGTERM");
    expect(stdoutAll).toContain("进程退出 code=0");
    await startServer();
  });

  it("停服期间 CLI 写操作入队，恢复后补发落库", { timeout: 120000 }, async () => {
    await stopServer("SIGTERM");
    const r = await runCli(["call", "lead_record", JSON.stringify({ project: "e2eproj", kind: "defect", text: "断线线索", source_type: "during_work", sessionId: "cc-e2e-3" })], {
      GIX3_ACTOR: "agent:cli-e2e",
    });
    expect(r.code).toBe(0);
    const envelope = JSON.parse(r.out) as { ok: boolean; code: string };
    expect(envelope.code).toBe("offline_queued");
    expect(existsSync(path.join(home, "write-queue.jsonl"))).toBe(true);

    await startServer();
    const f = await runCli(["queue", "flush"]);
    expect(f.code).toBe(0);
    expect(f.out).toContain("发出 1");
    const row = (await t.db.query("select recorder from lead where text = '断线线索'")).rows[0] as { recorder: string };
    expect(row.recorder).toBe("agent:cc-e2e-3");
    expect((await runCli(["queue", "list"])).out).toContain("队列是空的");
  });

  it("重启后服务自愈可用（不依赖人工）", { timeout: 90000 }, async () => {
    const r = await authFetch("ping", { echo: "again" }, "human:tester");
    expect(r).toMatchObject({ ok: true });
  });
});
