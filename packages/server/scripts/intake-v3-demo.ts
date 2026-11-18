#!/usr/bin/env node
/**
 * 立项卡 v3 演示实例：独立 schema（默认 gix3_test 库的 intakev3demo）+ 假 GitLab，本机仓库用真 git（默认本仓库根）。灌两张卡：
 * ① 按新规范重写的 K-17（docs/截图/立项卡v3/k17-draft.json：原范围题 q1 改成任务模型里「智能体定的」陈述，没有范围题）；
 * ② 一张真需要人判断的范围题（提醒方式：人的工作习惯，智能体判断不了）——情境、两边会怎样 / 好处 / 代价、选错的代价、两条时间线对比图；
 *    它的线索原文带「原话 / 补充原话 / 当前结论」标记，用来看抽屉分块。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。不要用在用的端口（7311/7312/7321/7322）。
 *
 *   GIX3_HOME=<临时目录> node scripts/intake-v3-demo.ts [--port 7393] [--schema intakev3demo] [--repo <本机仓库>]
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
const port = Number(arg("port", "7393"));
if ([7311, 7312, 7321, 7322].includes(port)) {
  console.error(`端口 ${port} 在用，换一个`);
  process.exit(2);
}
const schema = arg("schema", "intakev3demo");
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

/* ① K-17 重写样例：线索原文照抄 L-24 / L-27，草稿读 docs/截图/立项卡v3/k17-draft.json，线索号换成本实例的 */
const L24 = (await ok("lead_record", { kind: "defect", source_type: "mr_review", source_ref: "!10002 审核批次 66486bf3 第 6 条（finding 71be8264，claude-opus-5-5）",
  text: "本地托管取改动文件时 git 输出受 core.quotepath 影响，含中文的路径（如 gix3/docs/决策.md）带引号和八进制转义（\"gix3/docs/\\345\\206\\263\\347\\255\\226.md\"）没反转义，审阅页把它误判为「改到了图解没提的地方」（in_scope=false）。建议取改动文件的 git 调用加 -c core.quotepath=off 或改用 -z 格式。" })).code;
const L27 = (await ok("lead_record", { kind: "defect", source_type: "during_work", source_ref: "session:80526d96-c5aa-4edb-9d71-61a1b9b16a11（10003 合入后装机核对）",
  text: "10003 合入后的 GET /api/tools 把 ping、gate_check、evidence_fetch、release_check_fetch、check_run 等标成 readOnly=false（写操作）。按 CLI 的判定，断线时这些调用会被放进离线队列，而不是直接报错；其中 ping 是连通探测，入队后会误报成功。建议核对 readOnly 的取值来源，给只读和探测类工具补上只读标记。" })).code;
const swap = (s: string) => s.replace(/L-24/g, L24).replace(/L-27/g, L27);
const k17 = JSON.parse(swap(readFileSync(path.join(ROOT, "docs/截图/立项卡v3/k17-draft.json"), "utf8"))) as Record<string, unknown>;
delete k17.card; // 线上要先把 K-17 打回「要改」再带 card 重写；演示实例里是新卡
const d1 = await ok("intake_draft", k17);

/* ② 真需要人判断的范围题：提醒方式取决于人的工作习惯和对打断的容忍度 */
const L1 = (await ok("lead_record", { kind: "requirement", source_type: "conversation", source_ref: "GIX 走查讨论，11-18",
  text: "原话：立项卡我常常两三天才看到，线索就一直挂着，智能体也在等。\n补充原话：但别老打扰我，我一天开好几次 GIX 看合入。\n当前结论（11-18 讨论）：等你里放了半天以上没处理的立项卡，要有办法让我知道；用什么方式提醒由我定，智能体不替我选。" })).code;
