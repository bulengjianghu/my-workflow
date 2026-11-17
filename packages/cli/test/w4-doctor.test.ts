import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { makeDoctor, versionOf, type DoctorProbes } from "../src/commands/doctor.ts";

const TOKEN = "gix3_tok";
const MCP_OUT = `gix3:\n  Scope: User config\n  Status: ✔ Connected\n  Type: http\n  URL: http://127.0.0.1:7331/mcp\n  Headers:\n    Authorization: Bearer ${TOKEN}\n`;

function probes(over: Partial<DoctorProbes> & { files?: Record<string, string>; gitlab?: number; health?: number } = {}): DoctorProbes {
  const files: Record<string, string> = {
    "/repo/skills/gix-lead/SKILL.md": "---\nname: gix-lead\nversion: 3.0.0\n---\n",
    "/home/.claude/skills/gix-lead/SKILL.md": "---\nname: gix-lead\nversion: 3.0.0\n---\n",
    ...over.files,
  };
  return {
    config: () => ({ baseUrl: "http://127.0.0.1:7331", token: TOKEN, actor: "human:t" }),
    async get(url) {
      if (url.endsWith("/healthz")) return over.health === 0 ? { status: 0, body: "", error: "ECONNREFUSED" } : { status: 200, body: JSON.stringify({ ok: true, data: { schemaVersion: "0101", tools: 40 } }) };
      return { status: over.gitlab ?? 200, body: "" };
    },
    mcpGet: async () => MCP_OUT,
    exists: (p) => p in files,
    executable: (p) => p.endsWith("mediactl"),
    readText: (p) => files[p] ?? null,
    listDirs: (p) => (p === "/repo/skills" ? ["gix-lead"] : []),
    listFiles: (p) => (p === "/repo/packages/core/migrations" ? ["0001_init.sql", "0101_w1_task_mainline.sql"] : []),
    env: { CLAUDE_SKILLS_DIR: "/home/.claude/skills", GIX3_HOME: "/home/.gix3" },
    repoRoot: "/repo",
    ...over,
  };
}
const PROJECTS: Envelope = { ok: true, data: { projects: [{ key: "h5player", local_repo_path: "/repo/h5player" }] } };
const SELFTEST_OK: Envelope = { ok: true, data: { ok: true, adapters: [{ adapter: "junit 解析", ok: true, detail: "样例产物按预期解析 / 判定" }, { adapter: "TAP 解析", ok: true, detail: "样例产物按预期解析 / 判定" }] } };
const client = (env: Envelope): ToolClient => ({
  call: async (name: string) => {
    if (name === "adapters_selftest") return SELFTEST_OK;
    return name === "project_list" && env.ok ? PROJECTS : env;
  },
});
async function doctor(p: DoctorProbes, ping: Envelope = { ok: true, data: { pong: true } }) {
  const lines: string[] = [];
  const code = await makeDoctor(() => p).run([], { client: client(ping), out: (l) => lines.push(l) });
  return { code, out: lines.join("\n") };
}

describe("gix3 doctor", () => {
  it("全部正常", async () => {
    const r = await doctor(probes());
    expect(r.code).toBe(0);
    expect(r.out).toContain("✓ 服务：http://127.0.0.1:7331 在跑，40 个工具");
    expect(r.out).toContain("✓ 令牌");
    expect(r.out).toContain("✓ 项目：h5player");
    expect(r.out).toContain("✓ 库版本：迁移到 0101（仓库最新 0101）");
    expect(r.out).toContain("✓ MCP：gix3 → http://127.0.0.1:7331/mcp（已连上）");
    expect(r.out).toContain("✓ 技能：1 个与仓库一致");
    expect(r.out).toContain("✓ GitLab");
    expect(r.out).toContain("全部正常");
    expect(r.out).not.toContain(TOKEN);
  });

  it("服务不通、技能旧、GitLab 403、旧 gix-signal / gix-merge 还在", async () => {
    const r = await doctor(
      probes({
        health: 0,
        gitlab: 403,
        files: { "/home/.claude/skills/gix-lead/SKILL.md": "---\nname: gix-lead\nversion: 2.0.0\n---\n", "/home/.claude/skills/gix-signal": "", "/home/.claude/skills/gix-merge": "" },
      }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("✕ 服务");
    expect(r.out).toContain("✕ 技能：与仓库不一致：gix-lead（仓库 3.0.0，已装 2.0.0）");
    expect(r.out).toContain("! 旧技能：gix-signal 还在");
    expect(r.out).toContain("! 旧技能：gix-merge 还在");
    expect(r.out).toMatch(/✕ GitLab：gitlab\.iptco\.me 返回 403[\s\S]*切到公司内网/);
  });

  it("令牌错、MCP 令牌不一致、库落后", async () => {
    const p = probes({ mcpGet: async () => MCP_OUT.replace(TOKEN, "other"), listFiles: () => ["0001_init.sql", "0101_x.sql", "0301_w3.sql"] });
    const r = await doctor(p, { ok: false, code: "unauthorized", message: "缺少或错误的令牌", hint: "" });
    expect(r.out).toContain("✕ 令牌：ping 失败：unauthorized");
    expect(r.out).toContain("✕ MCP：gix3 带的令牌和服务的不一致");
    expect(r.out).toContain("✕ 库版本：库 0101，仓库最新迁移 0301");
    expect(r.out).not.toContain("other");
  });

  it("MCP 没注册", async () => {
    const r = await doctor(probes({ mcpGet: async () => null }));
    expect(r.out).toContain("✕ MCP：claude 里没有 MCP 服务 gix3");
  });

  it("versionOf 只读 frontmatter", () => {
    expect(versionOf("---\nname: a\nversion: 3.1.0\n---\nversion: 9")).toBe("3.1.0");
    expect(versionOf("no frontmatter")).toBeNull();
  });
});
