#!/usr/bin/env node
/**
 * P1 开始门演示实例（落地文档第 5 节场景的开始门那一段）：独立 schema + 假 GitLab，造三件事再起界面：
 * - h5player#312：一条没写怎么验的 issue → 智能体交任务理解（needs_alignment + 方向题）→ GIX 出开始门卡；
 * - h5player#505：issue 写清了验收 → ready，直接开工，开工约定标「开工时智能体的理解，你没确认过」；
 * - 线索 L-1 → 立项卡（同一套确认组件，多一问要不要做，带代价和先放着 / 不做的后果）。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给。
 *
 *   GIX3_HOME=<临时目录> GIX3_TEST_DATABASE_URL=… node scripts/start-gate-demo.ts [--port 7341] [--schema p1demo]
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
const port = Number(arg("port", "7341"));
const schema = arg("schema", "p1demo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });
await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const ports = createFakePorts();
const deps: ServiceDeps = { db, ports, config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }), now: () => new Date() };
const HUMAN = uiActor();
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor = "agent:claude-p1demo"): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: actorOf(actor), requestId: null }, { project: "h5player", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}`);
  return e.data;
}

await runWrite(db, { kind: "system", id: "demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: "media/h5player", default_branch: "main" }));
const gl = (ports as unknown as { gitlab: { seedIssue(p: string, i: object): void } }).gitlab;

/* ── h5player#312：issue 没写怎么验 → 开始门卡 ── */
gl.seedIssue("media/h5player", {
  iid: 312, title: "iPhone 切后台 20 秒回来，画面卡住", labels: ["bug"],
  description: "直播时 iPhone 切到别的 App，大概 20 秒再切回来，画面停在切走那一刻不动，声音也没有，要手动刷新。Android 没这个问题。",
});
await ok("task_open", { task: "#312" }, HUMAN);
await ok("task_claim", { task: "#312", sessionId: "claude-p1demo", session_id: "claude-p1demo" });
await ok("plan_submit", {
  task: "#312", phase: "start", sessionId: "claude-p1demo", impact_paths: ["src/fhls/foreground.ts"],
  intent: {
    line: "iPhone 上看直播，切到后台约 20 秒再回来，画面停住、声音也没了；改成回来后画面和声音都恢复，恢复后播哪里等你定。只切走一下的照旧。Android 不动。",
    worth: "高 · iPhone 直播用户每次切后台都会撞上 · 无依赖 · issue 已决定要做",
    cost: { size: "约 1 天；只动回前台那一处", hard: [] },
    statements: [
      { part: "now", text: "切到别的 App 约 20 秒再切回来，画面停在切走那一刻、没声音，要手动刷新", source: { kind: "issue", ref: "大概 20 秒再切回来，画面停在切走那一刻不动，声音也没有，要手动刷新" } },
      { part: "now", text: "回到前台时只看播放状态，不看画面有没有在动", source: { kind: "code", ref: "src/fhls/foreground.ts:31" } },
      { part: "out", text: "Android 不动", source: { kind: "issue", ref: "Android 没这个问题" } },
      { part: "goal", text: "回来后画面和声音自己恢复，不用手动刷新", source: { kind: "inferred" } },
      { part: "done", text: "iPhone 真机切后台 20 秒再回来，从回到前台起 2 秒内画面继续动、声音恢复 ×5", source: { kind: "inferred" } },
      { part: "done", text: "只切走 5 秒以内、回来播放正常的，不黑、不重新拉流、声音不断 ×5", source: { kind: "inferred" } },
      { part: "how", text: "判断「卡住」用「画面或声音超过 1 秒没动」", source: { kind: "agent", why: "1 秒以内人感觉不到；以后改一个常数就能调" } },
    ],
    readiness: "needs_alignment",
    reason: "issue 没写怎么算修好、回来以后应该播哪里",
  },
  direction: {
    id: "dir", text: "直播切后台回来，跳到最新画面，还是接着从停住的地方播？",
    situation: "切走 20 秒，直播已经往前走了 20 秒。两种方向都先恢复画面和声音，只差恢复后从哪播。技术上没有对错，看产品更想要哪种体验。",
    options: [
      { id: "A", label: "跳到最新画面", line: "iPhone 上看直播，切到后台约 20 秒再回来画面停住、没声音；改成回来后画面和声音都恢复，并跳到最新画面。只切走一下的照旧。Android 不动。", effect: "恢复后看到的是正在发生的画面；中间 20 秒没看到", pros: "和别人看的同步，弹幕、互动对得上", cons: "错过切走期间的 20 秒", verify: "恢复后的画面和直播最新进度相差不超过 3 秒 ×5", verify_category: "iphone" },
      { id: "B", label: "接着从停住处播", line: "iPhone 上看直播，切到后台约 20 秒再回来画面停住、没声音；改成回来后画面和声音都恢复，并从停住的地方接着播。只切走一下的照旧。Android 不动。", effect: "不漏内容，但开头比直播晚约 20 秒；1.1 倍速约 3 分 20 秒追上", pros: "不错过内容", cons: "约 3 分 20 秒里和弹幕对不上；切走越久追得越久", verify: "恢复后接着播的位置离停住的那一秒不超过 2 秒 ×5", verify_category: "iphone" },
    ],
    wrong_cost: "代价小，能撤回。两种只差回来那一刻怎么拉流，改起来约半天；合入前改不用重做别的。",
    suggestion: { option: "A", reason: "直播的价值在「正在发生」，大多数直播 App 回来也是跳到最新" },
  },
});

