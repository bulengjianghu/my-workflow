import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PortError } from "@gix3/core";
import { GitLabHttp } from "../src/adapters/gitlab-http.ts";

/** Codex 审核第 3 轮：H5 已合入 MR 列表严格读全；H6 写提交状态 404 抛错。本地假 HTTP，不连真 GitLab。 */

const ok = encodeURIComponent("web/ok");
const gone = encodeURIComponent("web/gone");
const holey = encodeURIComponent("web/holey");
const endless = encodeURIComponent("web/endless");
let srv: Server;
let base = "";

beforeAll(async () => {
  srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const page = Number(u.searchParams.get("page") ?? 1);
    const mr = (iid: number) => ({ iid, state: "merged", sha: String(iid).repeat(40).slice(0, 40), merged_at: "2026-11-18T03:00:00Z" });
    if (u.pathname === `/api/v4/projects/${ok}/merge_requests`) return page === 1 ? json(200, [mr(1)], { "x-next-page": "2" }) : json(200, [mr(2)]);
    // 第 2 页 404（中途缺页）
    if (u.pathname === `/api/v4/projects/${holey}/merge_requests`) return page === 1 ? json(200, [mr(1)], { "x-next-page": "2" }) : json(404, { message: "404" });
    // 一直有下一页（超过页数上限）
    if (u.pathname === `/api/v4/projects/${endless}/merge_requests`) return json(200, [mr(page)], { "x-next-page": String(page + 1) });
    if (u.pathname === `/api/v4/projects/${ok}/statuses/${"a".repeat(40)}` && req.method === "POST") return json(201, { id: 1, status: "success" });
    return json(404, { message: "404 Not found" });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v4`;
});
afterAll(async () => new Promise<void>((r) => srv.close(() => r())));

const client = () => new GitLabHttp({ host: "gitlab.example", baseUrl: base, token: "tok" });

describe("GitLabHttp（Codex 审核 r3）", () => {
  it("H5：已合入 MR 列表读齐才返回；404、中途缺页、超过页数上限仍有下一页 → PortError（不当「没有新合入」）", async () => {
    expect((await client().listMergedMrs("web/ok", { since: "2026-11-18T00:00:00Z" })).map((m) => m.iid)).toEqual([1, 2]);
    await expect(client().listMergedMrs("web/gone", { since: "2026-11-18T00:00:00Z" })).rejects.toBeInstanceOf(PortError);
    await expect(client().listMergedMrs("web/gone", { since: "2026-11-18T00:00:00Z" })).rejects.toThrow(/404/);
    await expect(client().listMergedMrs("web/holey", { since: "2026-11-18T00:00:00Z" })).rejects.toThrow(/404/);
    await expect(client().listMergedMrs("web/endless", { since: "2026-11-18T00:00:00Z" })).rejects.toThrow(/还没取完/);
  });

  it("H6：写提交状态 404 → PortError（不当已写）；2xx 正常返回", async () => {
    await expect(client().setCommitStatus("web/ok", "a".repeat(40), { name: "gix/gate", state: "success", description: "x" })).resolves.toBeUndefined();
    await expect(client().setCommitStatus("web/gone", "a".repeat(40), { name: "gix/gate", state: "success", description: "x" })).rejects.toBeInstanceOf(PortError);
    await expect(client().setCommitStatus("web/ok", "b".repeat(40), { name: "gix/gate", state: "failed", description: "x" })).rejects.toThrow(/404.*没写上/);
  });
});
