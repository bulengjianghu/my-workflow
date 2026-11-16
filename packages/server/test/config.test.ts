import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { homedir } from "node:os";
import { cliEnvOf, loadConfig } from "../src/config.ts";

const tmpHome = () => mkdtempSync(path.join(tmpdir(), "gix3-home-"));

describe("loadConfig（GIX3_HOME 指向临时目录，不碰 ~/.gix3）", () => {
  it("没有 config.yaml 用默认：端口 7331", () => {
    const home = tmpHome();
    const c = loadConfig({ GIX3_HOME: home });
    expect(c).toMatchObject({ port: 7331, host: "127.0.0.1", publicUrl: "http://127.0.0.1:7331", token: "", home });
  });

  it("读 config.yaml，环境变量覆盖端口", () => {
    const home = tmpHome();
    writeFileSync(path.join(home, "config.yaml"), "port: 7400\ntoken: abc\ngitlab:\n  host: gl.example\n");
    const c = loadConfig({ GIX3_HOME: home, GIX3_PORT: "7401" });
    expect(c).toMatchObject({ port: 7401, token: "abc", gitlab: { host: "gl.example" } });
  });

  it("ensureToken 生成 0600 令牌文件，再读复用", () => {
    const home = tmpHome();
    const a = loadConfig({ GIX3_HOME: home }, { ensureToken: true });
    expect(a.token).toMatch(/^gix3_/);
    const f = path.join(home, "token");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readFileSync(f, "utf8").trim()).toBe(a.token);
    expect(loadConfig({ GIX3_HOME: home }).token).toBe(a.token);
  });
});

describe("cliEnvOf（F3-D4：非默认实例时 next.command 带实例环境）", () => {
  it("默认 ~/.gix3 + 7331 → 不加；换目录或端口 → 带 GIX3_HOME / GIX3_URL", () => {
    expect(cliEnvOf({ home: path.join(homedir(), ".gix3"), port: 7331 })).toBeUndefined();
    expect(cliEnvOf({ home: "/tmp/walk-home", port: 7339 })).toBe("GIX3_HOME=/tmp/walk-home GIX3_URL=http://127.0.0.1:7339");
    expect(cliEnvOf({ home: path.join(homedir(), ".gix3"), port: 7400 })).toBe("GIX3_URL=http://127.0.0.1:7400");
    expect(cliEnvOf({ home: "/tmp/a b", port: 7331 })).toBe("GIX3_HOME='/tmp/a b'");
  });
});
