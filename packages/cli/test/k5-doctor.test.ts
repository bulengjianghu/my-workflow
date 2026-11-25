import { describe, expect, it } from "vitest";
import type { Envelope, ToolClient } from "../src/client.ts";
import { makeDoctor, type DoctorProbes } from "../src/commands/doctor.ts";

/** K5：doctor 新增「执行记录钩子」「能力目录」两项，技能按仓库版本（4.0.0）核对。 */
const TOKEN = "gix3_tok";
const MCP_OUT = `gix3:\n  Status: ✔ Connected\n  URL: http://127.0.0.1:7331/mcp\n  Headers:\n    Authorization: Bearer ${TOKEN}\n`;
const HOOK = '"/n/node" "/home/.gix3/app/deploy/hooks/gix3-trail.mjs"';
const SETTINGS = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: HOOK, timeout: 10 }] }], SessionEnd: [{ hooks: [{ type: "command", command: HOOK, timeout: 10 }] }] } });
const SKILL = (v: string) => `---\nname: gix-claim\nversion: ${v}\n---\n`;

function probes(files: Record<string, string>, env: NodeJS.ProcessEnv = {}): DoctorProbes {
  return {
    config: () => ({ baseUrl: "http://127.0.0.1:7331", token: TOKEN, actor: "human:t" }),
    get: async (url) => (url.endsWith("/healthz") ? { status: 200, body: JSON.stringify({ ok: true, data: { schemaVersion: "0601", tools: 70 } }) } : { status: 200, body: "" }),
    mcpGet: async () => MCP_OUT,
    exists: (p) => p in files,
    executable: () => true,
    readText: (p) => files[p] ?? null,
    listDirs: (p) => (p === "/repo/skills" ? ["gix-claim"] : []),
    listFiles: (p) => (p === "/repo/packages/core/migrations" ? ["0501_k2.sql", "0601_k3.sql"] : []),
    env: { CLAUDE_SKILLS_DIR: "/home/.claude/skills", GIX3_HOME: "/home/.gix3", CLAUDE_SETTINGS: "/home/.claude/settings.json", ...env },
    repoRoot: "/repo",
  };
}
function client(caps: Record<string, Envelope>): ToolClient {
  return {
    call: async (name: string, args?: Record<string, unknown>) => {
      if (name === "project_list") return { ok: true, data: { projects: [{ key: "media-platform", local_repo_path: "/r/mp" }] } };
      if (name === "adapters_selftest") return { ok: true, data: { ok: true, adapters: [{ adapter: "junit 解析", ok: true, detail: "样例产物按预期解析 / 判定" }, { adapter: "TAP 解析", ok: true, detail: "样例产物按预期解析 / 判定" }] } };
      if (name === "capabilities") return caps[String(args?.project)] ?? { ok: true, data: { capabilities: [] } };
      return { ok: true, data: { pong: true } };
    },
  } as ToolClient;
}
async function run(p: DoctorProbes, c: ToolClient) {
  const lines: string[] = [];
  const code = await makeDoctor(() => p).run([], { client: c, out: (l) => lines.push(l) });
  return { code, out: lines.join("\n") };
}
const BASE = { "/repo/skills/gix-claim/SKILL.md": SKILL("4.0.0"), "/home/.claude/skills/gix-claim/SKILL.md": SKILL("4.0.0") };
const MP_CAPS: Envelope = { ok: true, data: { capabilities: ["ci", "remote", "local-smoke", "human"].map((name) => ({ name, guide: { error: null } })) } };

