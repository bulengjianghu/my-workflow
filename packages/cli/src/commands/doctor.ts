import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { loadClientConfig, type ClientConfig } from "../client.ts";
import type { Command, CommandEnv } from "./types.ts";

/**
 * gix3 doctor：装机诊断。逐项打印 ✓ / ! / ✕ 与「怎么办」；有 ✕ 时退出码 1。
 * 查：服务在不在、令牌、项目、库版本（对仓库迁移）、MCP 是否注册且地址 / 令牌一致、技能版本与仓库一致（K5 起 4.0.0）、执行记录钩子、能力目录、托管端可达性（按登记的项目探 GitLab / GitHub，GH-D1）、mediactl。
 * 外部探测都经 DoctorProbes，测试注入假的。
 */

export interface DoctorProbes {
  config(): ClientConfig;
  /** GET <url>，返回状态码与正文；网络错返回 { status: 0, error }；headers 用来带 GitHub 令牌 */
  get(url: string, timeoutMs: number, headers?: Record<string, string>): Promise<{ status: number; body: string; error?: string }>;
  /** `claude mcp get <name>` 的输出；没装 claude / 没注册返回 null */
  mcpGet(name: string): Promise<string | null>;
  /** `gh auth token` 的输出（服务端没配令牌时的兜底，和 GitHubHttp 一致）；没装 / 没登录返回 null */
  ghAuthToken?(): Promise<string | null>;
  exists(p: string): boolean;
  executable(p: string): boolean;
  readText(p: string): string | null;
  listDirs(p: string): string[];
  listFiles(p: string): string[];
  env: NodeJS.ProcessEnv;
  /** gix3 仓库根（含 skills/、packages/core/migrations/） */
  repoRoot: string;
}

type Level = "ok" | "warn" | "fail";
interface Item {
  level: Level;
  name: string;
  detail: string;
  fix?: string;
}

const MARK: Record<Level, string> = { ok: "✓", warn: "!", fail: "✕" };
const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(homedir(), p.slice(1)) : p);

export function versionOf(skillMd: string | null): string | null {
  if (!skillMd) return null;
  const m = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  const v = m ? /^version:\s*(\S+)/m.exec(m[1]!) : null;
  return v ? v[1]! : null;
}

/** 一个技能目录和仓库那份逐文件比（含子目录；不算装机脚本放的标记文件），返回不一致的相对路径 */
function skillDrift(p: DoctorProbes, repo: string, inst: string, rel = ""): string[] {
  const out: string[] = [];
  const subdirs = new Set(p.listDirs(repo));
  for (const f of p.listFiles(repo)) {
    if (f === ".gix3-installed" || subdirs.has(f)) continue;
    if (p.readText(path.join(repo, f)) !== p.readText(path.join(inst, f))) out.push(rel + f);
  }
  for (const d of subdirs) out.push(...skillDrift(p, path.join(repo, d), path.join(inst, d), `${rel}${d}/`));
  return out;
}

/** ~/.gix3/config.yaml 里托管端的配置：GitLab 的地址、GitHub 的地址与令牌（和 server/src/config.ts 的 github 段一致） */
type ForgeCfg = { gitlab?: { host?: string }; github?: { host?: string; token?: string; tokenFile?: string } };
function forgeCfg(p: DoctorProbes): ForgeCfg {
  const home = expandHome(p.env.GIX3_HOME ?? "~/.gix3");
  const raw = p.readText(path.join(home, "config.yaml"));
  return (raw ? (YAML.parse(raw) as ForgeCfg | null) : null) ?? {};
}

type Forge = "gitlab" | "local" | "github";
const forgeOf = (x: { forge?: string | null }): Forge => (x.forge === "local" || x.forge === "github" ? x.forge : "gitlab");

