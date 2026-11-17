import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * gix#10006 审核意见 972c27b9：装机写 Codex 配置不能覆盖用户的 config.toml。
 * 只在临时 HOME / CODEX_HOME / GIX3_HOME 里跑 gix3.sh codex install|uninstall（不碰 ~/.codex、~/.gix3）。
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url)); // gix3/

const sh = (home: string, ...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      "bash",
      [path.join(ROOT, "deploy/gix3.sh"), ...args],
      {
        timeout: 30000,
        env: { PATH: process.env.PATH ?? "", HOME: home, GIX3_HOME: path.join(home, ".gix3"), CODEX_HOME: path.join(home, ".codex"), GIX3_NODE: process.execPath, GIX3_PORT: "7399" },
      },
      (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
    );
  });

/** 和本机出事时同形的配置：多段、带用户自己的 gix3.tools.* 段、多行数组和多行字符串 */
const ORIG = `model = "gpt-5.5"
notify = [
  "say",
  "done",
]

[mcp_servers.other]
command = "npx"
args = ["-y", "other-mcp"]

# 用户手写的 gix3 配置
[mcp_servers.gix3]
url = "http://127.0.0.1:7331/old"
startup_timeout_sec = 30

[mcp_servers.gix3.tools.task_get]
approval_mode = "approve"

[profiles.review]
instructions = """
多行说明
[不是表头]
"""
`;

function setup() {
  const home = mkdtempSync(path.join(tmpdir(), "gix3-codex-"));
  mkdirSync(path.join(home, ".gix3"), { recursive: true });
  writeFileSync(path.join(home, ".gix3/token"), "tok-test\n");
  const cfg = path.join(home, ".codex/config.toml");
  mkdirSync(path.dirname(cfg), { recursive: true });
  return { home, cfg };
}
const backups = (home: string) => (existsSync(path.join(home, ".gix3/backup")) ? readdirSync(path.join(home, ".gix3/backup")).filter((f) => f.startsWith("codex-config-")) : []);

describe("装机：Codex config.toml 只增改 gix3 需要的键", () => {
  it("多段配置：先备份，只改 url / bearer_token_env_var，加审核写入授权；别的段和用户的 gix3 键原样保留；重复执行不再改", async () => {
    const { home, cfg } = setup();
    writeFileSync(cfg, ORIG);
    const r = await sh(home, "codex", "install");
    expect(r.code, r.out).toBe(0);
    const s = readFileSync(cfg, "utf8");
    // 别的段原样
    for (const keep of ['model = "gpt-5.5"', '  "say",', "[mcp_servers.other]", 'args = ["-y", "other-mcp"]', "[profiles.review]", "[不是表头]", "# 用户手写的 gix3 配置"]) expect(s).toContain(keep);
    // gix3 段：改 url、加令牌变量、保留用户的键与用户的 tools 段
    expect(s).toContain('[mcp_servers.gix3]\nurl = "http://127.0.0.1:7399/mcp"\nstartup_timeout_sec = 30\nbearer_token_env_var = "GIX3_TOKEN"');
    expect(s).not.toContain("/old");
    expect(s).toContain('[mcp_servers.gix3.tools.task_get]\napproval_mode = "approve"');
    expect(s).toContain('[mcp_servers.gix3.tools.review_finding_add]\napproval_mode = "approve"');
    expect(s).toContain('[mcp_servers.gix3.tools.review_done]\napproval_mode = "approve"');
    expect(s.match(/^\[mcp_servers\.gix3\]$/gm)).toHaveLength(1);
    // 备份 = 原文
    const b = backups(home);
    expect(b).toHaveLength(1);
    expect(readFileSync(path.join(home, ".gix3/backup", b[0]!), "utf8")).toBe(ORIG);
    // 包装命令
    const wrap = path.join(home, ".gix3/bin/gix3-codex");
    expect(statSync(wrap).mode & 0o111).toBeTruthy();
    expect(readFileSync(wrap, "utf8")).toContain(path.join(home, ".gix3/token"));
    // 幂等：第二次不改、不再备份
    const again = await sh(home, "codex", "install");
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain("没改");
    expect(readFileSync(cfg, "utf8")).toBe(s);
    expect(backups(home)).toHaveLength(1);
  });

  it("没有配置文件 → 新建只含 gix3 段；uninstall 删 gix3 段、别的段不动、先备份", async () => {
    const { home, cfg } = setup();
    expect((await sh(home, "codex", "install")).code).toBe(0);
    expect(readFileSync(cfg, "utf8")).toBe('[mcp_servers.gix3]\nurl = "http://127.0.0.1:7399/mcp"\nbearer_token_env_var = "GIX3_TOKEN"\n\n[mcp_servers.gix3.tools.review_finding_add]\napproval_mode = "approve"\n\n[mcp_servers.gix3.tools.review_done]\napproval_mode = "approve"\n');

    writeFileSync(cfg, ORIG);
    const r = await sh(home, "codex", "uninstall");
    expect(r.code, r.out).toBe(0);
    const s = readFileSync(cfg, "utf8");
    expect(s).not.toContain("mcp_servers.gix3");
    expect(s).toContain("[mcp_servers.other]");
    expect(s).toContain("[profiles.review]");
    expect(s).toContain("[不是表头]");
    expect(backups(home).length).toBeGreaterThanOrEqual(1);
    expect(existsSync(path.join(home, ".gix3/bin/gix3-codex"))).toBe(false);
  });

  it("带引号的表头 [mcp_servers.\"gix3\"] 认作同一张表、不重复写；没动的段逐字保留（多行字符串里的连续空行不被压缩）", async () => {
    const { home, cfg } = setup();
    const orig = `[profiles.a]\ninstructions = """\n第一段\n\n\n\n第二段\n"""\n\n\n[mcp_servers."gix3"]\nurl = "http://old"\n\n[mcp_servers.'gix3'.tools.task_get]\napproval_mode = "approve"\n[tail]\nx = 1\n`;
    writeFileSync(cfg, orig);
    const r = await sh(home, "codex", "install");
    expect(r.code, r.out).toBe(0);
    const s = readFileSync(cfg, "utf8");
    expect(s.startsWith(`[profiles.a]\ninstructions = """\n第一段\n\n\n\n第二段\n"""\n\n\n`)).toBe(true);
    expect(s.match(/^\[mcp_servers\.("gix3"|gix3)\]$/gm)).toEqual(['[mcp_servers."gix3"]']);
    expect(s).toContain('[mcp_servers."gix3"]\nurl = "http://127.0.0.1:7399/mcp"\nbearer_token_env_var = "GIX3_TOKEN"');
    expect(s).toContain(`[mcp_servers.'gix3'.tools.task_get]\napproval_mode = "approve"\n\n[mcp_servers.gix3.tools.review_finding_add]\napproval_mode = "approve"\n\n[mcp_servers.gix3.tools.review_done]\napproval_mode = "approve"\n\n[tail]\nx = 1\n`);
    expect((await sh(home, "codex", "install")).out).toContain("没改");
  });

  it("认不出的文件（多行字符串没闭合）→ 不改、install 报错退出，不退回整文件覆盖", async () => {
    const { home, cfg } = setup();
    const broken = 'model = "x"\n[profiles.a]\ninstructions = """\n没闭合\n';
    writeFileSync(cfg, broken);
    const r = await sh(home, "codex", "install");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("没改");
    expect(readFileSync(cfg, "utf8")).toBe(broken);
    expect(backups(home)).toHaveLength(0);
  });
});
