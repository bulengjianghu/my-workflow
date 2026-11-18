#!/usr/bin/env node
/**
 * 立项卡 v2 演示实例：独立 schema（默认 gix3_test 库的 intakedemo）+ 假 GitLab，本机仓库用真 git（默认本仓库根），
 * 灌一张仿 K-18（线索到任务的入口，合并三条线索）的立项卡：带任务说明图、线索 / 代码 / 人说的出处，用来截图核对。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。不要用在用的端口（7311/7312/7321/7322）。
 *
 *   GIX3_HOME=<临时目录> node scripts/intake-demo.ts [--port 7391] [--schema intakedemo] [--repo <本机仓库>]
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, runWrite, upsertProject, type Actor, type Ports, type ServiceDeps } from "@gix3/core";
import { createFakePorts, TEST_DATABASE_URL } from "@gix3/core/testing";
import { GitLocalCli } from "../src/adapters/git-local-cli.ts";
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
const port = Number(arg("port", "7391"));
if ([7311, 7312, 7321, 7322].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "intakedemo");
const repo = arg("repo", path.resolve(HERE, "../../.."));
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

await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "gix", gitlab_path: "gix/gix", default_branch: "main", local_repo_path: repo }));

const L1 = (await ok("lead_record", { kind: "requirement", source_type: "conversation", source_ref: "GIX 走查讨论，清单 A",
  text: "原话：录入线索太随意，是否应该讨论确认之后的决策才录入成线索，现在一轮对话就录入几个线索，大部分只是初步想法，应该多讨论确认更好一点。\n讨论结论：记线索前先查有没有同一件事；有结论就改写原线索，不另录。" })).code;
const L2 = (await ok("lead_record", { kind: "requirement", source_type: "conversation", source_ref: "GIX 走查讨论，清单 B",
  text: "原话：另一个会话中做到一半发现个问题，只是个小问题就直接建了个任务，开始领取执行了。期望任务不要太小，太小的事项合并成一批开一个任务比较好。\n讨论结论：同主题或同一块代码的小事攒成一批再立项；智能体不能自己建任务再自己领走。" })).code;
const L3 = (await ok("lead_record", { kind: "defect", source_type: "during_work",
  text: "线索并入已有任务做不到：intake_draft 带 issue:{mode:link, main:10006} 给已存在的任务并入 L-25，返回「已有 issue，直接成任务」但线索仍 pending、issue 描述没更新、范围没变（静默无效）。" })).code;

const svg = `<!doctype html><html><head><meta charset="utf-8"><title>任务说明图</title>
<style>
:root{color-scheme:light;--fg:#1f2328;--mut:#656d76;--box:#f6f8fa;--ok:#1a7f37;--bad:#cf222e}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--ok:#3fb950;--bad:#f85149}}
:root[data-theme=dark]{color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--ok:#3fb950;--bad:#f85149}
body{margin:0;font:14px/1.5 -apple-system,"PingFang SC",sans-serif;color:var(--fg);background:transparent}
svg{display:block;width:100%;height:auto;max-height:420px}
.b{fill:var(--box);stroke:var(--mut)} .ok{stroke:var(--ok)} .bad{stroke:var(--bad);stroke-dasharray:6 4}
.t{fill:var(--fg);font-size:14px} .s{fill:var(--mut);font-size:12px} .ln{stroke:var(--mut);fill:none}
</style></head><body>
<svg viewBox="0 0 760 230" role="img" aria-label="线索到任务的入口：记线索、查重、攒批立项、人发起任务、并入在做的任务">
  <rect class="b ok" x="10" y="20" width="150" height="62" rx="8" stroke-width="2"/><text class="t" x="85" y="47" text-anchor="middle">讨论里冒出想法</text><text class="s" x="85" y="68" text-anchor="middle">${L1}</text>
  <rect class="b bad" x="200" y="20" width="160" height="62" rx="8" stroke-width="2"/><text class="t" x="280" y="47" text-anchor="middle">记之前先查重</text><text class="s" x="280" y="68" text-anchor="middle">${L1} · 现在直接记</text>
  <rect class="b bad" x="400" y="20" width="160" height="62" rx="8" stroke-width="2"/><text class="t" x="480" y="47" text-anchor="middle">小事攒成一批立项</text><text class="s" x="480" y="68" text-anchor="middle">${L2} · 现在一事一任务</text>
  <rect class="b ok" x="600" y="20" width="150" height="62" rx="8" stroke-width="2"/><text class="t" x="675" y="47" text-anchor="middle">人确认后建任务</text><text class="s" x="675" y="68" text-anchor="middle">${L2}</text>
  <rect class="b bad" x="400" y="120" width="160" height="62" rx="8" stroke-width="2"/><text class="t" x="480" y="147" text-anchor="middle">并入在做的任务</text><text class="s" x="480" y="168" text-anchor="middle">${L3} · 现在静默无效</text>
  <path class="ln" d="M160 51H196M360 51H396M560 51H596M480 82V116" stroke-width="2"/>
  <line class="ok" x1="20" y1="212" x2="50" y2="212" stroke-width="3"/><text class="s" x="58" y="216">这次要做到的</text>
  <line class="bad" x1="170" y1="212" x2="200" y2="212" stroke-width="3"/><text class="s" x="208" y="216">现在断着的</text>
</svg>
<script>var th=new URLSearchParams(location.search).get("theme");if(th)document.documentElement.dataset.theme=th;parent.postMessage({type:"gix-height",h:document.body.scrollHeight},"*");</script>
</body></html>`;

const intent = {
  readiness: "needs_alignment",
  reason: "现状和目标都有线索原文或代码出处；「怎么算做到」是推断，等你确认；怎么拦自建自领是取舍，见 q1",
  statements: [
    { part: "now", text: "讨论会话里一轮对话就录好几条线索，多数只是初步想法，没想清楚的东西被推给了立项和审核", source: { kind: "lead", ref: L1 } },
    { part: "now", text: "记线索时不查有没有同一件事，同一件事会录成好几条", source: { kind: "code", ref: "packages/core/src/modules/lead/index.ts:20-40" } },
    { part: "now", text: "建任务和领任务对智能体都开放，领一个还没建成任务的 issue 会顺手把任务建出来", source: { kind: "code", ref: "packages/core/src/modules/round/index.ts:46-55；intake/service.ts:181" } },
    { part: "now", text: "把线索并入已有任务时返回成功，但线索仍是待立项、任务范围没变，只能手工改库", source: { kind: "lead", ref: `${L3}；intake/service.ts:174` } },
    { part: "goal", text: "记线索前先查重；有结论就改写原线索，不另录", source: { kind: "lead", ref: `${L1} 讨论结论` } },
    { part: "goal", text: "同主题、同一块代码的小事攒成一批再立项，但一批不能大到难审、难回退", source: { kind: "lead", ref: `${L2} 讨论结论` } },
    { part: "goal", text: "任务只由人发起：智能体发现范围外问题只录线索，不能自建自领", source: { kind: "human", ref: `${L2} 里你说的「智能体不能自己建任务再自己领走」` } },
    { part: "goal", text: "线索能并入在做的任务：线索变成已并入，任务页看得到追加的范围，正在做的智能体收到通知", source: { kind: "lead", ref: L3 } },
    { part: "out", text: "开始门、要不要先出方案不在这次范围（11-18 已改造）", source: { kind: "human", ref: "11-18 开始门改造拍板（决策 ST-D0）" } },
    { part: "out", text: "线索页界面改版不做", source: { kind: "inferred" } },
    { part: "done", text: "记一条和已有线索说同一件事的线索时，GIX 提示改写原线索", source: { kind: "inferred" } },
    { part: "done", text: "智能体想自建自领时按 q1 选的方式被拦住，并被提示改为录线索；人让智能体「做 #某号」照常能做", source: { kind: "inferred" } },
    { part: "done", text: "线索并入在做的任务后：线索状态是已并入、任务页范围多了一条、领任务的智能体收到通知", source: { kind: "inferred" } },
    { part: "how", text: "记线索加查重；并入已有任务时补上线索状态、范围和通知；按 q1 的答案处理自建自领", source: { kind: "inferred" } },
  ],
};
const d = await ok("intake_draft", {
  kind: "requirement", title: "线索到任务的入口：记线索先查重、小事攒批立项、智能体不能自建自领、线索能并入进行中的任务",
  leads: [L1, L2, L3],
  summary: `合并三条都发生在「线索 → 任务」入口的问题：${L1} 讨论中一轮对话就录好几条没想清楚的线索；${L2} 任务太碎、智能体执行中自己建任务自己领；${L3} 线索想并入进行中的任务却静默无效。它们最后都变成人的审核负担。目标：记线索先查重，小事攒批，任务只由人发起，线索能正式并入在做的任务。`,
  scope: { do: ["记线索前查重、有结论改写原线索", "立项时提示同主题线索攒批", "智能体不能自建自领", "线索并入进行中的任务"], not: ["开始门改造", "线索页界面改版"] },
  priority: { level: "medium", reason: "严重度一般 × 频率高：每次讨论和执行都会发生，持续加重人的审核负担" },
  paths: ["packages/core/src/modules/lead/**", "packages/core/src/modules/intake/**"],
  issue: { mode: "create" },
  questions: [{ id: "q1", text: "智能体「自建自领」怎么拦？",
    situation: "现在智能体做着别的任务时，领一个还没建成任务的 issue 会顺手把任务建出来，人事后才发现。拦得越硬越干净，但你自己让它「做 #某号」时也会多一步",
    options: [
      { id: "visible", label: "不硬拦：技能写明不许自建；智能体建的任务标「智能体自建」，你能看到、能删", effect: "智能体自建了 #120 → 任务列表和「等你」里出现「智能体自建」标签 → 你点「不做」它就停", pros: "你说「做 #某号」照常一步到位", cons: "要靠你看一眼才拦得住，忙时可能漏看" },
      { id: "hard", label: "硬拦：只有人能建任务，智能体领还没建成任务的 issue 直接被拒", effect: "智能体想领 #120 → 直接报错，提示它录线索；你要它做 #120，得先在界面上建任务", pros: "绝不会出现没人同意的任务", cons: "你每次说「做 #某号」前都多一步建任务" } ],
    suggestion: { option: "visible", reason: "硬拦会让你每次说「做 #某号」前多一步建任务" },
    wrong_cost: "不严重：两种都能随时改，改的是一处判断；选错最多几天里多点一步或漏看一两个自建任务" }],
  intent,
  explain_html: svg,
});
// 对照：一张不带图的小缺陷立项卡（图不该留空块）
const L4 = (await ok("lead_record", { kind: "defect", source_type: "during_work", text: "立项卡「已等」时间单位写错：显示 21 小时，实际 21 分钟" })).code;
const d2 = await ok("intake_draft", {
  kind: "defect", title: "立项卡「已等」把分钟显示成小时", leads: [L4], summary: "立项卡头上的「已等」把分钟当成小时显示。单点小缺陷，不附图。",
  scope: { do: ["改正单位"], not: [] }, priority: { level: "low", reason: "轻 × 每张卡都出现" }, issue: { mode: "create" },
  intent: { readiness: "ready", reason: "每条都有出处", statements: [
    { part: "now", text: "已等 21 分钟显示成 21 小时", source: { kind: "lead", ref: L4 } },
    { part: "goal", text: "按分钟 / 小时正确显示", source: { kind: "lead", ref: L4 } },
    { part: "done", text: "等 21 分钟的卡显示「21 分钟」", source: { kind: "code", ref: "packages/ui/src/11-live.js:1-5" } } ] },
});
console.log(`演示：带图立项卡 ${d.card}（${d.explain_url}）· 无图立项卡 ${d2.card} · 本机仓库 ${repo} · schema ${schema}`);
const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: HUMAN });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/#/waiting/in-${d.card}`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