/** GitHub 一项：地址通不通、令牌在不在、对第一个 GitHub 项目的仓库有没有效（令牌不出现在输出里） */
async function githubItem(p: DoctorProbes, cfg: ForgeCfg["github"], repos: string[]): Promise<Item> {
  const name = "GitHub";
  const host = cfg?.host ?? "github.com";
  const base = host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
  const fromFile = cfg?.tokenFile ? (p.readText(expandHome(cfg.tokenFile)) ?? "").trim() : "";
  const fromGh = fromFile ? "" : ((await p.ghAuthToken?.().catch(() => null)) ?? "").trim();
  const token = cfg?.token?.trim() || fromFile || fromGh;
  const unreachable = (g: { status: number; error?: string }): Item => ({ level: "fail", name, detail: `${host} 不可达（${g.error ?? `HTTP ${g.status}`}）`, fix: "检查网络 / 代理" });
  if (!token) {
    const g = await p.get(`${base}/`, 5000);
    if (g.status !== 200) return unreachable(g);
    return { level: "warn", name, detail: `${host} 可达，但没配 GitHub 令牌：只能读公开仓库，建 issue / PR、写提交状态都要令牌`, fix: `在 ${expandHome(p.env.GIX3_HOME ?? "~/.gix3")}/config.yaml 的 github 段写 token（或用 tokenFile 指向权限 0600 的文件），或 gh auth login；改完 restart` };
  }
  const where = fromFile ? "tokenFile" : fromGh ? "gh 的登录态" : "config.yaml";
  const g = await p.get(`${base}/repos/${repos[0]}`, 5000, { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" });
  if (g.status === 200) return { level: "ok", name, detail: `${host} 可达，令牌（${where}）对 ${repos[0]} 有效` };
  if (g.status === 401) return { level: "fail", name, detail: `${host} 可达，但令牌（${where}）无效或过期`, fix: "换一个令牌；写在 config.yaml 的改完要 restart" };
  if (g.status === 403) return { level: "fail", name, detail: `${host} 返回 403（令牌没权限，或触发了限流）`, fix: "看令牌对这个仓库的权限；限流等一会再 gix3 doctor" };
  if (g.status === 404) return { level: "warn", name, detail: `${host} 可达，但令牌看不到 ${repos[0]}（没权限，或仓库不在这个 GitHub 上）`, fix: "核对项目登记的 owner/repo（gix3 project add … --forge github），或给令牌这个仓库的权限" };
  return unreachable(g);
}

/** 执行记录钩子：读 Claude Code 用户设置（CLAUDE_SETTINGS 或 ~/.claude/settings.json） */
function hookItem(p: DoctorProbes): Item {
  const name = "执行记录钩子";
  if (p.env.GIX3_SKIP_HOOKS === "1") return { level: "warn", name, detail: "GIX3_SKIP_HOOKS=1，没查" };
  const file = expandHome(p.env.CLAUDE_SETTINGS ?? "~/.claude/settings.json");
  const fix = "deploy/gix3.sh hooks install（install 也会装）；装好后新开会话生效";
  const raw = p.readText(file);
  if (raw === null) return { level: "warn", name, detail: `没有 ${file}，token / 耗时不会自动记到任务`, fix };
  let cfg: { hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>> };
  try {
    cfg = JSON.parse(raw);
  } catch {
    return { level: "warn", name, detail: `${file} 不是合法 JSON，没法查`, fix: "修好 JSON 后 deploy/gix3.sh hooks install" };
  }
  const cmds = (ev: string) => (Array.isArray(cfg.hooks?.[ev]) ? cfg.hooks![ev]! : []).flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])).map((x) => x?.command ?? "").filter((x) => x.includes("gix3-trail.mjs"));
  const missing = ["Stop", "SessionEnd"].filter((ev) => !cmds(ev).length);
  if (missing.length) return { level: "warn", name, detail: `${file} 的 ${missing.join(" / ")} 没有 GIX 钩子，token / 耗时不会自动记到任务`, fix };
  const script = /"?([^"\s]*gix3-trail\.mjs)"?/.exec(cmds("Stop")[0]!)?.[1];
  if (script && !p.exists(script)) return { level: "warn", name, detail: `钩子指向的 ${script} 不存在`, fix };
  return { level: "ok", name, detail: `Stop / SessionEnd 已装（${script ?? "gix3-trail.mjs"}）` };
}

