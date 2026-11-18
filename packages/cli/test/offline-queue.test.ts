import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { httpClient } from "../src/client.ts";
import { claimQueued, dropQueued, enqueue, flushQueue, queueDirPath, readQueue, QUEUE_LIMIT, settleClaimed, type QueuedCall } from "../src/queue.ts";
import { call } from "../src/commands/call.ts";
import { queue } from "../src/commands/queue.ts";

let home: string;
let prevHome: string | undefined;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "gix3-cli-queue-test-"));
  prevHome = process.env.GIX3_HOME;
  process.env.GIX3_HOME = home;
  writeFileSync(path.join(home, "token"), "tok");
  writeFileSync(path.join(home, "config.yaml"), "port: 7331\n");
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.GIX3_HOME;
  else process.env.GIX3_HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

const cfg = (baseUrl = "http://127.0.0.1:1") => ({ baseUrl, token: "tok", actor: "agent:cc-q" });
const dead = { call: async () => { throw new Error("ECONNREFUSED"); } };
const timeoutErr = { call: async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { code: "ABORT_ERR" }); } };

const writeToolsCache = (tools: Array<{ name: string; readOnly: boolean; noOfflineQueue?: boolean }>) => {
  mkdirSync(path.join(home, "cache"), { recursive: true });
  writeFileSync(path.join(home, "cache", "tools.json"), JSON.stringify({ fetched_at: new Date().toISOString(), tools }));
};

const out = () => {
  const lines: string[] = [];
  return { lines, sink: (l: string) => lines.push(l) };
};

const qdir = () => queueDirPath(process.env);
const item = (id: string, tool: string): QueuedCall => ({ id, tool, input: { n: id }, actor: "agent:cc-q", queued_at: `2026-11-17T00:00:0${id}.000Z` });

