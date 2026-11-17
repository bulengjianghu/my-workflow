import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { httpClient } from "../src/client.ts";
import { dropQueued, enqueue, queueFilePath, readQueue, QUEUE_LIMIT, type QueuedCall } from "../src/queue.ts";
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
const ok = { call: async () => ({ ok: true as const, data: {} }) };

const writeToolsCache = (tools: Array<{ name: string; readOnly: boolean }>) => {
  mkdirSync(path.join(home, "cache"), { recursive: true });
  writeFileSync(path.join(home, "cache", "tools.json"), JSON.stringify({ fetched_at: new Date().toISOString(), tools }));
};

const out = () => {
  const lines: string[] = [];
  return { lines, sink: (l: string) => lines.push(l) };
};

const qfile = () => queueFilePath(process.env);
const item = (id: string, tool: string): QueuedCall => ({ id, tool, input: { n: id }, actor: "agent:cc-q", queued_at: "2026-11-17T00:00:00Z" });

describe("队列核心：入队 / 读取 / 丢弃 / 上限", () => {
  it("入队、读取、drop、clear", () => {
    expect(enqueue(qfile(), item("a1", "milestone"))).toBeNull();
    expect(enqueue(qfile(), item("a2", "round_report"))).toBeNull();
    expect(readQueue(qfile()).map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(existsSync(qfile())).toBe(true);
    // 坏行跳过
    writeFileSync(qfile(), readFileSync(qfile(), "utf8") + "{broken\n");
    expect(readQueue(qfile())).toHaveLength(2);
    expect(dropQueued(qfile(), "a1")).toBe(true);
    expect(dropQueued(qfile(), "zz")).toBe(false);
    expect(readQueue(qfile()).map((x) => x.id)).toEqual(["a2"]);
  });

  it("上限 100 条：满员拒绝入队", () => {
    for (let i = 0; i < QUEUE_LIMIT; i++) expect(enqueue(qfile(), item(`i${i}`, "milestone"))).toBeNull();
    const reason = enqueue(qfile(), item("over", "milestone"));
    expect(reason).toContain("队列已满");
    expect(readQueue(qfile())).toHaveLength(QUEUE_LIMIT);
  });
});

describe("gix3 call：断线时写操作入队、读操作报错（L5）", () => {
  it("写工具断线入队，退出码 0，提示含补发指引", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }, { name: "ping", readOnly: true }]);
    const o = out();
    const code = await call.run(["milestone", JSON.stringify({ project: "gix", name: "节点" })], { client: dead, out: o.sink, config: cfg() });
    expect(code).toBe(0);
    const env = JSON.parse(o.lines[0]!) as { ok: boolean; code: string };
    expect(env.ok).toBe(false);
    expect(env.code).toBe("offline_queued");
    const items = readQueue(qfile());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ tool: "milestone", actor: "agent:cc-q", input: { project: "gix", name: "节点" } });
  });

  it("只读工具断线：不入队、退出码 1", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }, { name: "ping", readOnly: true }]);
    const o = out();
    const code = await call.run(["ping", "{}"], { client: dead, out: o.sink, config: cfg() });
    expect(code).toBe(1);
    expect(o.lines[0]).toContain("offline_read_only");
    expect(readQueue(qfile())).toHaveLength(0);
  });

  it("没有工具清单缓存：默认拒绝入队，--queue 强制入队", async () => {
    const o1 = out();
    expect(await call.run(["milestone", "{}"], { client: dead, out: o1.sink, config: cfg() })).toBe(1);
    expect(o1.lines[0]).toContain("offline_unknown_tool");
    const o2 = out();
    expect(await call.run(["--queue", "milestone", "{}"], { client: dead, out: o2.sink, config: cfg() })).toBe(0);
    expect(readQueue(qfile())).toHaveLength(1);
  });

  it("清单里没有的工具：不入队", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }]);
    const o = out();
    expect(await call.run(["nope", "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(1);
    expect(o.lines[0]).toContain("not_found");
    expect(readQueue(qfile())).toHaveLength(0);
  });

  it("队列满：拒收新条目", async () => {
    writeToolsCache([{ name: "milestone", readOnly: false }]);
    for (let i = 0; i < QUEUE_LIMIT; i++) enqueue(qfile(), item(`i${i}`, "milestone"));
    const o = out();
    expect(await call.run(["milestone", "{}"], { client: dead, out: o.sink, config: cfg() })).toBe(1);
    expect(o.lines[0]).toContain("offline_queue_full");
  });

  it("服务可达：原样返回信封，成功后写工具清单缓存供下次断线判定", async () => {
    const seen: Array<{ tool: string; path: string }> = [];
    const srv: Server = createServer((req, res) => {
      const path0 = req.url ?? "";
      seen.push({ tool: path0, path: path0 });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && path0 === "/api/tools") {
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
      // 成功调用后缓存已写：删掉缓存再断线调 milestone，这次能自动入队
      expect(existsSync(path.join(home, "cache", "tools.json"))).toBe(true);
      const o2 = out();
      expect(await call.run(["milestone", "{}"], { client: dead, out: o2.sink, config: cfg() })).toBe(0);
      expect(readQueue(qfile())).toHaveLength(1);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
    void seen;
  });
});

describe("gix3 queue：补发按序进行，拒收如实呈现、断线即停（L5）", () => {
  const received: string[] = [];
  let srv: Server;
  let port: number;

  const start = async (rejectTools: string[] = []) => {
    received.length = 0;
    srv = createServer((req, res) => {
      const m = /^\/api\/tools\/([a-z_]+)$/.exec(req.url ?? "");
      let body = "";
      req.on("data", (c: Buffer) => (body += c));
      req.on("end", () => {
        const tool = m?.[1] ?? "?";
        received.push(tool);
        res.setHeader("content-type", "application/json");
        if (rejectTools.includes(tool)) res.end(JSON.stringify({ ok: false, code: "round_expired", message: "这一段已经没了", hint: "重新领取" }));
        else res.end(JSON.stringify({ ok: true, data: {} }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    port = (srv.address() as { port: number }).port;
  };
  const stop = () => new Promise<void>((r) => srv.close(() => r()));

  afterEach(stop);

  it("补发：按序送达、拒收条目如实呈现并删除", async () => {
    await start(["round_report"]);
    enqueue(qfile(), item("b1", "milestone"));
    enqueue(qfile(), item("b2", "round_report"));
    enqueue(qfile(), item("b3", "milestone"));
    const o = out();
    const code = await queue.run(["flush"], { client: httpClient(cfg(`http://127.0.0.1:${port}`)), out: o.sink, config: cfg(`http://127.0.0.1:${port}`) });
    expect(code).toBe(0);
    expect(received).toEqual(["milestone", "round_report", "milestone"]);
    expect(o.lines.join("\n")).toContain("b2 round_report：GIX 拒收（round_expired）");
    expect(o.lines.join("\n")).toContain("发出 3（其中 GIX 拒收 1）、剩 0 条");
    expect(readQueue(qfile())).toHaveLength(0);
  });

  it("服务不可达：第一条就停，条目全保留，退出码 1", async () => {
    await start();
    await stop(); // 直接制造断线
    enqueue(qfile(), item("c1", "milestone"));
    enqueue(qfile(), item("c2", "milestone"));
    const o = out();
    const code = await queue.run(["flush"], { client: httpClient(cfg(`http://127.0.0.1:${port}`)), out: o.sink, config: cfg(`http://127.0.0.1:${port}`) });
    expect(code).toBe(1);
    expect(readQueue(qfile())).toHaveLength(2);
    expect(o.lines.join("\n")).toContain("服务不可达");
  });

  it("list / drop / clear", async () => {
    enqueue(qfile(), item("d1", "milestone"));
    const o = out();
    expect(await queue.run(["list"], { client: dead, out: o.sink })).toBe(0);
    expect(o.lines.join("\n")).toContain("d1");
    expect(await queue.run(["drop", "d1"], { client: dead, out: o.sink })).toBe(0);
    expect(o.lines.join("\n")).toContain("已丢弃 d1");
    expect(await queue.run(["drop", "zz"], { client: dead, out: o.sink })).toBe(0);
    expect(o.lines.join("\n")).toContain("没有 id=zz");
    expect(await queue.run(["clear"], { client: dead, out: o.sink })).toBe(0);
    expect(readQueue(qfile())).toHaveLength(0);
    expect(await queue.run(["nonsense"], { client: dead, out: o.sink })).toBe(2);
  });

  it("call 成功时顺手补发离线队列", async () => {
    await start();
    enqueue(qfile(), item("e1", "milestone"));
    const e = out();
    expect(await call.run(["ping", "{}"], { client: httpClient(cfg(`http://127.0.0.1:${port}`)), out: e.sink, err: e.sink, config: cfg(`http://127.0.0.1:${port}`) })).toBe(0);
    expect(e.lines.join("\n")).toContain("补发");
    expect(received).toContain("milestone");
    expect(readQueue(qfile())).toHaveLength(0);
  });
});
