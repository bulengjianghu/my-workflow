import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { runWrite, upsertProject, type GitLabPort, type Ports } from "@gix3/core";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { GitLabHttp } from "../src/adapters/gitlab-http.ts";
import { GitLocalCli } from "../src/adapters/git-local-cli.ts";
import { LocalRunner } from "../src/adapters/local-runner.ts";
import { httpClient } from "../../cli/src/client.ts";
import { run as cli } from "../../cli/src/run.ts";

/**
 * 离线走查与端到端测试共用（决策 LF-D8）：
 * - 临时 git 仓库模拟 gix 仓库：默认分支 feat/gix3，且 feat/gix3 检出在另一个 worktree 里（同 ~/Documents/work2/gix-wt/gix3-main）；
 * - GitLab 端口 = 真 HTTP 适配器指向连不上的地址（127.0.0.1:9），外面包一层记调用次数——gix 项目全程应为 0 次；
 * - 真本机 git（GitLocalCli）与真本机 runner（LocalRunner），服务真监听随机端口；智能体走 HTTP 工具，人走 CLI。
 */

export const TOKEN = "gix3_test_token";
export const HUMAN = "human:qingkong";
export const TARGET = "feat/gix3";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Env = { ok: boolean; data: any; next?: { text: string; waiting_on: string; command?: string }; code?: string; message?: string; hint?: string };

export const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } }).trim();

export interface OfflineApp {
  env: TestEnv;
  app: FastifyInstance;
  base: string;
  root: string;
  repo: string;
  /** feat/gix3 检出所在的 worktree */
  mainWt: string;
  gitlabCalls: Array<{ method: string; path: string }>;
  api(tool: string, body: unknown, actor?: string): Promise<Env>;
  ok(tool: string, body: unknown, actor?: string): Promise<Env>;
  gix3(...argv: string[]): Promise<{ code: number; out: string }>;
  /** 智能体在自己的 worktree / 分支里提交一个文件 */
  work(branch: string, files: Record<string, string>, msg: string): Promise<{ wt: string; head: string }>;
  close(): Promise<void>;
}

