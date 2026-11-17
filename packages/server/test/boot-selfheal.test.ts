import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installExitReasonLog, waitForDb } from "../src/boot.ts";
import { createTestDb, TEST_DATABASE_URL, type TestDb } from "@gix3/core/testing";

describe("waitForDb：启动先等数据库就绪（L5）", () => {
  it("数据库就绪：一次成功，不打等待日志", async () => {
    const t = await createTestDb("boot_ok");
    try {
      const logs: string[] = [];
      await waitForDb({ connectionString: TEST_DATABASE_URL, attempts: 3, intervalMs: 10, log: (m) => logs.push(m) });
      expect(logs).toEqual([]);
    } finally {
      await t.cleanup();
    }
  });

  it("数据库未就绪：按次数重试并每次留日志，超上限带原因退出", async () => {
    const logs: string[] = [];
    await expect(
      waitForDb({ connectionString: "postgres://gix3_app:bad@127.0.0.1:1/nothing", attempts: 3, intervalMs: 10, connectTimeoutMs: 200, log: (m) => logs.push(m) }),
    ).rejects.toThrow(/数据库一直未就绪/);
    expect(logs).toHaveLength(3);
    expect(logs.every((m) => m.includes("数据库还没就绪"))).toBe(true);
  });
});

describe("installExitReasonLog：退出必留原因（L5）", () => {
  let uninstall: (() => void) | null = null;
  let logs: Array<{ level: number; msg: string }> = [];
  let exits: number[] = [];

  beforeEach(() => {
    logs = [];
    exits = [];
    uninstall = installExitReasonLog(
      (level, msg) => logs.push({ level, msg }),
      { exit: (code) => exits.push(code) },
    );
  });

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    vi.restoreAllMocks();
  });

  it("未捕获异常：写 error 日志后以非 0 退出", () => {
    process.emit("uncaughtException", new Error("boom-x"));
    expect(logs.some((l) => l.level === 50 && l.msg.includes("未捕获异常") && l.msg.includes("boom-x"))).toBe(true);
    expect(exits).toEqual([1]);
  });

  it("未处理的 rejection：写 error 日志后以非 0 退出", () => {
    process.emit("unhandledRejection", new Error("rej-y"), Promise.resolve());
    expect(logs.some((l) => l.level === 50 && l.msg.includes("未处理的 rejection") && l.msg.includes("rej-y"))).toBe(true);
    expect(exits).toEqual([1]);
  });

  it("SIGTERM / SIGINT：写「收到信号」，不在此退出（关闭流程归入口）", () => {
    process.emit("SIGTERM");
    process.emit("SIGINT");
    expect(logs.some((l) => l.level === 30 && l.msg.includes("收到 SIGTERM"))).toBe(true);
    expect(logs.some((l) => l.level === 30 && l.msg.includes("收到 SIGINT"))).toBe(true);
    expect(exits).toEqual([]);
  });

  it("进程退出时补一条「进程退出 code=N」（同步直写 stdout）", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.emit("exit", 0);
    const line = String(spy.mock.calls.map((c) => c[0]).join("\n"));
    expect(line).toContain("进程退出 code=0");
  });
});
