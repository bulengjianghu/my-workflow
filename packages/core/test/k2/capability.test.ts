import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { URL_TTL_MS } from "../../src/modules/capability/service.ts";

/** K2 X10：能力目录登记 / 读取缓存 / 刷新 / URL 来源 / 任务包摘要。夹具是 media-platform 四份能力指南的拷贝。 */

const FIX = fileURLToPath(new URL("./fixtures/capabilities/", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "gix3-cap-"));
for (const f of ["ci.md", "remote.md", "local-smoke.md", "human.md"]) copyFileSync(path.join(FIX, f), path.join(dir, f));
const p = (f: string) => path.join(dir, f);

let env: TestEnv;
let server: Server;
let url = "";
let hits = 0;
let served = "# 远端指南 v1\n";
beforeAll(async () => {
  env = await createTestEnv("k2_capability");
  await seedProject(env, "media-platform");
  server = createServer((req, res) => {
    hits++;
    if (req.url === "/gone.md") return void res.writeHead(404).end("no");
    res.writeHead(200, { "content-type": "text/markdown" }).end(served);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await env.cleanup();
});

const add = (kind: string, name: string, summary: string, guide: string) => call(env, "capability_upsert", { project: "media-platform", kind, name, summary, guide_source: guide }, HUMAN);

describe("登记与读取", () => {
  it("四类能力登记：立即读指南、记哈希与取到时间", async () => {
    const r = await add("remote", "remote", "检查项写明真机时用：iPhone Safari / Android Chrome", p("remote.md"));
    expect(r.data).toMatchObject({ created: true, kind: "remote", kind_label: "Remote 真机", name: "remote", guide: { source: p("remote.md"), error: null } });
    expect(r.data.guide.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.data.guide.how).toBe('capabilities({ project: "media-platform", name: "remote" }) 取全文');
    await add("ci", "ci", "合入请求流水线：单测 + junit 报告", p("ci.md"));
    await add("local_smoke", "local-smoke", "本机无头 Chrome 冒烟", p("local-smoke.md"));
    await add("human", "human", "锁屏 / 真后台 / 肉眼判画面，找人勾选", p("human.md"));

    const all = await call(env, "capabilities", { project: "media-platform" }, agent("s"));
    expect(all.data.capabilities.map((c: { kind: string }) => c.kind)).toEqual(["ci", "remote", "local_smoke", "human"]);
    const remote = all.data.capabilities.find((c: { name: string }) => c.name === "remote");
    expect(remote.guide.body).toBe(readFileSync(p("remote.md"), "utf8"));
    expect(remote.guide.body).toContain("能力：Remote 真机");
    const one = await call(env, "capabilities", { project: "media-platform", name: "ci" }, agent("s"));
    expect(one.data.count).toBe(1);
    expect(one.data.capabilities[0].guide.body).toContain("CI");
  });

  it("只给人登记：智能体调 capability_upsert 被拒；来源要绝对路径或 URL", async () => {
    expect(await raw(env, "capability_upsert", { project: "media-platform", kind: "ci", name: "x", summary: "x", guide_source: p("ci.md") }, agent("s"))).toMatchObject({ ok: false, code: "forbidden" });
    expect(await raw(env, "capability_upsert", { project: "media-platform", kind: "ci", name: "x", summary: "x", guide_source: "docs/ci.md" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "capability_upsert", { project: "media-platform", kind: "device", name: "x", summary: "x", guide_source: p("ci.md") }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("本机指南改了：下一次 capabilities 就拿到新正文、新哈希；读不到时保留旧缓存并标 stale", async () => {
    const before = (await call(env, "capabilities", { project: "media-platform", name: "human" })).data.capabilities[0].guide;
    writeFileSync(p("human.md"), `${readFileSync(p("human.md"), "utf8")}\n- 新增：找测试同学勾选\n`);
    const after = (await call(env, "capabilities", { project: "media-platform", name: "human" })).data.capabilities[0].guide;
    expect(after.sha256).not.toBe(before.sha256);
    expect(after.body).toContain("新增：找测试同学勾选");
    const ev = await env.db.query("select count(*)::int as n from event where action = 'capability.guide'");
    expect(ev.rows[0].n).toBe(5); // 登记 4 次 + 改动 1 次
    // 正文没变：不写库
    await call(env, "capabilities", { project: "media-platform", name: "human" });
    expect((await env.db.query("select count(*)::int as n from event where action like 'capability.%' and action <> 'capability.upsert'")).rows[0].n).toBe(5);

    await add("human", "human", "锁屏 / 真后台 / 肉眼判画面，找人勾选", p("missing.md"));
    const g = (await call(env, "capabilities", { project: "media-platform", name: "human" })).data.capabilities[0].guide;
    expect(g).toMatchObject({ stale: true, source: p("missing.md") });
    expect(g.error).toContain("ENOENT");
    expect(g.body).toContain("新增：找测试同学勾选");
    await add("human", "human", "锁屏 / 真后台 / 肉眼判画面，找人勾选", p("human.md"));
  });

  it("URL 来源：缓存 6 小时，过期才重取；capability_refresh 强制重取；404 记错误", async () => {
    await add("remote", "remote-guide", "Remote 团队维护的指南", `${url}/remote.md`);
    expect(hits).toBe(1);
    served = "# 远端指南 v2\n";
    let g = (await call(env, "capabilities", { project: "media-platform", name: "remote-guide" })).data.capabilities[0].guide;
    expect(g.body).toBe("# 远端指南 v1\n");
    expect(hits).toBe(1);
    env.clock.now = new Date(env.clock.now.getTime() + URL_TTL_MS + 1000);
    g = (await call(env, "capabilities", { project: "media-platform", name: "remote-guide" })).data.capabilities[0].guide;
    expect(g.body).toBe("# 远端指南 v2\n");
    expect(hits).toBe(2);
    served = "# 远端指南 v3\n";
    const r = await call(env, "capability_refresh", { project: "media-platform", name: "remote-guide" }, HUMAN);
    expect(r.data.capabilities[0].guide.sha256).not.toBe(g.sha256);
    expect(hits).toBe(3);
    const bad = await add("remote", "gone", "x", `${url}/gone.md`);
    expect(bad.data.guide.error).toBe("HTTP 404");
    expect(bad.next.text).toContain("指南没读到");
    await call(env, "capability_remove", { project: "media-platform", name: "gone" }, HUMAN);
    expect(await raw(env, "capability_remove", { project: "media-platform", name: "gone" }, HUMAN)).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("任务包", () => {
  it("task_claim 的 capabilities = 名称 + 一句话 + 怎么取全文（不带正文）", async () => {
    seedIssue(env, 104, { title: "时移事件", path: "web/media-platform" });
    const c = await call(env, "task_claim", { task: "media-platform#104", sessionId: "s104" }, agent("s104"));
    const caps = c.data.package.capabilities;
    expect(caps.map((x: { name: string }) => x.name)).toEqual(["ci", "remote", "remote-guide", "local-smoke", "human"]);
    expect(caps[1]).toEqual({ kind: "remote", kind_label: "Remote 真机", name: "remote", summary: "检查项写明真机时用：iPhone Safari / Android Chrome", how: 'capabilities({ project: "media-platform", name: "remote" }) 取全文' });
    expect(JSON.stringify(caps)).not.toContain("怎么用（智能体直连");
    // 按任务取能力
    const byTask = await call(env, "capabilities", { task: "media-platform#104", kind: "remote" }, agent("s104"));
    expect(byTask.data.capabilities.map((x: { name: string }) => x.name)).toEqual(["remote", "remote-guide"]);
  });
});
