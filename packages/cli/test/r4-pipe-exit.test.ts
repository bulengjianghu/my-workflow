import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 第二轮 R4（L-91）：`gix3 call` 输出走管道时不截断。子进程照 bin.ts 的写法：console.log 一大块 JSON 后退出，
 * 父进程从管道读全；对照组直接 process.exit，同样的输出会被截断（证明这条测试抓得到原来的缺陷）。
 */
const EXIT = path.resolve(import.meta.dirname, "../src/exit.ts");
const N = 400_000;

function runChild(body: string): Promise<{ out: string; code: number | null }> {
  const dir = mkdtempSync(path.join(tmpdir(), "gix3-pipe-"));
  const f = path.join(dir, "child.ts");
  writeFileSync(f, `import { exitAfterFlush } from ${JSON.stringify(EXIT)};\nconst big = JSON.stringify({ ok: true, data: "x".repeat(${N}) });\nconsole.log(big);\n${body}\n`);
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [f], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    // 读得慢一点，让子进程的写缓冲积起来（原来的缺陷就在这里丢尾巴）
    p.stdout.on("data", (b: Buffer) => {
      out += b.toString();
      p.stdout.pause();
      setTimeout(() => p.stdout.resume(), 2);
    });
    p.on("close", (code) => resolve({ out, code }));
  });
}

describe("gix3 输出走管道", () => {
  it("等写完再退出：管道里读到完整的 JSON，退出码照传", async () => {
    const r = await runChild("await exitAfterFlush(3);");
    expect(r.code).toBe(3);
    expect(r.out.length).toBe(N + 22); // {"ok":true,"data":"…"} 加换行
    expect(JSON.parse(r.out).data.length).toBe(N);
  }, 30_000);

  it("对照：直接 process.exit 会截断（原来的写法）", async () => {
    const r = await runChild("process.exit(0);");
    expect(r.out.length).toBeLessThan(N);
  }, 30_000);
});