/* ── h5player#505：任务清楚 → 直接开工，没人看过 ── */
gl.seedIssue("media/h5player", { iid: 505, title: "安卓弱网起播慢", labels: ["bug"], description: "Android 弱网（3G）起播超过 5 秒。验收：弱网起播 3 秒内 ×5。" });
await ok("task_open", { task: "#505" }, HUMAN);
await ok("plan_submit", {
  task: "#505", phase: "start", sessionId: "claude-p1demo",
  intent: {
    line: "Android 弱网起播超过 5 秒；改成 3 秒内起播",
    statements: [
      { part: "now", text: "Android 3G 弱网起播超过 5 秒", source: { kind: "issue", ref: "Android 弱网（3G）起播超过 5 秒" } },
      { part: "goal", text: "弱网起播 3 秒内", source: { kind: "issue", ref: "验收：弱网起播 3 秒内 ×5" } },
      { part: "done", text: "Android 真机 3G 弱网起播 3 秒内 ×5", source: { kind: "issue", ref: "验收：弱网起播 3 秒内 ×5" } },
      { part: "how", text: "首片先拉低码率", source: { kind: "agent", why: "常见做法，起播后自适应会升回去" } },
    ],
    readiness: "ready",
    reason: "issue 写清了现象和验收",
  },
});

/* ── 线索 → 立项卡（同一套确认组件） ── */
const l = await ok("lead_record", { kind: "requirement", text: "回放时能倍速看，最好有 1.5 倍和 2 倍", source_type: "customer_feedback" });
await ok("intake_draft", {
  kind: "requirement", title: "回放支持倍速", leads: [l.code], summary: "客户要回放能倍速看", scope: { do: ["回放支持 1.5 / 2 倍速"], not: ["直播不做倍速"] },
  priority: { level: "medium", reason: "客户反馈 3 次，不影响主流程" }, paths: ["src/player/rate.ts", "packages/core/migrations/1099_rate.sql"], issue: { mode: "create" },
  intent: {
    line: "回放现在只能原速看；改成能选 1.5 倍和 2 倍",
    cost: { size: "约半天，播放器加一个倍速菜单", hard: [], hold: "客户继续只能原速看回放，客服每周还会收到 1–2 次催问", drop: "线索标不做；客户那边要另行解释" },
    statements: [
      { part: "now", text: "回放只能原速看", source: { kind: "lead", ref: l.code } },
      { part: "goal", text: "回放能选 1.5 倍和 2 倍", source: { kind: "lead", ref: l.code } },
      { part: "out", text: "直播不做倍速", source: { kind: "inferred" } },
      { part: "done", text: "回放切到 2 倍速，画面和声音都按 2 倍走、声音不变调", source: { kind: "inferred" } },
    ],
    readiness: "needs_alignment",
    reason: "线索没说直播要不要、声音变不变调",
  },
});

/* ── gix#10018（L-45）：混批立项——一条已决定、一条没决定，照样出卡（已决定的在卡上标出来） ── */
const ld = await ok("lead_record", { kind: "requirement", text: "投屏到电视上能看，人已经在群里拍板要做这个", source_type: "conversation", decided: true });
const lu = await ok("lead_record", { kind: "requirement", text: "投屏时最好能选清晰度", source_type: "customer_feedback" });
await ok("intake_draft", {
  kind: "requirement", title: "投屏看直播", leads: [ld.code, lu.code], summary: "一条人已拍板、一条还没定的线索合成一批立项", scope: { do: ["直播能投屏到电视", "投屏时能选清晰度"], not: ["电视端不做互动"] },
  priority: { level: "high", reason: "人已拍板要做投屏" }, paths: ["src/cast/index.ts"], issue: { mode: "create" },
  intent: {
    line: "手机上看直播没法投到电视；改成能投屏看，投屏时还能选清晰度",
    cost: { size: "约 2 天", hard: [] },
    statements: [
      { part: "now", text: "直播只能在手机 / 电脑上看，投不了电视", source: { kind: "lead", ref: ld.code } },
      { part: "now", text: "播放器只认手机和电脑两种输出，没有投屏这一路（长代码路径出处，用来看右栏会不会被撑开）", source: { kind: "code", ref: "packages/media-sdk-kits/packages/media-player/src/output/screen-cast/adapters/airplay-and-dlna-bridge.ts:120-188；packages/media-sdk-kits/packages/media-player/src/output/registry.ts:12-40" } },
      { part: "goal", text: "直播能投屏到电视上看", source: { kind: "lead", ref: ld.code } },
      { part: "goal", text: "投屏时能选清晰度", source: { kind: "lead", ref: lu.code } },
      { part: "done", text: "投屏后电视上画面继续动、声音正常 ×5", source: { kind: "inferred" } },
      { part: "out", text: "电视端不做互动", source: { kind: "inferred" } },
    ],
    readiness: "needs_alignment",
    reason: "「能不能投屏」人已拍板；清晰度那条还没定要不要这期做",
  },
});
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