describe("队列核心：入队 / 读取 / 认领 / 丢弃 / 上限", () => {
  it("入队、读取（按序）、认领原子性、放回", () => {
    expect(enqueue(qdir(), item("a2", "round_report"))).toBeNull();
    expect(enqueue(qdir(), item("a1", "milestone"))).toBeNull();
    expect(readQueue(qdir()).map((x) => x.id)).toEqual(["a1", "a2"]); // 按 queued_at 排序
    // 认领是原子的：同一条第二次认领失败（别的进程在处理）
    const claimed = claimQueued(qdir(), "a1");
    expect(claimed).not.toBeNull();
    expect(claimQueued(qdir(), "a1")).toBeNull();
    // 连接失败放回原位；再次认领成功
    settleClaimed(qdir(), claimed!, true);
    expect(readQueue(qdir()).map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(claimQueued(qdir(), "a1")).not.toBeNull();
  });

  it("上限 100 条：满员拒绝入队", () => {
    for (let i = 0; i < QUEUE_LIMIT; i++) expect(enqueue(qdir(), item(`i${i.toString().padStart(3, "0")}`, "milestone"))).toBeNull();
    const reason = enqueue(qdir(), item("over", "milestone"));
    expect(reason).toContain("队列已满");
    expect(readQueue(qdir())).toHaveLength(QUEUE_LIMIT);
  });
});

describe("gix3 call：断线时写操作入队、读操作报错、超时不确定不排队（L5）", () => {
  it("写工具断线入队，退出码 0，提示含补发指引", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }, { name: "ping", readOnly: true }]);
    const o = out();
    const code = await call.run(["milestone", JSON.stringify({ project: "gix", name: "节点" })], { client: dead, out: o.sink, config: cfg() });
    expect(code).toBe(0);
    const env = JSON.parse(o.lines[0]!) as { ok: boolean; code: string };
    expect(env.ok).toBe(false);
    expect(env.code).toBe("offline_queued");
    const items = readQueue(qdir());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ tool: "milestone", actor: "agent:cc-q", input: { project: "gix", name: "节点" } });
  });

  it("只读工具断线：不入队、退出码 1", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }, { name: "task_get", readOnly: true }]);
    const o = out();
    const code = await call.run(["task_get", "{}"], { client: dead, out: o.sink, config: cfg() });
    expect(code).toBe(1);
    expect(o.lines[0]).toContain("offline_read_only");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("断线时判门、取证、本机跑检查直接报稍后重试，不入队（L-27）", async () => {
    writeToolsCache([
      { name: "gate_check", readOnly: false, noOfflineQueue: true },
      { name: "evidence_fetch", readOnly: false, noOfflineQueue: true },
      { name: "check_run", readOnly: false, noOfflineQueue: true },
      { name: "milestone", readOnly: false },
    ]);
    for (const tool of ["gate_check", "evidence_fetch", "check_run"]) {
      const o = out();
      const code = await call.run([tool, "{}"], { client: dead, out: o.sink, config: cfg() });
      expect(code).toBe(1);
      expect(o.lines[0]).toContain("offline_no_queue");
      expect(o.lines[0]).toContain("稍后重试");
    }
    expect(readQueue(qdir())).toHaveLength(0);
    // 普通写工具照旧入队
    const o2 = out();
    expect(await call.run(["milestone", "{}"], { client: dead, out: o2.sink, config: cfg() })).toBe(0);
    expect(readQueue(qdir())).toHaveLength(1);
  });

  it("升级前的旧缓存 / 无缓存 / --queue 也拦住重放有害的调用（审核 RV-438384f2 高）", async () => {
    // 升级前的缓存：ping、gate_check 都标成写操作、没有 noOfflineQueue 标记
    writeToolsCache([{ name: "ping", readOnly: false }, { name: "gate_check", readOnly: false }]);
    for (const tool of ["ping", "gate_check"]) {
      const o = out();
      expect(await call.run([tool, "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(1);
      expect(o.lines[0]).toContain("offline_no_queue");
    }
    expect(readQueue(qdir())).toHaveLength(0);
    // 完全没有缓存：内置名单兜底；--queue 强制也不放行
    rmSync(path.join(home, "cache", "tools.json"));
    const o1 = out();
    expect(await call.run(["evidence_fetch", "{}"], { client: dead, out: o1.sink, config: cfg() })).toBe(1);
    expect(o1.lines[0]).toContain("offline_no_queue");
    const o2 = out();
    expect(await call.run(["--queue", "check_run", "{}"], { client: dead, out: o2.sink, config: cfg() })).toBe(1);
    expect(o2.lines[0]).toContain("offline_no_queue");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("带 URL 分隔符的工具名一律不调、不入队（审核 RV-34f8d78e 高）", async () => {
    const o = out();
    // 在线也不调：拼进请求路径会路由到分隔符前的那个工具
    expect(await call.run(["gate_check?", "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(2);
    expect(o.lines[0]).toContain("bad_input");
    expect(o.lines[0]).toContain("工具名不合法");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("超时（结果未知）：不入队、明确提示核对", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }]);
    const o = out();
    const code = await call.run(["milestone", "{}"], { client: timeoutErr, out: o.sink, config: cfg() });
    expect(code).toBe(1);
    expect(o.lines[0]).toContain("offline_timeout");
    expect(o.lines[0]).toContain("结果未知");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("没有工具清单缓存：默认拒绝入队，--queue 强制入队", async () => {
    const o1 = out();
    expect(await call.run(["milestone", "{}"], { client: dead, out: o1.sink, config: cfg() })).toBe(1);
    expect(o1.lines[0]).toContain("offline_unknown_tool");
    const o2 = out();
    expect(await call.run(["--queue", "milestone", "{}"], { client: dead, out: o2.sink, config: cfg() })).toBe(0);
    expect(readQueue(qdir())).toHaveLength(1);
  });

  it("清单里没有的工具：不入队", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }]);
    const o = out();
    expect(await call.run(["nope", "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(1);
    expect(o.lines[0]).toContain("not_found");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("队列满：拒收新条目", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }]);
    for (let i = 0; i < QUEUE_LIMIT; i++) enqueue(qdir(), item(`i${i.toString().padStart(3, "0")}`, "milestone"));
    const o = out();
    expect(await call.run(["milestone", "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(1);
    expect(o.lines[0]).toContain("offline_queue_full");
  });

  it("服务可达：原样返回信封；缓存缺失时拉一次清单，TTL 内不再重复拉", async () => {
    let toolListHits = 0;
    const srv: Server = createServer((req, res) => {
      const path0 = req.url ?? "";
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && path0 === "/api/tools") {
        toolListHits++;
        res.end(JSON.stringify({ ok: true, data: { tools: [{ name: "ping", readOnly: true }, { name: "milestone", readOnly: false }] } }));
        return;
      }
      res.end(JSON.stringify({ ok: true, data: { pong: true } }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      const o = out();
      const client = httpClient(cfg(`http://127.0.0.1:${port}`));
      expect(await call.run(["ping", '{"echo":"hi"}'], { client, out: o.sink, config: cfg(`http://127.0.0.1:${port}`) })).toBe(0);
      expect(JSON.parse(o.lines[0]!)).toMatchObject({ ok: true, data: { pong: true } });
      expect(existsSync(path.join(home, "cache", "tools.json"))).toBe(true);
      // TTL 内第二次成功调用不再拉清单（审核 66486bf3【低】）
      const o2 = out();
      expect(await call.run(["ping", "{}"], { client, out: o2.sink, config: cfg(`http://127.0.0.1:${port}`) })).toBe(0);
      expect(toolListHits).toBe(1);
      // 断线时缓存可用：milestone 自动入队
      const o3 = out();
      expect(await call.run(["milestone", "{}"], { client: dead, out: o3.sink, config: cfg() })).toBe(0);
      expect(readQueue(qdir())).toHaveLength(1);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe("gix3 queue：并发补发不重复不丢条、拒收与结果未知如实呈现（L5）", () => {
  const received: string[] = [];
  let srv: Server;
  let port: number;

  const start = async (opts: { rejectTools?: string[]; htmlTools?: string[] } = {}) => {
    received.length = 0;
    srv = createServer((req, res) => {
      const m = /^\/api\/tools\/([a-z_]+)$/.exec(req.url ?? "");
      req.on("data", () => {});
      req.on("end", () => {
        const tool = m?.[1] ?? "?";
        received.push(tool);
        if (opts.htmlTools?.includes(tool)) {
          res.setHeader("content-type", "text/html");
          res.end("<html>gateway error</html>");
          return;
        }
        res.setHeader("content-type", "application/json");
        if (opts.rejectTools?.includes(tool)) res.end(JSON.stringify({ ok: false, code: "round_expired", message: "这一段已经没了", hint: "重新领取" }));
        else res.end(JSON.stringify({ ok: true, data: {} }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    port = (srv.address() as { port: number }).port;
  };
  const stop = () => new Promise<void>((r) => srv.close(() => r()));

  afterEach(stop);

  const flushCmd = async () => {
    const o = out();
    const code = await queue.run(["flush"], { client: httpClient(cfg(`http://127.0.0.1:${port}`)), out: o.sink, config: cfg(`http://127.0.0.1:${port}`) });
    return { code, lines: o.lines };
  };

  it("补发：按序送达、拒收条目如实呈现并删除", async () => {
    await start({ rejectTools: ["round_report"] });
    enqueue(qdir(), item("b1", "milestone"));
    enqueue(qdir(), item("b2", "round_report"));
    enqueue(qdir(), item("b3", "milestone"));
    const { code, lines } = await flushCmd();
    expect(code).toBe(0);
    expect(received).toEqual(["milestone", "round_report", "milestone"]);
    expect(lines.join("\n")).toContain("b2 round_report：GIX 拒收（round_expired）");
    expect(lines.join("\n")).toContain("发出 3（其中 GIX 拒收 1、结果未知 0）、剩 0 条");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("非 JSON 响应（结果未知）：从队列移除、不自动重试", async () => {
    await start({ htmlTools: ["round_report"] });
    enqueue(qdir(), item("h1", "round_report"));
    const { code, lines } = await flushCmd();
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("结果未知");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("升级前入队的判门条目补发时丢弃不发送、写工具照常补发（审核 RV-438384f2 高）", async () => {
    await start();
    enqueue(qdir(), item("f1", "gate_check"));
    enqueue(qdir(), item("f2", "milestone"));
    const { code, lines } = await flushCmd();
    expect(code).toBe(0);
    expect(received).toEqual(["milestone"]); // gate_check 没发出去
    expect(lines.join("\n")).toContain("f1 gate_check：不补发");
    expect(lines.join("\n")).toContain("丢弃 1");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("队列里工具名不合法的条目补发时丢弃不发送（审核 RV-34f8d78e 高）", async () => {
    await start();
    enqueue(qdir(), { id: "g1", tool: "gate_check?", input: { project: "demo", mr_iid: 1 }, actor: "agent:cc-q", queued_at: "2026-11-17T00:00:09.000Z" });
    const { code, lines } = await flushCmd();
    expect(code).toBe(0);
    expect(received).toEqual([]); // 没有任何 POST
    expect(lines.join("\n")).toContain("g1 gate_check?：不补发（工具名不合法）");
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("并发两个补发：每条恰好发一次、无重复无丢条（审核 66486bf3【高】）", async () => {
    await start();
    for (let i = 0; i < 6; i++) enqueue(qdir(), item(`p${i}`, "milestone"));
    const seen: string[] = [];
    const slowPost = async (it: QueuedCall) => {
      await new Promise((r) => setTimeout(r, 3));
      seen.push(it.id);
      return { networkFail: false, text: "已送达" };
    };
    await Promise.all([flushQueue(qdir(), slowPost, () => {}), flushQueue(qdir(), slowPost, () => {})]);
    expect(new Set(seen).size).toBe(seen.length); // 无重复
    expect(seen).toHaveLength(6); // 不丢
    expect(readQueue(qdir())).toHaveLength(0);
  });

  it("服务不可达：第一条就停、认领过的条目放回，退出码 1", async () => {
    await start();
    await stop();
    enqueue(qdir(), item("c1", "milestone"));
    enqueue(qdir(), item("c2", "milestone"));
    const { code, lines } = await flushCmd();
    expect(code).toBe(1);
    expect(readQueue(qdir())).toHaveLength(2);
    expect(lines.join("\n")).toContain("服务不可达");
  });

  it("list / drop / clear", async () => {
    await start();
    enqueue(qdir(), item("d1", "milestone"));
    const o = out();
    expect(await queue.run(["list"], { client: dead, out: o.sink, config: cfg() })).toBe(0);
    expect(o.lines.join("\n")).toContain("d1");
    expect(await queue.run(["drop", "d1"], { client: dead, out: o.sink, config: cfg() })).toBe(0);
    expect(o.lines.join("\n")).toContain("已丢弃 d1");
    expect(await queue.run(["drop", "zz"], { client: dead, out: o.sink, config: cfg() })).toBe(0);
    expect(o.lines.join("\n")).toContain("没有 id=zz");
    expect(await queue.run(["clear"], { client: dead, out: o.sink, config: cfg() })).toBe(0);
    expect(readQueue(qdir())).toHaveLength(0);
    expect(await queue.run(["nonsense"], { client: dead, out: o.sink, config: cfg() })).toBe(2);
  });

  it("call 成功时顺手补发离线队列", async () => {
    await start();
    enqueue(qdir(), item("e1", "milestone"));
    const e = out();
    expect(await call.run(["ping", "{}"], { client: httpClient(cfg(`http://127.0.0.1:${port}`)), out: e.sink, err: e.sink, config: cfg(`http://127.0.0.1:${port}`) })).toBe(0);
    expect(e.lines.join("\n")).toContain("补发");
    expect(received).toContain("milestone");
    expect(readQueue(qdir())).toHaveLength(0);
  });
});
