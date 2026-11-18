import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import YAML from "yaml";

/**
 * K3（X8）CI 模板脚本 deploy/ci/gix-gate.mjs：用假 GitLab API 跑通 success / failed / pending 超时 / 令牌错。
 */

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/ci/gix-gate.mjs");
const HEAD = "a".repeat(40);
const MERGED = "f".repeat(40);

/** sha → 该提交的提交状态列表（按 GitLab 返回形状） */
const statuses = new Map<string, Array<{ id: number; name: string; status: string; description: string; target_url: string | null }>>();
const seen: Array<{ url: string; token: string | undefined }> = [];
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? "", token: req.headers["private-token"] as string | undefined });
    if (req.headers["private-token"] !== "good") {
      res.writeHead(401, { "content-type": "application/json" }).end('{"message":"401 Unauthorized"}');
      return;
    }
    const m = /^\/api\/v4\/projects\/356\/repository\/commits\/([0-9a-f]{40})\/statuses\?/.exec(req.url ?? "");
    if (!m) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(statuses.get(m[1]!) ?? []));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

function run(env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    execFile(
      process.execPath,
      [SCRIPT],
      { timeout: 20_000, env: { PATH: process.env.PATH ?? "", CI_API_V4_URL: base, CI_PROJECT_ID: "356", CI_COMMIT_SHA: HEAD, GIX_GATE_TOKEN: "good", GIX_GATE_POLL_SECONDS: "1", GIX_GATE_TIMEOUT_SECONDS: "3", ...env } },
      (err, stdout, stderr) => ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("gix-gate.mjs", () => {
  it("success → 退出 0；只认最新一条 gix/gate", async () => {
    statuses.set(HEAD, [
      { id: 1, name: "gix/gate", status: "failed", description: "GIX 门：还不能合，缺 1 项：图解 图解", target_url: null },
      { id: 5, name: "gix/gate", status: "success", description: "GIX 门：通过（版本 c3d4c36f）", target_url: "http://127.0.0.1:7331/ui/#/tasks/media-platform-104" },
      { id: 9, name: "other", status: "failed", description: "别的状态", target_url: null },
    ]);
    const r = await run({});
    expect(r.code).toBe(0);
    expect(r.out).toContain("通过：GIX 门：通过（版本 c3d4c36f）");
    expect(r.out).toContain("合入审阅页：http://127.0.0.1:7331/ui/#/tasks/media-platform-104");
    expect(seen.at(-1)!.url).toContain("name=gix%2Fgate");
  });

  it("failed → 退出 1，打印缺项一句话、审阅页与「重试」提示", async () => {
    statuses.set(HEAD, [{ id: 7, name: "gix/gate", status: "failed", description: "GIX 门：还不能合，缺 2 项：检查项 C2、图解 图解 v1", target_url: "http://x/ui/#/tasks/mp-1" }]);
    const r = await run({});
    expect(r.code).toBe(1);
    expect(r.out).toContain("门还不能合：GIX 门：还不能合，缺 2 项：检查项 C2、图解 图解 v1");
    expect(r.out).toContain("合入审阅页：http://x/ui/#/tasks/mp-1");
    expect(r.out).toContain("重试");
  });

  it("pending 一直不变 → 轮询到超时退出 1；没有状态也按判定中等", async () => {
    statuses.set(HEAD, [{ id: 8, name: "gix/gate", status: "pending", description: "GIX 正在判定合入门", target_url: null }]);
    const before = seen.length;
    const r = await run({});
    expect(r.code).toBe(1);
    expect(r.out).toContain("GIX 判定中（pending）");
    expect(r.out).toMatch(/等了 \d+ 秒仍没有结果/);
    expect(seen.length - before).toBeGreaterThanOrEqual(2);
    statuses.delete(HEAD);
    const r2 = await run({ GIX_GATE_TIMEOUT_SECONDS: "1" });
    expect(r2.code).toBe(1);
    expect(r2.out).toContain("GIX 还没判这个提交");
  });

  it("pending 中途变 success → 退出 0", async () => {
    statuses.set(HEAD, [{ id: 10, name: "gix/gate", status: "pending", description: "判定中", target_url: null }]);
    setTimeout(() => statuses.set(HEAD, [...statuses.get(HEAD)!, { id: 11, name: "gix/gate", status: "success", description: "GIX 门：通过", target_url: null }]), 500);
    const r = await run({ GIX_GATE_TIMEOUT_SECONDS: "8" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("判定中");
    expect(r.out).toContain("通过：GIX 门：通过");
  });

  it("合并结果流水线：查 MR 源分支头提交（CI_MERGE_REQUEST_SOURCE_BRANCH_SHA），不查临时合并提交", async () => {
    statuses.set(HEAD, [{ id: 12, name: "gix/gate", status: "success", description: "通过", target_url: null }]);
    const r = await run({ CI_COMMIT_SHA: MERGED, CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: HEAD });
    expect(r.code).toBe(0);
    expect(seen.at(-1)!.url).toContain(`/commits/${HEAD}/statuses`);
  });

  it("令牌没配 / 被拒 → 退出 1 并说清要什么权限", async () => {
    const r = await run({ GIX_GATE_TOKEN: "" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("缺 GIX_GATE_TOKEN");
    const r2 = await run({ GIX_GATE_TOKEN: "bad" });
    expect(r2.code).toBe(1);
    expect(r2.out).toContain("GitLab 拒绝了 GIX_GATE_TOKEN（401）");
    expect(r2.out).toContain("read_api");
  });
});

describe("gix-gate.gitlab-ci.yml", () => {
  it("一个 job：只在合入请求流水线跑、在 .post 终末阶段、跑 .gitlab/gix-gate.mjs、job 名不与提交状态 gix/gate 同名", () => {
    const y = YAML.parse(readFileSync(path.join(path.dirname(SCRIPT), "gix-gate.gitlab-ci.yml"), "utf8"));
    expect(Object.keys(y)).toEqual(["gix-gate"]);
    const j = y["gix-gate"];
    expect(j.rules).toEqual([{ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' }]);
    expect(j.script).toEqual(["node .gitlab/gix-gate.mjs"]);
    expect(j.variables).toMatchObject({ GIX_GATE_STATUS_NAME: "gix/gate", GIX_GATE_TIMEOUT_SECONDS: "600" });
    // Codex 审核 F3：在 GitLab 内置的终末阶段 .post，且不写 needs（否则提前跑、与后续阶段循环等待）
    expect(j.stage).toBe(".post");
    expect(j.needs).toBeUndefined();
  });
});