describe("K5 doctor：技能 4.0.0、执行记录钩子、能力目录", () => {
  it("全装好：全绿", async () => {
    const r = await run(probes({ ...BASE, "/home/.claude/settings.json": SETTINGS, "/home/.gix3/app/deploy/hooks/gix3-trail.mjs": "" }), client({ "media-platform": MP_CAPS }));
    expect(r.code).toBe(0);
    expect(r.out).toContain("✓ 技能：1 个与仓库一致");
    expect(r.out).toContain("✓ 执行记录钩子：Stop / SessionEnd 已装（/home/.gix3/app/deploy/hooks/gix3-trail.mjs）");
    expect(r.out).toContain("✓ 能力目录：media-platform ci / remote / local-smoke / human");
    expect(r.out).toContain("全部正常");
  });

  it("旧技能 3.x、钩子没装、能力没登记：技能 ✕，其余 !", async () => {
    const r = await run(probes({ ...BASE, "/home/.claude/skills/gix-claim/SKILL.md": SKILL("3.0.4"), "/home/.claude/settings.json": JSON.stringify({ hooks: { Stop: [] } }) }), client({}));
    expect(r.code).toBe(1);
    expect(r.out).toContain("✕ 技能：与仓库不一致：gix-claim（仓库 4.0.0，已装 3.0.4）");
    expect(r.out).toContain("! 执行记录钩子：/home/.claude/settings.json 的 Stop / SessionEnd 没有 GIX 钩子");
    expect(r.out).toMatch(/! 能力目录：media-platform 没登记能力[\s\S]*--cap-dir/);
  });

  it("钩子脚本不存在、指南读不到、设置文件缺失或跳过", async () => {
    const broken: Envelope = { ok: true, data: { capabilities: [{ name: "remote", guide: { error: "ENOENT" } }] } };
    let r = await run(probes({ ...BASE, "/home/.claude/settings.json": SETTINGS }), client({ "media-platform": broken }));
    expect(r.out).toContain("! 执行记录钩子：钩子指向的 /home/.gix3/app/deploy/hooks/gix3-trail.mjs 不存在");
    expect(r.out).toContain("! 能力目录：media-platform remote；media-platform/remote 指南读不到（ENOENT）");
    r = await run(probes(BASE), client({ "media-platform": MP_CAPS }));
    expect(r.out).toContain("! 执行记录钩子：没有 /home/.claude/settings.json");
    r = await run(probes(BASE, { GIX3_SKIP_HOOKS: "1" }), client({ "media-platform": MP_CAPS }));
    expect(r.out).toContain("! 执行记录钩子：GIX3_SKIP_HOOKS=1，没查");
  });
});

describe("瘦身 S2（L-65）：doctor 逐文件核对技能，Codex 那份也查", () => {
  const files = (extra: Record<string, string>) => ({ ...BASE, "/repo/skills/gix-claim/start.md": "新", "/home/.claude/skills/gix-claim/start.md": "新", "/home/.claude/settings.json": SETTINGS, "/home/.gix3/app/deploy/hooks/gix3-trail.mjs": "", ...extra });
  const withDirs = (f: Record<string, string>, env: NodeJS.ProcessEnv = {}) => {
    const p = probes(f, env);
    return { ...p, listFiles: (d: string) => (d === "/repo/skills/gix-claim" ? ["SKILL.md", "start.md"] : p.listFiles(d)) };
  };
  it("版本一样、内容不一样：技能 ✕", async () => {
    const r = await run(withDirs(files({ "/home/.claude/skills/gix-claim/start.md": "旧" })), client({ "media-platform": MP_CAPS }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("✕ 技能：版本一致但内容不一致：gix-claim/start.md");
  });
  it("装了 Codex：那份也逐文件比；一致 ✓，旧了 ✕", async () => {
    const codex = { "/home/.codex": "", "/home/.codex/skills/gix-claim": "", "/home/.codex/skills/gix-claim/SKILL.md": SKILL("4.0.0"), "/home/.codex/skills/gix-claim/start.md": "新" };
    const ok = await run(withDirs(files(codex), { CODEX_HOME: "/home/.codex" }), client({ "media-platform": MP_CAPS }));
    expect(ok.out).toContain("✓ 技能（Codex）：1 个与仓库一致（/home/.codex/skills）");
    const old = await run(withDirs(files({ ...codex, "/home/.codex/skills/gix-claim/start.md": "旧" }), { CODEX_HOME: "/home/.codex" }), client({ "media-platform": MP_CAPS }));
    expect(old.code).toBe(1);
    expect(old.out).toContain("✕ 技能（Codex）：与仓库不一致：gix-claim/start.md");
    const skip = await run(withDirs(files(codex), { CODEX_HOME: "/home/.codex", GIX3_SKIP_CODEX: "1" }), client({ "media-platform": MP_CAPS }));
    expect(skip.out).not.toContain("技能（Codex）");
  });
});
