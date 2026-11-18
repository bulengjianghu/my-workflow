#!/usr/bin/env node
/**
 * 放行门四层演示实例：独立 schema（默认 gix3_test 库的 releasedemo）+ 假 GitLab，灌一个仿 gix#10011（!10007）的任务：
 * 任务模型 v1 → v2（两处实质变化 + 十来处换说法 / 补出处 / 加编号）、检查项改名与新加、方案档案带结果一句话 / 两条偏离（图解锚点）/ 动了哪里、
 * 合入请求改动用 !10007 真实的逐文件行数、CI 证据全过、审核 5 轮修了一类并发问题。用来截图核对。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。不要用在用的端口（7311/7312/7321/7322/7331）。
 *
 *   GIX3_HOME=<临时目录> node scripts/release-demo.ts [--port 7393] [--schema releasedemo]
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
const port = Number(arg("port", "7393"));
if ([7311, 7312, 7321, 7322, 7331].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "releasedemo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });

await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const fake = createFakePorts() as FakePorts;
const ports = fake as unknown as Ports;
const deps: ServiceDeps = { db, ports, config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }), now: () => new Date() };
const HUMAN = uiActor();
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
const S = "sess-10011";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor: string | Actor = `agent:${S}`): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: typeof actor === "string" ? actorOf(actor) : actor, requestId: null }, { project: "gix", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e.data;
}

const GL = "gix/gix";
await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: GL, default_branch: "main" }));
fake.gitlab.seedIssue(GL, { iid: 10011, title: "线索到任务的入口：查重、原话 + 结论、攒批、智能体自建标记、并入进行中任务", labels: [] });
await ok("task_open", { task: "#10011" }, HUMAN);
await ok("task_claim", { task: "#10011", sessionId: S });

type St = { part: string; text: string; source: { kind: string; ref?: string } };
const st = (part: string, text: string, kind: string, ref?: string): St => ({ part, text, source: { kind, ...(ref ? { ref } : {}) } });
const common = [
  st("now", "录线索时 GIX 什么都不查，同一件事可能被记好几条，也可能记下一件已经有任务在做的事", "code", "packages/core/src/modules/lead/index.ts:36-58"),
  st("now", "智能体执行中发现小问题，会自己建任务并马上领走；每个任务都有固定开销（约 20 分钟、几十元，外加一次人审）", "lead", "L-33"),
  st("goal", "线索可以随手记，不分讨论过没有；但记之前先看有没有重复的线索、有没有任务已在跟进", "human", "L-32 11-18 补充原话"),
  st("goal", "有新结论就改写原线索的结论部分，原话保留，改前内容能追溯；不留互相矛盾的两条", "human", "L-32 11-18 当前结论"),
  st("goal", "同主题、同一块代码的小事攒成一批再立项，但一批不能大到难审、难回退", "lead", "L-33 讨论结论"),
  st("goal", "线索能并入在做的任务：线索变成已并入，任务页看得到追加的范围，正在做的智能体收到通知", "lead", "L-28"),
  st("out", "不给线索加「已讨论 / 未讨论」状态", "human", "L-32 11-18 补充原话"),
  st("out", "开始门、要不要先出方案不在这次范围（11-18 已改造）", "human", "决策 ST-D0"),
];
const v1 = {
  readiness: "needs_alignment",
  reason: "现状和目标有出处；怎么拦自建是取舍，见 q1",
  statements: [
    ...common,
    st("now", "线索记下后很少更新：后来讨论出了结论，原线索还是最早那个没想清楚的说法", "lead", "L-32"),
    st("now", "建任务和领任务对智能体都开放，领一个还没建成任务的 issue 会顺手把任务建出来", "code", "packages/core/src/modules/round/index.ts:46-55"),
    st("now", "把线索并入已有任务时返回成功，但线索仍是待立项、任务范围没变，只能手工改库", "lead", "L-28"),
    st("now", "每次人审都要从头读线索原文", "inferred"),
    st("goal", "任务只由人发起：智能体发现范围外问题只录线索，不能自建自领", "lead", "L-33 讨论结论"),
    st("out", "线索页界面改版不做", "inferred"),
    st("out", "不改立项卡界面", "inferred"),
    st("done", "录一条和已有待立项线索说同一件事的线索时，GIX 的返回里列出那条旧线索", "inferred"),
    st("done", "改写一条线索后，线索显示最新结论，原话还在，改前的内容在记录里查得到", "inferred"),
    st("done", "立项草稿会列出同主题的其他待立项线索供合并", "inferred"),
    st("done", "智能体想自建自领时按 q1 选的方式被拦住，并被提示改为录线索", "inferred"),
    st("done", "线索并入在做的任务后：线索状态是已并入、任务页范围多了一条、领任务的智能体收到通知", "inferred"),
    st("how", "查重先用简单的文字相似度在服务端算候选，判断交给智能体；按 q1 的答案处理自建自领", "inferred"),
  ],
};
const v2 = {
  readiness: "ready",
  reason: "q1 你选了「不硬拦、标出来」；每条都有出处",
  statements: [
    ...common,
    st("now", "线索记下后很少更新：后来讨论出了结论，原线索还是最早那个没想清楚的说法；线索只有一段文字，原话和结论混在一起", "lead", "L-32"),
    st("now", "建任务和领任务对智能体都开放，领一个还没建成任务的 issue 会顺手把任务建出来，人在任务列表上看不出哪些是智能体自己建的", "code", "packages/core/src/modules/task/create.ts:117-133"),
    st("now", "把线索并入已有任务时返回成功，但线索仍是待立项、任务范围没变，只能手工改库", "code", "packages/core/src/modules/task/create.ts:67-68"),
    st("now", "每次人审都要从头读线索原文", "lead", "L-33"),
    st("goal", "任务只由人发起：不硬拦，智能体建的任务在「等你」和任务列表上标「智能体自建」，你能留着或点「不做」", "human", "K-20 q1：visible"),
    st("goal", "技能 gix-lead / gix-intake / gix-claim 同步写清上面的规矩", "issue", "#10011"),
    st("out", "线索页界面改版不做（K-20 确认）", "human", "K-20"),
    st("out", "不改立项卡界面（K-20 已确认）", "human", "K-20"),
    st("done", "C1：录一条和已有待立项线索说同一件事的线索时，GIX 的返回里列出那条旧线索", "human", "K-20"),
    st("done", "C2：改写一条线索后，线索显示最新结论，原话还在，改前的内容在记录里查得到", "human", "K-20"),
    st("done", "C3：立项草稿会列出同主题的其他待立项线索供合并", "human", "K-20"),
    st("done", "C4 / C6：智能体建的任务在「等你」和任务列表上标「智能体自建」，你能留着或点「不做」去掉；人让智能体「做 #某号」照常能做", "human", "K-20 q1"),
    st("done", "C5：线索并入在做的任务后：线索状态是已并入、任务页范围多了一条、领任务的智能体收到通知", "human", "K-20"),
    st("how", "查重先用简单的文字相似度在服务端算候选，判断交给智能体；按 q1 的答案处理自建自领", "human", "K-20"),
  ],
};
await ok("plan_submit", { task: "#10011", phase: "start", intent: v1 }, "system:intake");

const T = (f: string, n: string) => `${f} › ${n}`;
const CK = [
  { name: "录重复线索先列出旧线索 / 在做的任务", tests: [T("packages/core/test/entry/dedupe.test.ts", "查重")] },
  { name: "改写结论后原话还在、历史查得到", tests: [T("packages/core/test/entry/conclusion.test.ts", "改写")] },
  { name: "立项列出攒批候选", tests: [T("packages/core/test/entry/batch.test.ts", "攒批")] },
  { name: "智能体自建的任务被标出来", tests: [T("packages/core/test/entry/agent-created.test.ts", "自建")] },
  { name: "线索并进在做的任务", tests: [T("packages/core/test/entry/merge.test.ts", "并入")] },
  { name: "界面：等你里有自建卡", tests: [T("packages/ui/test/agent-created.test.ts", "界面")] },
];
await ok("checks_upsert", { task: "#10011", checks: CK.map((c) => ({ name: c.name, category: "unit", criteria: { text: c.name, tests: c.tests } })) });
await ok("plan_submit", { task: "#10011", phase: "start", intent: v2 });
// 开工后：C6 改名（措辞）、新加 C7（加严）
await ok("checks_upsert", { task: "#10011", checks: [{ code: "C6", name: "界面：等你里有自建卡、任务列表有标签", category: "unit", criteria: { text: CK[5]!.name, tests: CK[5]!.tests } }, { name: "并发：同一批线索两边同时立项只建出一个任务", category: "unit", criteria: { text: "并发立项不重复", tests: [T("packages/core/test/entry/review-r2.test.ts", "并发")] } }] });

const explain = readFileSync(path.join(HERE, "release-demo-explain.html"), "utf8");
const p = await ok("plan_submit", {
  task: "#10011",
  body: "线索 → 任务入口五件事（正文略，演示用）",
  impact_paths: ["packages/core/migrations/1010_lead_entry.sql", "packages/core/src/domain/entities.ts", "packages/core/src/modules/lead/**", "packages/core/src/modules/task/**", "packages/core/src/modules/round/**", "packages/core/src/modules/updates/**", "packages/core/test/**", "packages/ui/src/**", "packages/ui/test/**", "skills/**", "docs/**"],
  summary: "线索入口五件事：录线索先查重、线索 = 原话 + 当前结论、立项列攒批候选、智能体自建的任务标出来进「等你」、lead_merge 正式并入在做的任务；交叉审核 5 轮修了 20 条并发 / 一致性问题",
  outcome: "记线索前先查重、结论能改写，线索能真正并进在做的任务；智能体自己建的任务会出现在你的「等你」里",
  deviations: [
    {
      what: "自建任务不硬拦，改成标出来",
      agreed: "任务只由人发起：智能体发现范围外问题只录线索，不能自建自领",
      actual: "不硬拦：智能体建的任务在任务列表和「等你」里标「智能体自建」，你可以留着或点「不做」（留记录、能改回，不是真删）",
      why: "你在立项卡 K-20 的范围题 q1 选了「不硬拦、标出来」",
      impact: "智能体仍可能建小任务，但每个都进你的「等你」等你定；以后想改硬拦要另立任务",
      anchor: "self-made",
      covers: ["intent:goal", "intent:done", "intent:out"],
    },
    {
      what: "顺手修了「立项指向已有任务」时静默无效",
      agreed: "方案只动线索、任务、轮次、更新几块，不动立项",
      actual: "也改了立项：草稿指向一个已有任务的 issue 时，线索现在真的并进那个任务",
      why: "并入线索要走同一条路；不修这里，立项会继续报成功却什么都没变（L-28 的另一半）",
      impact: "立项卡选「指向已有 issue」的结果变了：以前什么都不发生，现在会并入；撤回要手工改线索状态",
      anchor: "merge-link",
      covers: ["scope"],
    },
  ],
  areas: [
    { name: "记线索：先查重、结论能改写、能并进任务", paths: ["packages/core/src/modules/lead/**"], anchor: "area-lead" },
    { name: "立项：列攒批候选、指向已有任务时真并入", paths: ["packages/core/src/modules/intake/**"], anchor: "area-intake" },
    { name: "任务：认出智能体自建、留着 / 不做", paths: ["packages/core/src/modules/task/**", "packages/core/src/modules/round/**", "packages/core/src/modules/updates/**", "packages/core/src/domain/**"] },
    { name: "界面：自建标签和「等你」里的卡", paths: ["packages/ui/src/**"] },
    { name: "技能：三份说明写明规矩", paths: ["skills/**"] },
    { name: "库：线索加结论、任务记从哪建", paths: ["packages/core/migrations/**"] },
    { name: "文档：决策记录", paths: ["docs/**"] },
  ],
  explain_html: explain,
});
console.log(`方案 v${p.version} · brief_lint ${JSON.stringify(p.brief_lint)}`);

// 合入请求 !10007：改动与逐文件行数取自本仓库合入提交 7989235（真实数据）
const head = "52ef697".padEnd(40, "0");
const NUMSTAT = `17 0 docs/决策.md|1 1 docs/实施计划.md|23 0 packages/core/migrations/1010_lead_entry.sql|3 0 packages/core/src/domain/entities.ts|16 4 packages/core/src/modules/intake/index.ts|151 23 packages/core/src/modules/intake/service.ts|150 27 packages/core/src/modules/lead/index.ts|85 0 packages/core/src/modules/lead/merge.ts|97 0 packages/core/src/modules/lead/similar.ts|3 3 packages/core/src/modules/round/index.ts|1 1 packages/core/src/modules/round/package.ts|48 10 packages/core/src/modules/task/create.ts|42 5 packages/core/src/modules/task/index.ts|5 0 packages/core/src/modules/task/repo.ts|15 3 packages/core/src/modules/task/view.ts|6 1 packages/core/src/modules/updates/index.ts|57 0 packages/core/test/entry/agent-created.test.ts|38 0 packages/core/test/entry/batch.test.ts|45 0 packages/core/test/entry/conclusion.test.ts|63 0 packages/core/test/entry/dedupe.test.ts|64 0 packages/core/test/entry/merge.test.ts|95 0 packages/core/test/entry/review-r1.test.ts|104 0 packages/core/test/entry/review-r2.test.ts|106 0 packages/core/test/entry/review-r3.test.ts|106 0 packages/core/test/entry/review-r4.test.ts|1 0 packages/ui/src/01-head.html|14 1 packages/ui/src/06-waiting.js|4 2 packages/ui/src/09-global.js|17 0 packages/ui/src/10-map.js|15 2 packages/ui/src/11-live.js|56 0 packages/ui/test/agent-created.test.ts|2 2 packages/ui/test/map.test.ts|6 3 skills/gix-claim/SKILL.md|12 5 skills/gix-intake/SKILL.md|26 6 skills/gix-lead/SKILL.md`
  .split("|")
  .map((l) => {
    const [a, d, f] = l.split(" ");
    return { path: f!, added: Number(a), removed: Number(d) };
  });
fake.gitlab.seedMr(GL, { iid: 10007, sha: head, source_branch: "gix/10011" });
fake.gitlab.seedMrChanges(GL, 10007, NUMSTAT.map((x) => x.path));
fake.gitlab.seedMrFileStats(GL, 10007, NUMSTAT);
const tests = [...CK.flatMap((c) => c.tests), T("packages/core/test/entry/review-r2.test.ts", "并发")];
fake.gitlab.seedPipeline(GL, { id: 9001, sha: head, ref: "refs/merge-requests/10007/head", status: "success", web_url: "", created_at: new Date().toISOString() }, [
  { id: 9101, name: "test", stage: "test", status: "success", pipeline_id: 9001, sha: head, web_url: "", finished_at: new Date().toISOString(), failure_reason: null },
]);
fake.gitlab.seedArtifact(GL, 9101, "reports/junit.xml", `<?xml version="1.0"?><testsuites tests="${tests.length}"><testsuite name="t" tests="${tests.length}">${tests.map((x) => { const [f, n] = x.split(" › "); return `<testcase classname="${f}" name="${n}" time="0.01"></testcase>`; }).join("")}</testsuite></testsuites>`);
for (const x of tests) fake.gitlab.seedFile(GL, head, x.split(" › ")[0]!, "f".repeat(64));

// 交叉审核 5 轮（6 / 5 / 4 / 3 / 4 条；最后一轮 2 条记成线索）
const R = [
  ["并入时没锁线索，两边同时并入会把同一条线索并两次", "人确认立项卡建的任务被当成智能体自建", "待确认立项卡里的线索还能被改写", "重写立项卡时没作废旧卡", "link 立项竞争时没转并入", "并入后任务范围追加没进时间线"],
  ["立项卡 → 线索 → 任务三处加锁顺序不一致，可能互等", "重写立项卡没先锁旧卡", "出卡 / 建 issue 前没锁线索", "lead_amend 没在锁内查待确认卡", "建任务撞上已存在时没按已存在返回"],
  ["撤回线索没锁复核", "立项没把判重线索一并按序锁", "建任务先查后插有竞争", "issue 被抢建时线索没并入"],
  ["新建 issue 被抢建时没按来源收尾", "锁线索和判重外键互等", "空线索立项报错"],
  ["link 遇已有任务两条路逻辑不一致", "被抢建时任务类型没落实", "线索页列表分页偶发重复（和本任务无关）", "录线索查重对英文缩写不敏感"],
];
for (const [ri, xs] of R.entries()) {
  let batch: string | undefined;
  for (const [j, text] of xs.entries()) {
    const f = await ok("review_finding_add", { task: "#10011", text, by_kind: "model", by: "codex", sessionId: `review-10011-r${ri + 1}`, ...(batch ? { batch } : { reviewer_executor: "codex", prompt: `第 ${ri + 1} 轮交叉审核提示词（演示）` }) }, `agent:review-10011-r${ri + 1}`);
    batch ??= f.batch;
    const oos = ri === 4 && j >= 2;
    await ok("review_finding_conclude", { task: "#10011", finding: f.finding, sessionId: S, conclusion: oos ? "out_of_scope" : "fixed", ...(oos ? {} : { fix_commit: ["ba6d830", "9fa312a", "52e535c", "58dbb08", "52ef697"][ri] }) });
  }
}
await ok("round_report", {
  task: "#10011", sessionId: S, done: "五件事做完、交叉审核 5 轮收尾", mr_iid: 10007, head_sha: head, evidence: ["ci:mr/10007"],
  review_risk: "修过一类并发问题：两个人同时立项 / 并入同一批线索时，可能建出两个任务或把线索并两次；已统一加锁顺序并补并发回归",
});
const g = await ok("gate_check", { mr_iid: 10007 });
console.log(`门：${g.result}${g.missing?.length ? ` 缺 ${JSON.stringify(g.missing)}` : ""}`);

const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: HUMAN });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/#/tasks/gix-10011`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
