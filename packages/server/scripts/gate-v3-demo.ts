#!/usr/bin/env node
/**
 * 放行门 v3 演示实例（L-40 冲突、第 16 条退化、第 17 条已合入、回归、直接打开任务页）：独立 schema（默认 gix3_test 库的 gatev3demo）+ 假 GitLab。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。不要用在用的端口（7311/7312/7321/7322/7331）。
 *
 *   GIX3_HOME=<临时目录> node scripts/gate-v3-demo.ts [--port 7394] [--schema gatev3demo]
 *
 * 任务：gix#10012 和 main 冲突 · gix#10013 已合入 · gix#10014 旧方案（没有新字段）· gix#10015 回归 · gix#10016 新提交还没验
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, runWrite, upsertProject, type Actor, type Ports, type ServiceDeps } from "@gix3/core";
import { createFakePorts, TEST_DATABASE_URL, type FakePorts } from "@gix3/core/testing";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { uiActor } from "../src/routes/ui.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
if (!process.env.GIX3_HOME) {
  console.error("必须给 GIX3_HOME（演示实例不碰 ~/.gix3）");
  process.exit(2);
}
const port = Number(arg("port", "7394"));
if ([7311, 7312, 7321, 7322, 7331].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "gatev3demo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });

await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const fake = createFakePorts() as FakePorts;
const ports = fake as unknown as Ports;
const clock = { t: Date.now() - 6 * 3600_000 };
const deps: ServiceDeps = { db, ports, config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }), now: () => new Date((clock.t += 60_000)) };
const HUMAN = uiActor();
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor: string | Actor): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: typeof actor === "string" ? actorOf(actor) : actor, requestId: null }, { project: "gix", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e.data;
}
const q = (sql: string, p: unknown[] = []) => db.query(sql, p);

const GL = "gix/gix";
const sha = (c: string) => c.repeat(40).slice(0, 40);
await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: GL, default_branch: "main" }));
fake.gitlab.seedBranch(GL, "main", sha("a"));
const explain = readFileSync(path.join(HERE, "release-demo-explain.html"), "utf8");

type St = { part: string; text: string; source: { kind: string; ref?: string } };
const st = (part: string, text: string, kind = "issue", ref = "#1"): St => ({ part, text, source: { kind, ref } });
const intent = (statements: St[]) => ({ readiness: "ready", reason: "每条都有出处", statements });
const T = (f: string, n: string) => `${f} › ${n}`;

/** 一个任务：领取、开始档案 v1（→ v2）、检查项、方案、合入请求、流水线 + junit（按 pass 名单） */
async function task(iid: number, o: {
  title: string; v1: St[]; v2?: St[]; checks: Array<{ name: string; test: string }>; plan: Record<string, unknown>; head: string; files: Array<{ path: string; added: number; removed: number }>;
  pass?: (test: string) => boolean; pipeline: number;
}) {
  const S = `sess-${iid}`;
  fake.gitlab.seedIssue(GL, { iid, title: o.title, labels: [] });
  await ok("task_open", { task: `#${iid}` }, HUMAN);
  await ok("task_claim", { task: `#${iid}`, sessionId: S }, `agent:${S}`);
  await ok("plan_submit", { task: `#${iid}`, phase: "start", intent: intent(o.v1) }, "system:intake");
  while (o.checks.length < 7) o.checks.push({ name: `补充检查 ${o.checks.length + 1}`, test: T("packages/core/test/entry/extra.test.ts", `补充 ${o.checks.length + 1}`) });
  await ok("checks_upsert", { task: `#${iid}`, checks: o.checks.map((c) => ({ name: c.name, category: "unit", criteria: { text: c.name, tests: [c.test] } })) }, `agent:${S}`);
  if (o.v2) await ok("plan_submit", { task: `#${iid}`, phase: "start", intent: intent(o.v2) }, `agent:${S}`);
  await ok("plan_submit", { task: `#${iid}`, body: o.title, explain_html: explain, ...o.plan }, `agent:${S}`);
  await push(iid, o.head, o.files, o.checks.map((c) => c.test), o.pass ?? (() => true), o.pipeline);
  return S;
}
async function push(iid: number, head: string, files: Array<{ path: string; added: number; removed: number }>, tests: string[], pass: (t: string) => boolean, pid: number) {
  fake.gitlab.seedMr(GL, { iid, sha: head, source_branch: `gix/${iid}` });
  fake.gitlab.seedMrChanges(GL, iid, files.map((x) => x.path));
  fake.gitlab.seedMrFileStats(GL, iid, files);
  const at = new Date(clock.t).toISOString();
  fake.gitlab.seedPipeline(GL, { id: pid, sha: head, ref: `refs/merge-requests/${iid}/head`, status: tests.every(pass) ? "success" : "failed", web_url: "", created_at: at }, [
    { id: pid * 10, name: "test", stage: "test", status: tests.every(pass) ? "success" : "failed", pipeline_id: pid, sha: head, web_url: "", finished_at: at, failure_reason: null },
  ]);
  fake.gitlab.seedArtifact(GL, pid * 10, "reports/junit.xml", `<?xml version="1.0"?><testsuites tests="${tests.length}"><testsuite name="t" tests="${tests.length}">${tests.map((x) => { const [f, n] = x.split(" › "); return `<testcase classname="${f}" name="${n}" time="0.01">${pass(x) ? "" : `<failure message="断言失败">expected 1 task, got 2</failure>`}</testcase>`; }).join("")}</testsuite></testsuites>`);
  for (const x of tests) fake.gitlab.seedFile(GL, head, x.split(" › ")[0]!, "f".repeat(64));
}
const report = (iid: number, S: string, head: string, extra: Record<string, unknown> = {}) =>
  ok("round_report", { task: `#${iid}`, sessionId: S, done: "做完", mr_iid: iid, head_sha: head, evidence: [`ci:mr/${iid}`], ...extra }, `agent:${S}`);