export async function diagnose(p: DoctorProbes, env: CommandEnv): Promise<Item[]> {
  const items: Item[] = [];
  const c = p.config();

  // 1 服务
  const h = await p.get(`${c.baseUrl}/healthz`, 3000);
  let schemaVersion: string | null = null;
  if (h.status === 200) {
    const j = JSON.parse(h.body) as { data?: { schemaVersion?: string | null; tools?: number } };
    schemaVersion = j.data?.schemaVersion ?? null;
    items.push({ level: "ok", name: "服务", detail: `${c.baseUrl} 在跑，${j.data?.tools ?? "?"} 个工具` });
  } else if (h.status === 503) {
    items.push({ level: "fail", name: "服务", detail: `${c.baseUrl} 在跑但连不上库：${h.body.slice(0, 200)}`, fix: "检查 Postgres 是否在跑、config.yaml 的 databaseUrl" });
  } else {
    items.push({ level: "fail", name: "服务", detail: `${c.baseUrl}/healthz 不通（${h.error ?? h.status}）`, fix: "deploy/gix3.sh status 看服务；没装就 deploy/gix3.sh install；装了看 deploy/gix3.sh logs" });
  }

  // 2 令牌
  if (!c.token) items.push({ level: "fail", name: "令牌", detail: "没有令牌（config.yaml 的 token 或 <GIX3_HOME>/token）", fix: "deploy/gix3.sh install 会生成" });
  else if (h.status === 200) {
    const r = await env.client.call("ping", { echo: "doctor" }).catch((e: Error) => ({ ok: false as const, code: "network", message: e.message, hint: "" }));
    if (r.ok) items.push({ level: "ok", name: "令牌", detail: "令牌有效（ping 通）" });
    else items.push({ level: "fail", name: "令牌", detail: `ping 失败：${r.code} ${r.message}`, fix: r.code === "unauthorized" ? "令牌和服务不一致：服务读 config.yaml 的 token 或 <GIX3_HOME>/token；改了要 restart" : r.hint });
  }

  // 2b 项目（W3-D11）；顺带记下登记了哪几类托管端，第 6 步按它决定探 GitLab 还是 GitHub（GH-D1）
  let projectKeys: string[] = [];
  let forges: Set<Forge> | null = null; // null = 服务不通，不知道登记了什么
  const ghRepos: string[] = [];
  if (c.token && h.status === 200) {
    const r = await env.client.call("project_list", {}).catch((e: Error) => ({ ok: false as const, code: "network", message: e.message, hint: "" }));
    const list = r.ok ? ((r.data as { projects?: Array<{ key: string; gitlab_path?: string; forge?: string | null; local_repo_path: string | null }> }).projects ?? []) : null;
    if (list) {
      projectKeys = list.map((x) => x.key);
      forges = new Set(list.map(forgeOf));
      for (const x of list) if (forgeOf(x) === "github" && x.gitlab_path) ghRepos.push(x.gitlab_path);
    }
    if (!list) items.push({ level: "warn", name: "项目", detail: `查不到项目：${r.ok ? "" : `${r.code} ${r.message}`}` });
    else if (!list.length) {
      const archived = r.ok ? Number((r.data as { archived?: number } | null)?.archived ?? 0) : 0;
      items.push({ level: "fail", name: "项目", detail: archived ? `没有未归档的项目（${archived} 个已归档）` : "还没有登记项目", fix: `gix3 project add <key> <owner/repo 或 GitLab 路径> [--forge github] --repo <本机仓库路径>${archived ? "；或 gix3 project unarchive <key> 恢复归档的" : ""}` });
    } else {
      const label = (p: { key: string; forge?: string | null }) => (p.forge === "local" ? `${p.key}（本地托管）` : p.forge === "github" ? `${p.key}（GitHub 托管）` : p.key);
      const noRepo = list.filter((p) => !p.local_repo_path);
      // 本地托管靠本机仓库合入、GitHub 托管靠它替跑和交叉审核；GitLab 项目缺它是在途对账查不了
      const why = noRepo.some((p) => forgeOf(p) !== "gitlab") ? "执行机替跑、交叉审核用不上" : "在途对账不查未推送 / 可能过期";
      items.push({
        level: noRepo.length ? "warn" : "ok",
        name: "项目",
        detail: `${list.map(label).join("、")}${noRepo.length ? `；${noRepo.map((p) => p.key).join("、")} 没给本机仓库路径（${why}）` : ""}`,
        ...(noRepo.length ? { fix: "gix3 project add <key> <路径> --repo <本机仓库路径>" } : {}),
      });
    }
  }

  // 3 库版本
  const migDir = path.join(p.repoRoot, "packages/core/migrations");
  const files = p.listFiles(migDir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const want = files.length ? files[files.length - 1]!.slice(0, 4) : null;
  if (h.status === 200) {
    if (!want) items.push({ level: "warn", name: "库版本", detail: `库 ${schemaVersion ?? "?"}；没找到仓库迁移目录 ${migDir}` });
    else if (schemaVersion === want) items.push({ level: "ok", name: "库版本", detail: `迁移到 ${schemaVersion}（仓库最新 ${want}）` });
    else items.push({ level: "fail", name: "库版本", detail: `库 ${schemaVersion ?? "无"}，仓库最新迁移 ${want}`, fix: "deploy/gix3.sh install（会同步代码并跑迁移），或 restart（服务启动时跑迁移）" });
  }

  // 4 MCP
  const mcpName = p.env.GIX3_MCP_NAME ?? "gix3";
  if (p.env.GIX3_SKIP_MCP === "1") items.push({ level: "warn", name: "MCP", detail: "GIX3_SKIP_MCP=1，没查" });
  else {
    const out = await p.mcpGet(mcpName);
    if (!out) items.push({ level: "fail", name: "MCP", detail: `claude 里没有 MCP 服务 ${mcpName}`, fix: "deploy/gix3.sh install 会注册（claude mcp add --scope user --transport http …）" });
    else {
      const url = /URL:\s*(\S+)/.exec(out)?.[1] ?? null;
      const tok = /Authorization:\s*Bearer\s+(\S+)/i.exec(out)?.[1] ?? null;
      const wantUrl = `${c.baseUrl}/mcp`;
      if (url !== wantUrl) items.push({ level: "fail", name: "MCP", detail: `${mcpName} 指向 ${url ?? "?"}，应为 ${wantUrl}`, fix: "deploy/gix3.sh install 重新注册" });
      else if (tok && c.token && tok !== c.token) items.push({ level: "fail", name: "MCP", detail: `${mcpName} 带的令牌和服务的不一致`, fix: "deploy/gix3.sh install 重新注册" });
      else items.push({ level: "ok", name: "MCP", detail: `${mcpName} → ${url}${/Connected/.test(out) ? "（已连上）" : ""}` });
    }
  }

  // 5 技能
  const dst = expandHome(p.env.CLAUDE_SKILLS_DIR ?? "~/.claude/skills");
  const repoSkills = p.listDirs(path.join(p.repoRoot, "skills"));
  const bad: string[] = [];
  const good: string[] = [];
  for (const name of repoSkills) {
    const want = versionOf(p.readText(path.join(p.repoRoot, "skills", name, "SKILL.md")));
    const have = versionOf(p.readText(path.join(dst, name, "SKILL.md")));
    if (have === want) good.push(`${name} ${have}`);
    else bad.push(`${name}（仓库 ${want ?? "?"}，已装 ${have ?? "无"}）`);
  }
  // 瘦身 S2（L-65）：版本一样但内容不一样（改了没升版本、装了一半）也算不一致
  const drift = repoSkills.flatMap((name) => skillDrift(p, path.join(p.repoRoot, "skills", name), path.join(dst, name)).map((f) => `${name}/${f}`));
  if (!repoSkills.length) items.push({ level: "warn", name: "技能", detail: `没找到仓库技能目录 ${path.join(p.repoRoot, "skills")}` });
  else if (bad.length) items.push({ level: "fail", name: "技能", detail: `与仓库不一致：${bad.join("、")}`, fix: "deploy/gix3.sh install 同步技能（旧同名技能会先备份）" });
  else if (drift.length) items.push({ level: "fail", name: "技能", detail: `版本一致但内容不一致：${drift.slice(0, 5).join("、")}${drift.length > 5 ? ` 等 ${drift.length} 个文件` : ""}`, fix: "deploy/gix3.sh skills install" });
  else items.push({ level: "ok", name: "技能", detail: `${good.length} 个与仓库一致（${dst}）` });
  // Codex 那份（L-65）：装了 Codex 才查
  const codexHome = expandHome(p.env.CODEX_HOME ?? "~/.codex");
  const codexDst = expandHome(p.env.CODEX_SKILLS_DIR ?? path.join(codexHome, "skills"));
  if (p.env.GIX3_SKIP_CODEX !== "1" && repoSkills.length && (p.exists(codexHome) || p.exists(codexDst))) {
    const off = repoSkills.flatMap((name) =>
      p.exists(path.join(codexDst, name)) ? skillDrift(p, path.join(p.repoRoot, "skills", name), path.join(codexDst, name)).map((f) => `${name}/${f}`) : [`${name}（没装）`],
    );
    if (off.length) items.push({ level: "fail", name: "技能（Codex）", detail: `与仓库不一致：${off.slice(0, 5).join("、")}${off.length > 5 ? ` 等 ${off.length} 处` : ""}`, fix: "deploy/gix3.sh skills install" });
    else items.push({ level: "ok", name: "技能（Codex）", detail: `${repoSkills.length} 个与仓库一致（${codexDst}）` });
  }
  if (p.exists(path.join(dst, "gix-signal"))) items.push({ level: "warn", name: "旧技能", detail: "gix-signal 还在（已被 gix-lead 取代）", fix: "deploy/gix3.sh install 会备份后移除" });
  // K3：合入回到人手上（GitLab 里点合入），gix-merge 已删
  if (p.exists(path.join(dst, "gix-merge"))) items.push({ level: "warn", name: "旧技能", detail: "gix-merge 还在（已删：智能体不合入，人在托管端点合入）", fix: "deploy/gix3.sh install 会备份后移除" });

  // 5b 执行记录钩子（K2 装、K5 查）：Stop 与 SessionEnd 都要有一条命令含 gix3-trail.mjs，且脚本文件在
  items.push(hookItem(p));

  // 5c 能力目录（K2 登记、K5 查）：每个项目登记了哪些验证能力、指南读没读到
  if (c.token && h.status === 200 && projectKeys.length) {
    const lines: string[] = [];
    const empty: string[] = [];
    const broken: string[] = [];
    for (const key of projectKeys) {
      const r = await env.client.call("capabilities", { project: key }).catch((e: Error) => ({ ok: false as const, code: "network", message: e.message, hint: "" }));
      if (!r.ok) {
        broken.push(`${key}（${r.code} ${r.message}）`);
        continue;
      }
      const caps = ((r.data as { capabilities?: Array<{ name: string; guide?: { error?: string | null } }> }).capabilities ?? []);
      if (!caps.length) empty.push(key);
      else lines.push(`${key} ${caps.map((x) => x.name).join(" / ")}`);
      for (const x of caps) if (x.guide?.error) broken.push(`${key}/${x.name} 指南读不到（${x.guide.error}）`);
    }
    const level: Level = empty.length || broken.length ? "warn" : "ok";
    const detail = [lines.length ? lines.join("；") : "", empty.length ? `${empty.join("、")} 没登记能力（任务包里没有 CI / Remote / 本机冒烟指南）` : "", broken.join("；")].filter(Boolean).join("；");
    items.push({ level, name: "能力目录", detail, ...(level === "ok" ? {} : { fix: "deploy/gix3.sh project add <项目> <GitLab 路径> <本机仓库> --cap-dir <指南目录>，或 gix3 capability add <项目> <ci|remote|local_smoke|human> <名称> --summary … --guide <路径>；指南读不到：gix3 capability refresh <项目>" }) });
  }

  // 5d 取证适配器（gix#10002）：用 GIX 内置样例产物空跑各「读报告 / 判证据」的程序，坏了当场报
  if (c.token && h.status === 200) {
    const r = await env.client.call("adapters_selftest", {}).catch((e: Error) => ({ ok: false as const, code: "network", message: e.message, hint: "" }));
    if (!r.ok) items.push({ level: "warn", name: "取证适配器", detail: `调不通（${r.code} ${r.message}）：服务太旧，重装后重跑` , fix: "deploy/gix3.sh install" });
    else {
      const d = r.data as { ok?: boolean; adapters?: Array<{ adapter: string; ok: boolean; detail: string }> };
      const list = Array.isArray(d.adapters) ? d.adapters : null;
      if (!list) items.push({ level: "warn", name: "取证适配器", detail: "服务没有 adapters_selftest（版本太旧）", fix: "deploy/gix3.sh install 重装（会重启服务，正在跑的智能体要重连 MCP），再重跑 gix3 doctor" });
      else {
        const bad = list.filter((x) => !x.ok);
        items.push({
          level: bad.length ? "fail" : "ok",
          name: "取证适配器",
          detail: bad.length ? `${bad.map((x) => `${x.adapter}：${x.detail}`).join("；")}` : `${list.length} 个按预期（${list.map((x) => x.adapter).join("、")}）`,
          ...(bad.length ? { fix: "服务代码和库可能不一致：deploy/gix3.sh install 重装（会重启服务，正在跑的智能体要重连 MCP），再重跑 gix3 doctor" } : {}),
        });
      }
    }
  }

  // 6 托管端：登记了 GitLab 项目才探 GitLab，登记了 GitHub 项目才探 GitHub（GH-D1）；服务不通、不知道登记了什么时照旧探 GitLab
  const fcfg = forgeCfg(p);
  if (!forges || forges.has("gitlab")) {
    const host = fcfg.gitlab?.host ?? "gitlab.iptco.me";
    const g = await p.get(`https://${host}/api/v4/version`, 5000);
    if (g.status === 200 || g.status === 401) items.push({ level: "ok", name: "GitLab", detail: `${host} 可达（HTTP ${g.status}）` });
    else if (g.status === 403) items.push({ level: "fail", name: "GitLab", detail: `${host} 返回 403（外网被 Cloudflare 挡住）`, fix: "切到公司内网 / VPN 后再试；命令行访问要带 NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me" });
    else items.push({ level: "fail", name: "GitLab", detail: `${host} 不可达（${g.error ?? `HTTP ${g.status}`}）`, fix: "检查网络 / 内网；代理要绕开 gitlab.iptco.me（NO_PROXY）" });
  }
  if (forges?.has("github")) items.push(await githubItem(p, fcfg.github, ghRepos));
  else if (forges?.size && !forges.has("gitlab")) items.push({ level: "ok", name: "托管端", detail: "只登记了本地托管项目，不用连 GitLab / GitHub" });

  // 7 mediactl
  const mediactl = p.env.GIX3_MEDIACTL ?? "/Applications/Remote.app/Contents/Resources/mediactl";
  if (p.executable(mediactl)) items.push({ level: "ok", name: "mediactl", detail: mediactl });
  else items.push({ level: "warn", name: "mediactl", detail: `没有 ${mediactl}`, fix: "装 Remote.app 才能做真机验证（gix-verify）；不做真机可忽略" });

  return items;
}

const run = (cmd: string, args: string[], timeoutMs: number) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, cwd: homedir() }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` });
    });
  });

export const realProbes = (): DoctorProbes => ({
  config: () => loadClientConfig(),
  async get(url, timeoutMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      return { status: r.status, body: await r.text() };
    } catch (e) {
      return { status: 0, body: "", error: (e as Error).message };
    }
  },
  async mcpGet(name) {
    const r = await run("claude", ["mcp", "get", name], 30000);
    return r.code === 0 && r.out.includes("URL:") ? r.out : null;
  },
  async ghAuthToken() {
    const r = await run("gh", ["auth", "token"], 15000);
    return r.code === 0 ? r.out.trim() : null;
  },
  exists: existsSync,
  executable(p) {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  readText(p) {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
  listDirs(p) {
    try {
      return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    } catch {
      return [];
    }
  },
  listFiles(p) {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  },
  env: process.env,
  repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.."),
});

export const makeDoctor = (probes: () => DoctorProbes): Command => ({
  name: "doctor",
  summary: "装机诊断（服务、令牌、项目、库版本、MCP、技能、执行记录钩子、能力目录、取证适配器、托管端 GitLab / GitHub、mediactl）",
  async run(_args, env) {
    const items = await diagnose(probes(), env);
    for (const it of items) {
      env.out(`${MARK[it.level]} ${it.name}：${it.detail}`);
      if (it.fix && it.level !== "ok") env.out(`    怎么办：${it.fix}`);
    }
    const fails = items.filter((i) => i.level === "fail").length;
    env.out(fails ? `\n${fails} 项有问题` : "\n全部正常");
    return fails ? 1 : 0;
  },
});

export const doctor = makeDoctor(realProbes);