const css = `:root{color-scheme:light;--fg:#1f2328;--mut:#656d76;--box:#f6f8fa;--a:#7440e0;--b:#b25a00;--ln:#d0d7de}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--a:#ad8cff;--b:#f2a64b;--ln:#30363d}}
:root[data-theme=dark]{color-scheme:dark;--fg:#e6edf3;--mut:#8d96a0;--box:#161b22;--a:#ad8cff;--b:#f2a64b;--ln:#30363d}
body{margin:0;font:13px/1.5 -apple-system,"PingFang SC",sans-serif;color:var(--fg);background:transparent}
svg{display:block;width:100%;height:auto;max-height:260px} .t{fill:var(--fg);font-size:13px} .s{fill:var(--mut);font-size:11.5px} .h{font-weight:700;font-size:13px}`;
const cmp = `<!doctype html><html><head><meta charset="utf-8"><title>两种提醒的时间线</title><style>${css}</style></head><body>
<svg viewBox="0 0 720 210" role="img" aria-label="两种提醒方式的时间线对比：群里提醒当天下午就处理，只标红要等你下次打开">
  <text class="t h" x="8" y="22" fill="var(--a)" style="fill:var(--a)">A 群里 @你</text>
  <line x1="120" y1="40" x2="700" y2="40" stroke="var(--ln)" stroke-width="2"/>
  <circle cx="140" cy="40" r="6" fill="var(--a)"/><text class="s" x="140" y="64" text-anchor="middle">10:00 出卡</text>
  <circle cx="380" cy="40" r="6" fill="var(--a)"/><text class="s" x="380" y="64" text-anchor="middle">14:00 群里 @你（打断一次）</text>
  <circle cx="470" cy="40" r="6" fill="var(--a)"/><text class="s" x="490" y="86" text-anchor="middle">14:05 你处理，智能体当天开工</text>
  <text class="t h" x="8" y="128" style="fill:var(--b)">B 只标红置顶</text>
  <line x1="120" y1="146" x2="700" y2="146" stroke="var(--ln)" stroke-width="2"/>
  <circle cx="140" cy="146" r="6" fill="var(--b)"/><text class="s" x="140" y="170" text-anchor="middle">10:00 出卡</text>
  <rect x="160" y="140" width="460" height="12" rx="6" fill="var(--b)" opacity=".18"/><text class="s" x="390" y="170" text-anchor="middle">「等你」第一条、标红，不推送</text>
  <circle cx="640" cy="146" r="6" fill="var(--b)"/><text class="s" x="640" y="192" text-anchor="middle">你下次打开 GIX 才看到（同一天，或第二天）</text>
</svg>
<script>var th=new URLSearchParams(location.search).get("theme");if(th)document.documentElement.dataset.theme=th;parent.postMessage({type:"gix-height",h:document.body.scrollHeight},"*");</script>
</body></html>`;
const d2 = await ok("intake_draft", {
  kind: "requirement", title: "「等你」里放了半天以上没处理的立项卡，提醒你", leads: [L1],
  summary: `立项卡常常两三天没人看，线索和等着的智能体一起挂着（${L1}）。要有办法让你知道有卡等太久了，提醒方式由你定。`,
  scope: { do: ["等你超过 4 小时的立项卡按你选的方式提醒"], not: ["发问卡、审批卡的提醒（先只做立项卡）"] },
  priority: { level: "medium", reason: "影响一般 × 每周都有卡被晾两天以上" },
  paths: ["packages/ui/src/**", "packages/core/src/modules/card/**"],
  issue: { mode: "create" },
  intent: {
    readiness: "needs_alignment",
    reason: "现状和目标都来自线索原话；提醒方式取决于你的工作习惯，见范围题",
    statements: [
      { part: "now", text: "立项卡只在「等你」里排着，不推送；你一忙，卡就两三天没人看，线索和等着的智能体一起挂着", source: { kind: "lead", ref: `${L1} 原话` } },
      { part: "goal", text: "放了 4 小时以上没处理的立项卡，按你选的方式让你知道", source: { kind: "lead", ref: `${L1} 当前结论` } },
      { part: "out", text: "发问卡、审批卡的提醒这次不做", source: { kind: "inferred" } },
      { part: "done", text: "造一张出卡 4 小时以上的立项卡：按你选的方式出现提醒（群里一条 / 等你里标红置顶），处理后提醒消失", source: { kind: "inferred" } },
    ],
  },
  questions: [{
    id: "q1",
    text: "立项卡等你超过 4 小时还没处理，用什么方式提醒你？",
    situation: "现在立项卡只在「等你」里排着、不推送，你一忙就可能两三天没看到，线索和等着的智能体一起挂着。提醒越主动越不会忘，但也越打断你——这取决于你的工作习惯，所以问你。",
    options: [
      { id: "push", label: "超过 4 小时在群里 @你 一次", effect: "10:00 出卡 → 14:00 群里出现「K-n 等你 4 小时了」并 @你 → 你点链接处理，智能体当天开工；同一张卡只提醒一次", pros: "卡不会被忘，立项最多拖半天", cons: "每天可能多 1–3 条群消息打断你；群里其他人也看得到" },
      { id: "quiet", label: "不推送，只在「等你」里标红置顶", effect: "10:00 出卡 → 14:00 起它排在「等你」第一条、标红「等了 4 小时」→ 你下次打开 GIX 才看到（可能当天，也可能第二天上午）", pros: "不打断你，也不在群里刷屏", cons: "你一两天不开 GIX，卡就照样等一两天" },
    ],
    suggestion: { option: "quiet", reason: "你说一天开好几次 GIX 看合入，标红置顶多半当天就能看到；先不打断，嫌慢再换成群里提醒" },
    wrong_cost: "不严重：这是一个设置，随时能改，改完下一张卡就按新方式；选错最多是几天里多被打扰几次，或者某张卡多等一天",
    compare_html: cmp,
  }],
});
console.log(`演示：K-17 重写样例 ${d1.card} · 范围题新结构 ${d2.card}（线索 ${L1} 带分块标记）· 本机仓库 ${repo} · schema ${schema}`);
const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: uiActor() });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/#/waiting/in-${d1.card}  ·  http://127.0.0.1:${port}/ui/#/waiting/in-${d2.card}`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
