#!/usr/bin/env node
/**
 * gix#10016 演示实例：开始门上的「怎么审」。独立 schema + 假 GitLab + 假审核者，造三件事再起界面：
 * - 项目 gix 设了默认免审（MVP 阶段）；
 * - gix#9201：改数据库表和技能的任务 → 开始门卡预填「免审（项目默认）」，旁边写「GIX 建议加强：改了数据库表、技能」；
 * - gix#9202：确认了免审 → 合入请求门绿、没拉起审核者，放行门写「你在开始门确认了项目默认的免审」；
 * - gix#9203：人在开始门配「两轮：第 1 轮 Codex 最高强度、第 2 轮 Codex 中等」+ 一段提示 → 审了两轮，放行门列出每一轮的强度和谁配的。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。
 *
 *   GIX3_HOME=<临时目录> node scripts/review-plan-demo.ts [--port 7351] [--schema rvdemo]
 */
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, runWrite, upsertProject, type Actor, type ServiceDeps } from "@gix3/core";
import { createFakePorts, TEST_DATABASE_URL } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { uiActor } from "../src/routes/ui.ts";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
if (!process.env.GIX3_HOME) {
  console.error("必须给 GIX3_HOME（演示实例不碰 ~/.gix3）");
  process.exit(2);
}
const port = Number(arg("port", "7351"));
if ([7311, 7312, 7321, 7322, 7331].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "rvdemo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });
await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const ports = createFakePorts();
const deps: ServiceDeps = { db, ports, config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }), now: () => new Date() };
const HUMAN = uiActor();
const AGENT = "agent:claude-rvdemo";
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor = AGENT): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: actorOf(actor), requestId: null }, { project: "gix", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e.data;
}

await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: "gix/gix3", default_branch: "main" }));
await db.query("update project set local_repo_path = '/repo/gix3' where key = 'gix'");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gl = (ports as any).gitlab;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const reviewer = (ports as any).reviewer;
reviewer.opts = { ...reviewer.opts, codex: { models: ["gpt-6.2-sol", "gpt-6-luna"], efforts: ["low", "medium", "high", "xhigh", "max"], default_model: null } };

/* 项目默认：免审，我自己把关（MVP 阶段） */
await ok("review_policy", { policy: { mode: "skip" } }, HUMAN);

const sha = (c: string) => c.repeat(40).slice(0, 40);
async function startTask(iid: number, title: string, paths: string[]) {
  gl.seedIssue("gix/gix3", { iid, title, labels: ["feature"] });
  await ok("task_open", { task: `#${iid}` }, HUMAN);
  await ok("task_claim", { task: `#${iid}`, sessionId: "claude-rvdemo", session_id: "claude-rvdemo" });
  const s = await ok("plan_submit", {
    task: `#${iid}`, phase: "start", sessionId: "claude-rvdemo", impact_paths: paths,
    intent: {
      line: `${title}`,
      plain: { problem: "撤销确认后重开的开始门卡，三句人话和图会串到别的版本", impact: "你确认的和卡上显示的不是同一份", change: "重开的卡按撤销前实际显示的那份来" },
      cost: { size: "约半天；加一列、改技能一节", hard: [] },
      statements: [
        { part: "now", text: "撤销确认后重开的卡取的是最新一版开始档案", source: { kind: "code", ref: "packages/core/src/modules/plan/contract.ts:353-392" } },
        { part: "goal", text: "重开的卡和撤销前显示的一模一样", source: { kind: "inferred" } },
        { part: "how", text: "开始档案上记下卡上显示的是哪一版", source: { kind: "agent", why: "加一列最直接；以后不要了删列即可" } },
        { part: "done", text: "撤销后重开的卡和撤销前逐字一致", source: { kind: "inferred" } },
      ],
      readiness: "needs_alignment",
      reason: "目标和验收是推断，要你确认",
    },
  });
  return s.start_card as string;
}
async function mrAndGate(iid: number) {
  gl.seedMr("gix/gix3", { iid, sha: sha(String(iid % 10)) });
  await ok("round_report", { task: `#${iid}`, sessionId: "claude-rvdemo", done: "做完", mr_iid: iid, source_branch: `gix/${iid}`, head_sha: sha(String(iid % 10)) });
  const t = (await db.query("select id, project_id from task where issue_iid = $1", [iid])).rows[0];
  await db.query("insert into exec_trail(project_id, task_id, session_id, executor, model, source, reported_by) values ($1,$2,$3,'claude_code','claude-opus-5-5','hook','agent:x') on conflict do nothing", [t.project_id, t.id, `trail-${iid}`]);
}

/* gix#9201：等你在开始门确认（预填项目默认免审，GIX 建议加强） */
await startTask(9201, "撤销确认后重开的开始门卡照撤销前显示", ["packages/core/migrations/1060_x.sql", "skills/gix-claim/SKILL.md", "packages/core/src/modules/plan/contract.ts"]);

/* gix#9202：确认了项目默认免审 → 合入前不拉起审核者 */
const k2 = await startTask(9202, "开始门卡上的图按显示的那版确认", ["packages/core/migrations/1061_y.sql", "packages/core/src/modules/plan/contract.ts"]);
await ok("card_decide", { card: k2, decision: "confirm", via: "ui", revisions: [] }, HUMAN);
await mrAndGate(9202);
await ok("evidence_fetch", { task: "#9202", source: "manual", check: "C1", outcome: "pass", quote: "看过了", commit: sha("2") }, HUMAN).catch(() => null);
await ok("gate_check", { mr_iid: 9202 });

/* gix#9203：你配两轮（Codex 最高强度、中等）+ 一段提示 → 审了两轮 */
const k3 = await startTask(9203, "授权和撤销之间的状态不串", ["packages/core/src/modules/plan/back.ts"]);
await ok("card_decide", {
  card: k3, decision: "confirm", via: "ui",
  review: { mode: "review", rounds: [{ reviewer: "codex", model: "gpt-6.2-sol", effort: "max" }, { reviewer: "codex", effort: "medium" }], note: "重点看撤销确认 / 重开卡 / 授权之间的状态串扰" },
}, HUMAN);
await mrAndGate(9203);
reviewer.script(async (req: { sessionId: string }) => {
  await invokeTool(TOOLS.get("review_done")!, { deps, actor: { kind: "agent", id: req.sessionId }, requestId: null }, { project: "gix", task: "#9203", findings: 0, summary: "没有阻塞问题" });
  return { output: "没有阻塞问题" };
});
for (let k = 0; k < 2; k++) await ok("review_run", { task: "#9203", sessionId: "claude-rvdemo", wait_seconds: 10 });
await ok("gate_check", { mr_iid: 9203 });

const count = (await db.query("select (select count(*) from task) t, (select count(*) from card where status='pending') k")).rows[0];
console.log(`演示数据：任务 ${count.t} · 等你 ${count.k} · schema ${schema}`);
const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: HUMAN });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/ （身份 ${HUMAN}）`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
