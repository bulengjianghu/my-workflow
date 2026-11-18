import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PortError } from "@gix3/core";
import { GitLabHttp } from "../src/adapters/gitlab-http.ts";

/**
 * Codex 审核第 4 轮 H6：写提交状态遇 400 Cannot transition status 不再一律当成功——回读同名状态最新一条，是目标状态才算写上。
 * 本地假 HTTP，按 GitLab 行为模拟：终态（success / failed / canceled）之间的转换被拒；同状态重写也被拒。不连真 GitLab。
 */

const P = encodeURIComponent("web/app");
const statuses = new Map<string, Array<{ id: number; name: string; status: string }>>();
const reads: string[] = [];
let nextId = 1;
let srv: Server;
let base = "";

beforeAll(async () => {
  srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const post = new RegExp(`^/api/v4/projects/${P}/statuses/([0-9a-f]{40})$`).exec(u.pathname);
    if (post && req.method === "POST") {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        const body = JSON.parse(b) as { state: string; name: string };
        const list = statuses.get(post[1]!) ?? [];
        const cur = list.filter((s) => s.name === body.name).at(-1);
        if (cur && (cur.status === body.state || ["success", "failed", "canceled"].includes(cur.status)))
          return json(400, { message: `Cannot transition status via :${body.state === "failed" ? "drop" : "run"} from :${cur.status}` });
        list.push({ id: nextId++, name: body.name, status: body.state });
        statuses.set(post[1]!, list);
        json(201, { id: nextId - 1, status: body.state });
      });
      return;
    }
    const get = new RegExp(`^/api/v4/projects/${P}/repository/commits/([0-9a-f]{40})/statuses$`).exec(u.pathname);
    if (get && req.method === "GET") {
      reads.push(`${u.pathname}${u.search}`);
      const name = u.searchParams.get("name");
      // GitLab 默认按 id 升序返回；回读要自己取最新一条
      return json(200, (statuses.get(get[1]!) ?? []).filter((s) => !name || s.name === name));
    }
    return json(404, { message: "404 Not found" });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v4`;
});
afterAll(async () => new Promise<void>((r) => srv.close(() => r())));

const client = () => new GitLabHttp({ host: "gitlab.example", baseUrl: base, token: "tok" });
const st = (state: "pending" | "success" | "failed") => ({ name: "gix/gate", state, description: state });

describe("GitLabHttp.setCommitStatus（Codex 审核 r4 H6）", () => {
  it("旧状态 success → 写 failed 被 GitLab 拒（Cannot transition）→ 回读仍是 success → 抛 PortError（门回执 status.ok=false）", async () => {
    const sha = "a".repeat(40);
    await client().setCommitStatus("web/app", sha, st("success"));
    const err = await client().setCommitStatus("web/app", sha, st("failed")).catch((e) => e);
    expect(err).toBeInstanceOf(PortError);
    expect((err as Error).message).toMatch(/Cannot transition status.*是 success.*不是要写的 failed/);
    expect(reads.at(-1)).toContain(`/repository/commits/${sha}/statuses?name=gix%2Fgate`);
  });

  it("旧状态 failed → 再写 failed 被拒 → 回读已是 failed → 算写上，正常返回", async () => {
    const sha = "b".repeat(40);
    await client().setCommitStatus("web/app", sha, st("failed"));
    await expect(client().setCommitStatus("web/app", sha, st("failed"))).resolves.toBeUndefined();
  });

  it("回读取同名状态里 id 最大的一条（pending 之后的 success），不是第一条", async () => {
    const sha = "c".repeat(40);
    await client().setCommitStatus("web/app", sha, st("pending"));
    await client().setCommitStatus("web/app", sha, st("success"));
    await expect(client().setCommitStatus("web/app", sha, st("success"))).resolves.toBeUndefined();
    await expect(client().setCommitStatus("web/app", sha, st("pending"))).rejects.toThrow(/是 success.*不是要写的 pending/);
  });

  it("回读只看同名状态：别的名字是终态不算数；同名最新是别的终态 → 抛", async () => {
    const sha = "d".repeat(40);
    statuses.set(sha, [{ id: 999, name: "other/ctx", status: "success" }]);
    await expect(client().setCommitStatus("web/app", sha, st("failed"))).resolves.toBeUndefined();
    const sha2 = "e".repeat(40);
    statuses.set(sha2, [{ id: 1000, name: "gix/gate", status: "canceled" }]);
    await expect(client().setCommitStatus("web/app", sha2, st("success"))).rejects.toThrow(/是 canceled.*不是要写的 success/);
  });
});
