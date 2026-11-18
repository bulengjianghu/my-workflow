import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PortError } from "@gix3/core";
import { GitLabHttp, nextPageQuery } from "../src/adapters/gitlab-http.ts";

/** Codex 审核第 2 轮：F1 认 Link rel="next" 分页；G1 下游触发作业；G2 MR 详情 head_pipeline；G4 起点规范化为 UTC。本地假 HTTP，不连真 GitLab。 */

const PID = encodeURIComponent("web/p");
let srv: Server;
let base = "";
const hits: string[] = [];

beforeAll(async () => {
  srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(`${u.pathname}${u.search}`);
    const json = (code: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const p = u.pathname.replace(`/api/v4/projects/${PID}`, "");
    const link = (q: string) => ({ link: `<http://127.0.0.1/api/v4/projects/${PID}${p}?${q}>; rel="next", <http://127.0.0.1/x?page=1>; rel="first"` });
    // 作业列表：只给 Link 头（keyset 风格游标），第二页有失败作业
    if (p === "/pipelines/7/jobs") {
      if (u.searchParams.get("cursor") === "c2") return json(200, [{ id: 72, name: "e2e", status: "failed", allow_failure: false }]);
      return json(200, [{ id: 71, name: "unit", status: "success" }], link("cursor=c2&per_page=100"));
    }
    // 作业列表：Link 一直有下一页 → 没取完
    if (p === "/pipelines/8/jobs") return json(200, [{ id: 80 + Number(u.searchParams.get("page") ?? 1), name: "x", status: "success" }], link(`page=${Number(u.searchParams.get("page") ?? 1) + 1}&per_page=100`));
    if (p === "/pipelines/7/bridges")
      return json(200, [{ id: 75, name: "trigger-e2e", stage: "downstream", status: "success", allow_failure: false, downstream_pipeline: { id: 900, status: "failed", web_url: "https://g/p/900" } }]);
    if (p === "/pipelines/9/bridges") return json(404, { message: "404" });
    if (p === "/merge_requests/5")
      return json(200, { iid: 5, state: "opened", sha: "a".repeat(40), source_branch: "f", target_branch: "main", head_pipeline: { id: 7, sha: "b".repeat(40), ref: "refs/merge-requests/5/merge", status: "failed", source: "merge_request_event", web_url: "https://g/p/7" } });
    // r4 G2：MR 流水线列表
    if (p === "/merge_requests/5/pipelines") return json(200, [{ id: 7, sha: "b".repeat(40), ref: "refs/merge-requests/5/merge", status: "failed", source: "merge_request_event", web_url: "https://g/p/7" }]);
    if (p === "/merge_requests/6") return json(200, { iid: 6, state: "opened", sha: "c".repeat(40), source_branch: "f", target_branch: "main" });
    if (p === "/merge_requests")
      return json(200, [
        { iid: 1, state: "merged", sha: "1".repeat(40), merged_at: "2026-11-18T03:00:00Z" },
        { iid: 2, state: "merged", sha: "2".repeat(40), merged_at: "2026-11-18T01:59:00Z" },
      ]);
    return json(404, { message: "404" });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v4`;
});
afterAll(async () => new Promise<void>((r) => srv.close(() => r())));

const client = () => new GitLabHttp({ host: "gitlab.example", baseUrl: base, token: "tok" });

describe("GitLabHttp（Codex 审核 r2）", () => {
  it("F1：只有 Link rel=next 也翻页（第二页的失败作业读得到）；Link 一直有下一页 → 严格模式抛 PortError", async () => {
    const js = await client().listPipelineJobs("web/p", 7);
    expect(js.map((j) => [j.name, j.status])).toEqual([["unit", "success"], ["e2e", "failed"]]);
    expect(hits.some((h) => h.includes("/pipelines/7/jobs") && h.includes("cursor=c2"))).toBe(true);
    await expect(client().listPipelineJobs("web/p", 8)).rejects.toBeInstanceOf(PortError);
  });

  it("nextPageQuery：X-Next-Page 优先；只有 Link 时取 rel=next 的查询参数；都没有 → null", () => {
    expect(nextPageQuery(new Headers({ "x-next-page": "3" }), { a: "1" })).toEqual({ a: "1", per_page: 100, page: "3" });
    expect(nextPageQuery(new Headers({ link: '<https://g/x?page=1>; rel="prev", <https://g/x?page=2&per_page=100>; rel="next"' }), {})).toEqual({ page: "2", per_page: "100" });
    expect(nextPageQuery(new Headers({ "x-next-page": "", link: '<https://g/x?page=1>; rel="first"' }), {})).toBeNull();
  });

  it("G1：下游触发作业映射 downstream_pipeline；404 抛 PortError（不当没有）", async () => {
    const bs = await client().listPipelineBridges("web/p", 7);
    expect(bs[0]).toMatchObject({ name: "trigger-e2e", status: "success", pipeline_id: 7, allow_failure: false, downstream_pipeline: { id: 900, status: "failed" } });
    await expect(client().listPipelineBridges("web/p", 9)).rejects.toBeInstanceOf(PortError);
  });

  it("G2：MR 详情带 head_pipeline（合并结果流水线）；没有就不带", async () => {
    expect((await client().getMr("web/p", 5))!.head_pipeline).toMatchObject({ id: 7, sha: "b".repeat(40), status: "failed", source: "merge_request_event" });
    expect((await client().getMr("web/p", 6))!.head_pipeline).toBeUndefined();
  });

  it("r4 G2：MR 流水线列表映射 ref / sha；MR 不存在（404）抛 PortError，不当「不属于」", async () => {
    expect(await client().listMrPipelines("web/p", 5)).toEqual([expect.objectContaining({ id: 7, ref: "refs/merge-requests/5/merge", sha: "b".repeat(40) })]);
    await expect(client().listMrPipelines("web/p", 404)).rejects.toBeInstanceOf(PortError);
  });

  it("G4：起点带时区偏移 → 发给 GitLab 的 updated_after 是 UTC ISO；合入时间按时间戳过滤", async () => {
    const ms = await client().listMergedMrs("web/p", { since: "2026-11-18T10:00:00+08:00" });
    expect(ms.map((m) => m.iid)).toEqual([1]);
    const h = hits.filter((x) => x.startsWith(`/api/v4/projects/${PID}/merge_requests?`)).at(-1)!;
    expect(new URL(h, "http://x").searchParams.get("updated_after")).toBe("2026-11-18T02:00:00.000Z");
  });
});
