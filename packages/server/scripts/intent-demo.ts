#!/usr/bin/env node
/**
 * 任务模型质量（IQ）演示实例：独立 schema（默认 gix3_test 库的 intentqdemo）+ 假 GitLab，本机仓库用真 git（默认本仓库根，主干 main）。
 * ① 立项卡：K-25（gix#10012）任务模型原样重放——旧写法「智能体定」读成「智能体定的」单列、模糊代码出处标「待补到行」、术语可点；
 * ② 开工约定：同一任务按新写法改后的任务模型，用 plan_submit phase=start 交成开始档案（出处写到行、术语放括号、agent 带理由）。
 * 夹具来自 packages/core/test/start/fixtures/k25-intent*.json。不读写 ~/.gix3：GIX3_HOME 必须显式给。不要用在用的端口（7311/7312/7321/7322）。
 *
 *   GIX3_HOME=<临时目录> node scripts/intent-demo.ts [--port 7395] [--schema intentqdemo] [--repo <本机仓库>]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, runWrite, upsertProject, type Actor, type Ports, type ServiceDeps } from "@gix3/core";
import { createFakePorts, TEST_DATABASE_URL } from "@gix3/core/testing";
import { GitLocalCli } from "../src/adapters/git-local-cli.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { uiActor } from "../src/routes/ui.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
if (!process.env.GIX3_HOME) {
  console.error("必须给 GIX3_HOME（演示实例不碰 ~/.gix3）");
  process.exit(2);
}
const port = Number(arg("port", "7395"));
if ([7311, 7312, 7321, 7322].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "intentqdemo");
const repo = arg("repo", ROOT);
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });

await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const ports = createFakePorts() as unknown as Ports;
ports.gitLocal = new GitLocalCli({ timeoutMs: 15_000 });
const deps: ServiceDeps = { db, ports, config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }), now: () => new Date() };
const HUMAN = uiActor();
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor = "agent:sess-demo"): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: actorOf(actor), requestId: null }, { project: "gix", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e.data;
}
void HUMAN;

await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: "gix/gix", default_branch: "main", local_repo_path: repo }));
const fx = (f: string) => {
  const j = JSON.parse(readFileSync(path.join(ROOT, "packages/core/test/start/fixtures", f), "utf8"));
  delete j._note;
  return j;
};
const L24 = (await ok("lead_record", { kind: "defect", source_type: "mr_review", source_ref: "!10002 审核", text: "原话：docs/决策.md 这类中文路径被审阅页当成「改到了方案没提的地方」。" })).code;
const L27 = (await ok("lead_record", { kind: "defect", source_type: "during_work", source_ref: "10003 合入后装机核对", text: "原话：断线时 gix3 ping 报「已入队」，等于连通成功，结论正好相反。" })).code;
const d1 = await ok("intake_draft", {
  kind: "defect", title: "小缺陷第 1 批：中文路径被误判为范围外改动；断线时 ping 等调用被放进离线队列", leads: [L24, L27],
  summary: "两个小缺陷一批修：中文路径被误判为范围外；断线时 ping 等调用被存起来补发、报成成功。",
  scope: { do: ["中文路径正确判断范围", "断线时 ping 如实报不通"], not: ["离线队列本身不改"] }, priority: { level: "medium", reason: "误导人判断，但有绕过办法" }, issue: { mode: "create" },
  intent: fx("k25-intent.json"),
});
console.log(`立项卡 ${d1.card}：intent_hint = ${d1.intent_hint}`);
// 开工约定：建一个任务，智能体按新写法交开始档案
(ports as unknown as { gitlab: { seedIssue(p: string, i: object): void } }).gitlab.seedIssue("gix/gix", { iid: 10012, title: "小缺陷第 1 批：中文路径被误判为范围外改动；断线时 ping 等调用被放进离线队列", labels: [] });
await ok("task_open", { task: "#10012" }, HUMAN);
await ok("task_claim", { task: "#10012", sessionId: "sess-demo" });
const s = await ok("plan_submit", { task: "#10012", phase: "start", intent: fx("k25-intent-rewritten.json") });
console.log(`开始档案 v${s.version}：intent_lint.ok = ${s.intent_lint.ok}（${s.intent_lint.problems.length} 处）hint = ${s.hint}`);
// needs_alignment → 智能体用 ask_human（blocking）把开工约定摆给人：发问卡上显示整份任务模型
const ask = await ok("ask_human", {
  task: "#10012", sessionId: "sess-demo", mode: "blocking",
  question: "按这份理解开工吗？", why_human: "「怎么算做到」是推断，要你确认；智能体定的那条你可以推翻",
  options: [{ id: "go", label: "按这份理解做" }, { id: "change", label: "要改（请写改哪里）" }], suggestion: { option: "go", reason: "现状都有出处" },
});
console.log(`开工约定发问卡 ${ask.card}`);
const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: uiActor() });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/#/waiting/in-${d1.card}  ·  http://127.0.0.1:${port}/ui/#/waiting/ask-${ask.card}`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