/** 断开的 GitLab：真适配器连 127.0.0.1:9（拒绝连接），每次调用记下来 */
function offlineGitlab(calls: OfflineApp["gitlabCalls"]): GitLabPort {
  const real = new GitLabHttp({ host: "gitlab.iptco.me", token: "offline", baseUrl: "http://127.0.0.1:9/api/v4" });
  return new Proxy(real, {
    get(t, prop, recv) {
      const v = Reflect.get(t, prop, recv);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        calls.push({ method: String(prop), path: String(args[0]) });
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  }) as GitLabPort;
}

export async function startOffline(name: string, o: { schemaEnv?: TestEnv } = {}): Promise<OfflineApp> {
  const root = mkdtempSync(path.join(tmpdir(), "gix3-offline-"));
  const repo = path.join(root, "gix");
  const mainWt = path.join(root, "gix-wt", "gix3-main");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  for (const c of [["config", "user.email", "walk@example.com"], ["config", "user.name", "walk"]]) git(repo, ...c);
  writeFileSync(path.join(repo, "README.md"), "# gix\n");
  writeFileSync(path.join(repo, ".gitignore"), "out/\n");
  mkdirSync(path.join(repo, "test"));
  writeFileSync(path.join(repo, "test/check.sh"), "#!/bin/bash\nset -e\nfor f in \"$@\"; do test -f \"$f\" || { echo \"缺 $f\"; exit 1; }; done\necho ok\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  git(repo, "branch", TARGET);
  // 同本机：feat/gix3 检出在 gix-wt/gix3-main
  git(repo, "worktree", "add", "-q", mainWt, TARGET);

  const env = o.schemaEnv ?? (await createTestEnv(name));
  // 门判 / 合入按时间取最近一次：用真时钟（测试夹具默认是停住的时钟）
  (env.deps as { now: () => Date }).now = () => new Date();
  const gitlabCalls: OfflineApp["gitlabCalls"] = [];
  const ports = env.deps.ports as unknown as Ports;
  ports.gitlab = offlineGitlab(gitlabCalls);
  ports.gitLocal = new GitLocalCli({ timeoutMs: 30_000 });
  ports.runner = new LocalRunner({ defaultTimeoutSec: 60 });
  const sys = { kind: "system" as const, id: "setup" };
  await runWrite(env.db, sys, { action: "project.upsert" }, (w) =>
    upsertProject(w, { key: "gix", gitlab_path: "lsst/gix/engineering/gix", default_branch: TARGET, local_repo_path: repo, forge: "local" }),
  );
  await runWrite(env.db, sys, { action: "project.upsert" }, (w) =>
    upsertProject(w, { key: "media-platform", gitlab_path: "lsst/lss/backend/media-platform/media-platform", default_branch: "release/0.0.1", local_repo_path: repo, local_forbidden: true }),
  );
  const app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  env.deps.config.publicUrl = base;
  const api = async (tool: string, body: unknown, actor = "agent:sess-a"): Promise<Env> => {
    const r = await fetch(`${base}/api/tools/${tool}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor },
      body: JSON.stringify(body),
    });
    return (await r.json()) as Env;
  };
  const ok = async (tool: string, body: unknown, actor?: string): Promise<Env> => {
    const e = await api(tool, body, actor);
    if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
    return e;
  };
  const gix3 = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await cli(argv, { client: httpClient({ baseUrl: base, token: TOKEN, actor: HUMAN }), out: (l) => lines.push(l) });
    return { code, out: lines.join("\n") };
  };
  const work = async (branch: string, files: Record<string, string>, msg: string) => {
    const wt = path.join(root, "gix-wt", branch.replace(/\//g, "-"));
    try {
      git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    } catch {
      git(repo, "worktree", "add", "-q", wt, "-b", branch, TARGET);
    }
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      writeFileSync(path.join(wt, f), c);
    }
    git(wt, "add", ".");
    git(wt, "commit", "-qm", msg);
    return { wt, head: git(wt, "rev-parse", "HEAD") };
  };
  return {
    env, app, base, root, repo, mainWt, gitlabCalls, api, ok, gix3, work,
    async close() {
      await app.close();
      if (!o.schemaEnv) await env.cleanup();
    },
  };
}

export interface Step {
  step: string;
  ok: boolean;
  detail: string;
}

/**
 * gix 项目离线全流程：立项 → 建任务 → 领任务 → 加检查项 → runner 取证 → 建合入请求 → 门绿 → 本地合入。
 * 每步记一行（走查报告用）；出错抛。返回各步与关键编号。
 */
export async function offlineFlow(t: OfflineApp, log: (s: Step) => void = () => {}) {
  const S = "sess-walk";
  const agent = `agent:${S}`;
  const rec = (step: string, ok: boolean, detail: string) => {
    log({ step, ok, detail });
    if (!ok) throw new Error(`${step}：${detail}`);
  };

  // 1. 立项：录线索 → 立项草稿出立项卡 → 人确认 → GIX 在本地建 issue 并建任务
  const lead = await t.ok("lead_record", { project: "gix", kind: "requirement", text: "离线时也能走完 GIX 流程", source_type: "conversation", source_ref: `session:${S}` }, agent);
  const dr = await t.ok("intake_draft", { project: "gix", kind: "requirement", title: "离线走查：加一份说明", leads: [lead.data.code], summary: "离线走查用", scope: { do: ["加 docs/offline.md"], not: [] }, priority: { level: "medium", reason: "走查" }, issue: { mode: "create" } }, agent);
  rec("立项卡", /^K-/.test(dr.data.card ?? ""), `lead_record ${lead.data.code} → intake_draft → 立项卡 ${dr.data.card}`);
  const di = await t.gix3("decide", dr.data.card, "--confirm");
  rec("人确认立项卡", di.code === 0, `gix3 decide ${dr.data.card} --confirm → ${di.out.split("\n")[0]}`);
  const issue = await t.env.db.query("select iid, title, sync_state from local_issue order by iid desc limit 1");
  const iid = issue.rows[0]?.iid as number;
  rec("建本地 issue + 任务", iid === 10001 && issue.rows[0].sync_state === "unsynced", `人确认 ${dr.data.card} → 本地 issue gix#${iid}（${issue.rows[0]?.title}，${issue.rows[0]?.sync_state}）`);

  // 2. 领任务：任务包带本地做法约定（分支 / worktree / mr_open）
  const claim = await t.ok("task_claim", { task: `gix#${iid}`, sessionId: S }, agent);
  const f = claim.data.package.forge;
  rec("领任务", f.kind === "local" && f.branch === `gix/${iid}`, `task_claim → 任务包 forge.kind=${f.kind} branch=${f.branch} worktree=${f.worktree}；issue.url=${claim.data.package.issue.url}`);

  // 3. 方案 + 检查项：先不带命令 → GIX 当场提示本地没 CI；再带 run
  const html = minimalExplainHtml({ summary: "加一份离线说明。", checks: ["C1"] });
  const c0 = await t.ok("checks_upsert", { project: "gix", task: `#${iid}`, checks: [{ name: "说明文件在", category: "unit", criteria: { text: "docs/offline.md 存在" } }] }, agent);
  rec("检查项（没登记命令）", (c0.data.no_ci_checks ?? []).includes("C1") && /没有 CI/.test(c0.next?.text ?? ""), `checks_upsert → no_ci_checks=${JSON.stringify(c0.data.no_ci_checks)}；next=「${c0.next?.text.slice(0, 80)}…」`);
  const c1 = await t.ok("checks_upsert", { project: "gix", task: `#${iid}`, checks: [{ code: "C1", name: "说明文件在", category: "unit", criteria: { text: "docs/offline.md 存在" }, run: { commands: ["bash test/check.sh docs/offline.md"] } }] }, agent);
  rec("检查项（登记命令）", !c1.data.no_ci_checks, `checks_upsert C1 带 run → ${c1.data.checks.map((c: { code: string; criteria: { run?: { commands: string[] } } }) => `${c.code}:${c.criteria.run?.commands.join(" && ")}`).join(" ")}`);
  const ps = await t.ok("plan_submit", { project: "gix", task: `#${iid}`, body: "加 docs/offline.md", impact_paths: ["docs/**"], explain_html: html }, agent);
  // P1：立项卡确认先写一版开工约定（开始档案 v1）；第二轮 R2：第一次 checks_upsert 时 GIX 照抄追加 v2 拍检查项基线，方案档案是 v3
  rec("方案档案", ps.data.version === 3, `plan_submit → v${ps.data.version}，图解核对 ${ps.data.explain_lint?.ok}`);

  // 4. 在自己的 worktree / 分支里改 → 建本地合入请求
  const w = await t.work(`gix/${iid}`, { "docs/offline.md": "# 离线\n" }, "docs: 离线说明");
  const mr = await t.ok("mr_open", { project: "gix", task: `#${iid}`, source_branch: `gix/${iid}` }, agent);
  rec("建合入请求", mr.data.mr_iid === 10001 && mr.data.head_sha === w.head && mr.data.web_url.startsWith(`${t.base}/local/gix/-/merge_requests/`), `mr_open → !${mr.data.mr_iid} ${mr.data.source_branch} → ${mr.data.target_branch} 头提交 ${mr.data.head_sha.slice(0, 8)}；${mr.data.web_url}`);
  const mrIid = mr.data.mr_iid as number;

  // 5. 门：先红（C1 没证据，提示 check_run）→ runner 取证 → 门绿
  const g1 = await t.ok("gate_check", { project: "gix", mr_iid: mrIid }, agent);
  const c1miss = g1.data.missing.find((m: { ref: string }) => m.ref === "C1");
  rec("门（取证前）", g1.data.result === "fail" && !!c1miss && /check_run/.test(c1miss.hint), `gate_check → ${g1.data.result}，缺 ${g1.data.missing.map((m: { ref: string; state?: string }) => `${m.ref} ${m.state ?? ""}`).join("、")}；C1 提示：${c1miss?.hint}`);
  const run = await t.ok("check_run", { project: "gix", task: `#${iid}`, check: "C1", wait_seconds: 60 }, agent);
  rec("runner 取证", run.data.status === "done" && run.data.outcome === "pass", `check_run → ${run.data.run} ${run.data.status} ${run.data.outcome}（提交 ${run.data.commit.slice(0, 8)}）${run.data.summary}`);
  const g2 = await t.ok("gate_check", { project: "gix", mr_iid: mrIid }, agent);
  rec("门绿", g2.data.result === "pass" && g2.data.gitlab.status.ok && g2.data.forge === "local" && /gix3 mr merge/.test(g2.next?.text ?? ""), `gate_check → ${g2.data.result}，本地提交状态写入 ${g2.data.gitlab.status.ok}、备注 ${g2.data.gitlab.note.action}；next=「${g2.next?.text}」`);

  // 6. 合入：智能体不许；人用 CLI 合入 → feat/gix3（在 gix3-main worktree 快进）含改动；任务 → 完成
  const ag = await t.api("mr_merge", { project: "gix", mr_iid: mrIid }, agent);
  rec("智能体不能合入", !ag.ok && ag.code === "forbidden", `mr_merge（智能体）→ ${ag.code}`);
  const before = git(t.repo, "rev-parse", TARGET);
  const m = await t.gix3("mr", "merge", "gix", String(mrIid));
  const after = git(t.repo, "rev-parse", TARGET);
  const parents = git(t.repo, "rev-list", "--parents", "-n1", TARGET).split(" ");
  rec("人合入", m.code === 0 && after !== before && parents.includes(w.head) && git(t.mainWt, "rev-parse", "HEAD") === after, `gix3 mr merge gix ${mrIid} → ${m.out.split("\n")[0]}；${TARGET} ${before.slice(0, 8)} → ${after.slice(0, 8)}（父提交含 ${w.head.slice(0, 8)}），gix3-main worktree 已快进`);
  const v = (await t.ok("task_get", { task: `gix#${iid}` }, HUMAN)).data;
  rec("任务完成", v.status === "done" && v.gate.state === "merged" && v.forge === "local" && v.mr.web_url.includes("/local/gix/") && !String(v.issue.url).includes("gitlab"), `task_get → status=${v.status} gate=${v.gate.state}；issue.url=${v.issue.url}；mr.web_url=${v.mr.web_url}`);
  const pg = await fetch(v.mr.web_url).then((r) => r.text());
  rec("本地合入请求页", pg.includes("已合入") && pg.includes("docs/offline.md"), `GET ${v.mr.web_url} → 含「已合入」与改动文件`);
  rec("GitLab 零调用", t.gitlabCalls.filter((c) => c.path.includes("gix/engineering/gix")).length === 0, `gix 项目全程 GitLab 端口调用 ${t.gitlabCalls.filter((c) => c.path.includes("gix/engineering/gix")).length} 次`);
  return { iid, mrIid, mergeSha: after, head: w.head };
}
