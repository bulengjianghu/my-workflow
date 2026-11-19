import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitLabHttp } from "../src/adapters/gitlab-http.ts";

/** L-40：GitLabHttp 读合入请求的冲突状态字段、目标分支头、冲突文件。本地假 HTTP，不连真 GitLab。 */

const p = encodeURIComponent("web/mp");
let srv: Server;
let base = "";
let target = "a".repeat(40);

beforeAll(async () => {
  srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const mr = (iid: number, x: object) => ({ iid, state: "opened", sha: "1".repeat(40), target_branch: "main", source_branch: `b-${iid}`, ...x });
    if (u.pathname === `/api/v4/projects/${p}/merge_requests/1`) return json(200, mr(1, { has_conflicts: false, detailed_merge_status: "mergeable" }));
    if (u.pathname === `/api/v4/projects/${p}/merge_requests/2`) return json(200, mr(2, { has_conflicts: true, detailed_merge_status: "conflict" }));
    if (u.pathname === `/api/v4/projects/${p}/merge_requests/2/conflicts`) return json(200, [{ old_path: "docs/决策.md", new_path: "docs/决策.md" }, { old_path: "a.ts", new_path: "a.ts" }]);
    // 冲突但 GitLab 解不了（/conflicts 404）：仍判冲突，文件留空
    if (u.pathname === `/api/v4/projects/${p}/merge_requests/3`) return json(200, mr(3, { has_conflicts: true, merge_status: "cannot_be_merged" }));
    if (u.pathname === `/api/v4/projects/${p}/merge_requests/4`) return json(200, mr(4, { has_conflicts: false, detailed_merge_status: "checking" }));
    if (u.pathname === `/api/v4/projects/${p}/repository/branches/main`) return json(200, { name: "main", commit: { id: target.toUpperCase() } });
    return json(404, { message: "404 Not found" });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v4`;
});
afterAll(async () => new Promise<void>((r) => srv.close(() => r())));

const client = () => new GitLabHttp({ host: "gitlab.example", baseUrl: base, token: "tok" });

describe("GitLabHttp.getMrMergeability / getBranchHead（L-40）", () => {
  it("干净 / 冲突（带冲突文件）/ 冲突但取不到文件 / 还在算 / MR 不存在", async () => {
    expect(await client().getMrMergeability("web/mp", 1)).toMatchObject({ state: "clean", target_branch: "main", target_sha: target, files: [] });
    expect(await client().getMrMergeability("web/mp", 2)).toMatchObject({ state: "conflict", files: ["docs/决策.md", "a.ts"], detail: "conflict" });
    expect(await client().getMrMergeability("web/mp", 3)).toMatchObject({ state: "conflict", files: [] });
    expect(await client().getMrMergeability("web/mp", 4)).toMatchObject({ state: "checking" });
    expect(await client().getMrMergeability("web/mp", 9)).toBeNull();
  });

  it("目标分支头：小写化；分支不存在返回 null", async () => {
    target = "b".repeat(40);
    expect(await client().getBranchHead("web/mp", "main")).toBe(target);
    expect(await client().getBranchHead("web/mp", "nope")).toBeNull();
  });
});