const judge = (iid: number) => ok("gate_check", { mr_iid: iid }, "agent:demo");

const base = [st("now", "录线索时 GIX 什么都不查"), st("goal", "记线索前先查重，能并进在做的任务"), st("out", "不改线索页界面")];
const FILES = [
  { path: "docs/决策.md", added: 17, removed: 0 },
  { path: "packages/core/src/modules/lead/index.ts", added: 150, removed: 27 },
  { path: "packages/core/test/entry/dedupe.test.ts", added: 63, removed: 0 },
];
const newPlan = {
  impact_paths: ["packages/core/src/modules/lead/**", "packages/core/test/**", "docs/**"],
  summary: "录线索先查重",
  outcome: "记线索前先查重，同一件事不会再被记好几条；线索能真正并进在做的任务",
  deviations: [{ what: "自建任务不硬拦，改成标出来", agreed: "智能体不能自建自领", actual: "不硬拦：智能体建的任务标「智能体自建」，进你的「等你」", why: "你在 K-20 选了「不硬拦、标出来」", impact: "智能体仍可能建小任务，但每个都要你定", anchor: "self-made", covers: ["intent:goal"], class: "substantive" }],
  areas: [{ name: "记线索：先查重、能并进任务", paths: ["packages/core/src/modules/lead/**"], anchor: "area-lead" }, { name: "文档：决策记录", paths: ["docs/**"] }],
};
const v2goal = [st("now", "录线索时 GIX 什么都不查"), st("goal", "记线索前先查重，能并进在做的任务；智能体建的任务标出来"), st("out", "不改线索页界面")];

