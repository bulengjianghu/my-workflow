import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { makeDoctor, versionOf, type DoctorProbes } from "../src/commands/doctor.ts";

const TOKEN = "gix3_tok";
const MCP_OUT = `gix3:\n  Scope: User config\n  Status: ✔ Connected\n  Type: http\n  URL: http://127.0.0.1:7331/mcp\n  Headers:\n    Authorization: Bearer ${TOKEN}\n`;

/** 探测时实际发出去的请求（healthz 除外），用来看探了哪个托管端、带没带令牌 */
const seen: Array<{ url: string; auth: string | null }> = [];
const net = () => seen.filter((s) => !s.url.endsWith("/healthz"));

function probes(over: Partial<DoctorProbes> & { files?: Record<string, string>; gitlab?: number; github?: number; health?: number } = {}): DoctorProbes {
  seen.length = 0;
  const files: Record<string, string> = {
    "/repo/skills/gix-lead/SKILL.md": "---\nname: gix-lead\nversion: 3.0.0\n---\n",
    "/home/.claude/skills/gix-lead/SKILL.md": "---\nname: gix-lead\nversion: 3.0.0\n---\n",
    ...over.files,
  };
  return {
    config: () => ({ baseUrl: "http://127.0.0.1:7331", token: TOKEN, actor: "human:t" }),
    async get(url, _timeout, headers) {
      if (url.endsWith("/healthz")) return over.health === 0 ? { status: 0, body: "", error: "ECONNREFUSED" } : { status: 200, body: JSON.stringify({ ok: true, data: { schemaVersion: "0101", tools: 40 } }) };
      seen.push({ url, auth: headers?.authorization ?? null });
      return { status: url.includes("github") ? (over.github ?? 200) : (over.gitlab ?? 200), body: "" };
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
const GH: Envelope = { ok: true, data: { projects: [{ key: "archdeck", gitlab_path: "bulengjianghu/archdeck", forge: "github", local_repo_path: "/repo/archdeck" }] } };
const LOCAL: Envelope = { ok: true, data: { projects: [{ key: "gix", forge: "local", local_repo_path: "/repo/gix" }] } };
const WITH_TOKEN = "github:\n  token: ghp_secret\n";
const SELFTEST_OK: Envelope = { ok: true, data: { ok: true, adapters: [{ adapter: "junit 解析", ok: true, detail: "样例产物按预期解析 / 判定" }, { adapter: "TAP 解析", ok: true, detail: "样例产物按预期解析 / 判定" }] } };
const client = (env: Envelope, projects: Envelope = PROJECTS): ToolClient => ({
  call: async (name: string) => {
    if (name === "adapters_selftest") return SELFTEST_OK;
    return name === "project_list" && env.ok ? projects : env;
  },
});
async function doctor(p: DoctorProbes, ping: Envelope = { ok: true, data: { pong: true } }, projects: Envelope = PROJECTS) {
  const lines: string[] = [];
  const code = await makeDoctor(() => p).run([], { client: client(ping, projects), out: (l) => lines.push(l) });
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

  it("GitHub 托管（GH-D1）：登记了 GitHub 项目就只探 GitHub；令牌有效，令牌不出现在输出里", async () => {
    const r = await doctor(probes({ files: { "/home/.gix3/config.yaml": WITH_TOKEN } }), undefined, GH);
    expect(r.code).toBe(0);
    expect(r.out).toContain("✓ 项目：archdeck（GitHub 托管）");
    expect(r.out).toContain("✓ GitHub：github.com 可达，令牌（config.yaml）对 bulengjianghu/archdeck 有效");
    expect(r.out).not.toMatch(/[✓!✕] GitLab/);
    expect(r.out).not.toContain("ghp_secret");
    expect(net()).toEqual([{ url: "https://api.github.com/repos/bulengjianghu/archdeck", auth: "Bearer ghp_secret" }]);
  });

  it("没配 GitHub 令牌：地址通也算提醒（只能读公开仓库）；tokenFile、gh 的登录态都算有令牌", async () => {
    const none = await doctor(probes(), undefined, GH);
    expect(none.code).toBe(0);
    expect(none.out).toMatch(/! GitHub：github\.com 可达，但没配 GitHub 令牌/);
    expect(net()).toEqual([{ url: "https://api.github.com/", auth: null }]);
    const viaFile = await doctor(probes({ files: { "/home/.gix3/config.yaml": `github:\n  tokenFile: ${homedir()}/.gix3/github.token\n`, [`${homedir()}/.gix3/github.token`]: "ghp_from_file\n" } }), undefined, GH);
    expect(viaFile.out).toContain("✓ GitHub：github.com 可达，令牌（tokenFile）对 bulengjianghu/archdeck 有效");
    expect(viaFile.out).not.toContain("ghp_from_file");
    const viaGh = await doctor(probes({ ghAuthToken: async () => "ghp_from_gh\n" }), undefined, GH);
    expect(viaGh.out).toContain("✓ GitHub：github.com 可达，令牌（gh 的登录态）对 bulengjianghu/archdeck 有效");
  });

  it("GitHub 令牌无效 → ✕；令牌看不到仓库、地址不通 → 各自的说法", async () => {
    const bad = await doctor(probes({ files: { "/home/.gix3/config.yaml": WITH_TOKEN }, github: 401 }), undefined, GH);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("✕ GitHub：github.com 可达，但令牌（config.yaml）无效或过期");
    const nope = await doctor(probes({ files: { "/home/.gix3/config.yaml": WITH_TOKEN }, github: 404 }), undefined, GH);
    expect(nope.code).toBe(0);
    expect(nope.out).toContain("! GitHub：github.com 可达，但令牌看不到 bulengjianghu/archdeck");
    const down = await doctor(probes({ github: 0 }), undefined, GH);
    expect(down.code).toBe(1);
    expect(down.out).toMatch(/✕ GitHub：github\.com 不可达（HTTP 0）/);
  });

  it("只登记了本地托管项目：不探 GitLab / GitHub；GitLab 和 GitHub 都有就都探；GitHub 项目缺本机仓库的说法不同", async () => {
    const only = await doctor(probes(), undefined, LOCAL);
    expect(only.code).toBe(0);
    expect(only.out).toContain("✓ 项目：gix（本地托管）");
    expect(only.out).toContain("✓ 托管端：只登记了本地托管项目，不用连 GitLab / GitHub");
    expect(net()).toEqual([]);
    const both: Envelope = { ok: true, data: { projects: [{ key: "h5player", local_repo_path: "/r/h5" }, { key: "archdeck", gitlab_path: "o/archdeck", forge: "github", local_repo_path: null }] } };
    const r = await doctor(probes(), undefined, both);
    expect(r.out).toContain("! 项目：h5player、archdeck（GitHub 托管）；archdeck 没给本机仓库路径（执行机替跑、交叉审核用不上）");
    expect(r.out).toContain("✓ GitLab");
    expect(r.out).toMatch(/! GitHub：github\.com 可达，但没配 GitHub 令牌/);
    expect(net().map((s) => s.url)).toEqual(["https://gitlab.iptco.me/api/v4/version", "https://api.github.com/"]);
  });

  it("项目全归档了：没有未归档的项目，提示恢复或新登记", async () => {
    const r = await doctor(probes(), undefined, { ok: true, data: { projects: [], archived: 2 } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("✕ 项目：没有未归档的项目（2 个已归档）");
    expect(r.out).toContain("gix3 project unarchive <key>");
    expect(net()).toEqual([]);
  });

  it("versionOf 只读 frontmatter", () => {
    expect(versionOf("---\nname: a\nversion: 3.1.0\n---\nversion: 9")).toBe("3.1.0");
    expect(versionOf("no frontmatter")).toBeNull();
  });
});