// ── gix#10012：和 main 冲突（待认可的偏离照样在右栏）
{
  const ck = [{ name: "录重复线索先列出旧线索", test: T("packages/core/test/entry/dedupe.test.ts", "查重") }, { name: "并入后任务页看得到追加范围", test: T("packages/core/test/entry/merge.test.ts", "并入") }];
  const S = await task(10012, { title: "小缺陷第 1 批：中文路径被误判为范围外改动；断线时 ping 进离线队列", v1: base, v2: v2goal, checks: ck, plan: newPlan, head: sha("2"), files: FILES, pipeline: 9012 });
  fake.gitlab.seedMergeFields(GL, 10012, { has_conflicts: true, detailed_merge_status: "conflict", conflict_files: ["docs/决策.md"] });
  await report(10012, S, sha("2"));
  console.log("10012", (await judge(10012)).result);
}
// ── gix#10013：已合入（合入后 main 又前进了也不影响）
{
  const ck = [{ name: "录重复线索先列出旧线索", test: T("packages/core/test/entry/dedupe.test.ts", "查重") }, { name: "改写结论后原话还在", test: T("packages/core/test/entry/conclusion.test.ts", "改写") }, { name: "并入后任务页看得到追加范围", test: T("packages/core/test/entry/merge.test.ts", "并入") }];
  const files = [...FILES, { path: "packages/core/migrations/1010_lead_entry.sql", added: 23, removed: 0 }];
  const S = await task(10013, { title: "线索到任务的入口：查重、原话 + 结论、并入进行中任务", v1: base, v2: v2goal, checks: ck, plan: { ...newPlan, impact_paths: [...newPlan.impact_paths, "packages/core/migrations/**"], areas: [...newPlan.areas, { name: "库：线索加结论", paths: ["packages/core/migrations/**"] }] }, head: sha("3"), files, pipeline: 9013 });
  await report(10013, S, sha("3"));
  console.log("10013", (await judge(10013)).result);
  fake.gitlab.seedMr(GL, { iid: 10013, sha: sha("3"), source_branch: "gix/10013", state: "merged", merge_commit_sha: "7f7c5881".padEnd(40, "0"), merged_at: new Date(clock.t).toISOString() });
  await q("update task_mr set state = 'merged', merged_at = now() where mr_iid = 10013");
  await q("update task set status = 'merged' where id = (select task_id from task_mr where mr_iid = 10013)");
}
// ── gix#10014：旧方案（没有结果一句话 / 偏离 / 动了哪里），GIX 自动判出偏离；「怎么算做到」写细了归措辞
{
  const ck = [{ name: "断线时 ping 不进离线队列", test: T("packages/cli/test/offline-queue.test.ts", "ping") }];
  const v1 = [...base, st("done", "断线时调 ping 不会被放进离线队列"), st("done", "中文路径不会被判成范围外")];
  const v2 = [st("now", "录线索时 GIX 什么都不查"), st("goal", "断线时判门、取证类调用都不补发；改动文件改用机器读格式"), st("out", "不改线索页界面"), st("done", "断线时调 ping 不会被放进离线队列，会直接报 offline_no_queue"), st("done", "中文路径不会被判成范围外"), st("done", "改了 CLI 内置的五个工具名单")];
  const S = await task(10014, { title: "断线不入队、中文路径（旧格式方案）", v1, v2, checks: ck, plan: { impact_paths: ["packages/cli/**"], summary: "断线时判门 / 取证 / ping 不进离线队列；改动文件用 -z 读；审核 2 轮修了 3 条" }, head: sha("4"), files: [{ path: "packages/cli/src/queue.ts", added: 40, removed: 6 }, { path: "packages/cli/test/offline-queue.test.ts", added: 55, removed: 0 }, { path: "packages/core/src/forge/local.ts", added: 3, removed: 1 }], pipeline: 9014 });
  await report(10014, S, sha("4"));
  console.log("10014", (await judge(10014)).result);
}
// ── gix#10015：回归——C2 在提交 5 上通过、审核时修过，提交 6 上失败
{
  const ck = [{ name: "录重复线索先列出旧线索", test: T("packages/core/test/entry/dedupe.test.ts", "查重") }, { name: "两人同时立项同一批线索，只建出一个任务", test: T("packages/core/test/entry/review-r2.test.ts", "并发") }];
  const S = await task(10015, { title: "立项并发：同一批线索只建一个任务", v1: base, v2: v2goal, checks: ck, plan: newPlan, head: sha("5"), files: FILES, pipeline: 9051 });
  const f = await ok("review_finding_add", { task: "#10015", text: "C2：两边同时确认立项卡会建出两个任务，要按批次加锁", by_kind: "model", by: "codex", sessionId: "review-10015", reviewer_executor: "codex", prompt: "演示" }, "agent:review-10015");
  await ok("review_finding_conclude", { task: "#10015", finding: f.finding, sessionId: S, conclusion: "fixed", fix_commit: "3c1d9e4" }, `agent:${S}`);
  await report(10015, S, sha("5"));
  console.log("10015@5", (await judge(10015)).result);
  await ok("task_claim", { task: "#10015", sessionId: S }, `agent:${S}`);
  await push(10015, sha("6"), [...FILES, { path: "packages/core/src/modules/intake/service.ts", added: 12, removed: 4 }], ck.map((c) => c.test), (t) => !t.includes("并发"), 9052);
  await report(10015, S, sha("6"));
  console.log("10015@6", (await judge(10015)).result);
}

// ── gix#10016：失败之后推了新提交、还没跑——检查写「当前提交尚无验证记录」，上一次的失败保留它自己的提交号，不说成通过
{
  const ck = [{ name: "录重复线索先列出旧线索", test: T("packages/core/test/entry/dedupe.test.ts", "查重") }, { name: "改写结论后原话还在", test: T("packages/core/test/entry/conclusion.test.ts", "改写") }];
  const S = await task(10016, { title: "改写结论（推了修复提交，还没验）", v1: base, v2: v2goal, checks: ck, plan: newPlan, head: sha("8"), files: FILES, pass: (t) => !t.includes("改写"), pipeline: 9081 });
  await report(10016, S, sha("8"));
  console.log("10016@8", (await judge(10016)).result);
  await ok("task_claim", { task: "#10016", sessionId: S }, `agent:${S}`);
  fake.gitlab.seedMr(GL, { iid: 10016, sha: sha("9"), source_branch: "gix/10016" });
  await report(10016, S, sha("9"));
}

const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: HUMAN });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/#/tasks/gix-10012`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
