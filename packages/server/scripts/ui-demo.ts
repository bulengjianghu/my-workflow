#!/usr/bin/env node
/**
 * 客户端界面演示实例：独立 schema（默认 gix3_test 库的 w5demo）+ 假 GitLab / 假 Remote / 假本机冒烟，
 * 用工具调用（少量状态用 SQL 直插）按 K1 新流程造出任务（= issue）/ 发问 / 立项卡 / 审批卡 / 规则 / 发版，再起 HTTP 服务。
 * （界面第 4 版在 K4 接；K1 起界面旧版的八格 / 档位字段已不再提供。）
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给（令牌、图解都放那里）。
 *
 *   GIX3_HOME=<临时目录> node scripts/ui-demo.ts [--port 7339] [--schema w5demo] [--seed-only]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, reconcileAll, runWrite, upsertProject, w2, type Actor, type ServiceDeps } from "@gix3/core";
import { createFakePorts, TEST_DATABASE_URL } from "@gix3/core/testing";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, TEST_REF, hex64, junit, seedCi, sha } from "../../core/test/w2/seed.ts";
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
const port = Number(arg("port", "7339"));
const schema = arg("schema", "w5demo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });

await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const ports = createFakePorts();
const clock = { now: new Date() };
const deps: ServiceDeps & { ports: typeof ports } = {
  db,
  ports,
  config: defaultCoreConfig({ dataDir: cfg.home, publicUrl: `http://127.0.0.1:${port}` }),
  now: () => clock.now,
};

const HUMAN = uiActor();
const TOOLS = new Map(allTools().map((t) => [t.name, t]));
const actorOf = (s: string): Actor => {
  const [kind, ...rest] = s.split(":");
  return { kind: kind as Actor["kind"], id: rest.join(":") };
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok(tool: string, input: Record<string, unknown>, actor = "agent:sess-demo"): Promise<any> {
  const e = await invokeTool(TOOLS.get(tool)!, { deps, actor: actorOf(actor), requestId: null }, { project: "h5player", ...input });
  if (!e.ok) throw new Error(`${tool}：${e.code} ${e.message} / ${e.hint}\n${JSON.stringify(input).slice(0, 400)}`);
  return e.data;
}
const q = (sql: string, params: unknown[] = []) => db.query(sql, params);

/* ── 图解：优先用原型目录里的样例，没有就用技能里带的 ── */
const PROTO = "/Users/techbosch/Documents/work2/gix-ui-v2-20261113/explain";
const SKILL = path.join(HERE, "../../../skills/gix-claim/explain");
const explain = (name: string, fallback: string) => {
  for (const p of [path.join(PROTO, name), path.join(SKILL, name), path.join(SKILL, fallback)]) if (existsSync(p)) return readFileSync(p, "utf8");
  return `<!doctype html><meta charset="utf-8"><h1>${name}</h1>`;
};

/**
 * K1：按新流程造数据——任务 = issue（task_open / task_claim 直接建），执行段里报节点、发问、上报方案档案与检查项，
 * 汇报合入请求、取证、门判；只有没 issue 的线索出立项卡；归因走审批卡。
 */
async function seed() {
  await runWrite(db, { kind: "system", id: "ui-demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL_PATH }));
  const issue = (iid: number, title: string, labels: string[] = []) => ports.gitlab.seedIssue(GL_PATH, { iid, title, labels, description: `${title}（演示 issue 原文）` });
  issue(470, "回直播后延迟数字为负", ["bug"]);
  issue(480, "播放统计改用媒体起点");
  issue(488, "回看拖动进度条预览缩略图");
  issue(496, "MP4 音频在前的文件不能播", ["bug"]);
  issue(498, "设置页加「关于」入口");
  issue(501, "iPhone 切到后台 20 秒再回来，画面卡住", ["bug"]);
  issue(505, "弱网时自动降清晰度");
  issue(507, "Android 切清晰度偶发黑屏", ["bug"]);
  issue(509, "直播延迟显示到状态栏");
  issue(511, "更新接入文档");
  issue(512, "iPad 横竖屏切换后画面拉伸", ["bug"]);
  issue(520, "Safari 17 下音量记忆失效", ["bug"]);
  issue(521, "弱网下首帧更快");

  /* ── 回归场景与规则（人手写，直接生效） ── */
  await ok("scenario_upsert", { code: "#407", name: "长暂停恢复", smoke_case: { cases: ["b07-long-pause"] } }, HUMAN);
  await ok("scenario_upsert", { code: "#411", name: "首帧 1 秒内出画", smoke_case: { cases: ["b11-first-frame"] } }, HUMAN);
  const R = (paths: string[], must: Array<{ category: string; scenario?: string }>, run_when = "pre_merge", reason = "手写") => ok("rule_upsert", { paths, must_have: must, run_when, reason }, HUMAN);
  await R(["src/core/fhls/**"], [{ category: "iphone" }, { category: "android" }, { category: "local_smoke" }]);
  await R(["src/fhls/background*", "src/fhls/foreground*"], [{ category: "iphone" }, { category: "regression", scenario: "#407" }], "pre_merge", "后台恢复两次漏网，必须真机 + 回归场景");
  await R(["src/abr/**"], [{ category: "unit" }, { category: "iphone" }]);
  await R(["src/ui/**"], [{ category: "unit" }, { category: "manual" }], "post_merge", "界面改动合入后人看");

  /* ── 线索：没 issue 的出立项卡 ── */
  const lead = async (kind: string, text: string, source_type: string, o: Record<string, unknown> = {}, actor = "agent:sess-notes") =>
    (await ok("lead_record", { kind, text, source_type, ...o }, actor)).code as string;
  const L1 = await lead("requirement", "「首帧统计口径不一致：埋点从点击算，看板从加载算」", "during_work", { source_ref: "#521 执行中发现" });
  await lead("defect", "「弹幕层会挡住字幕」", "meeting", { source_ref: "周会纪要 11-12" });
  await lead("requirement", "接入文档评审：「缺少低延迟直播参数说明」", "document", {}, HUMAN);
  await ok("intake_draft", {
    kind: "requirement", title: "首帧统计口径统一", leads: [L1], summary: "埋点与看板的首帧起点不一致，统一成从点击算。",
    scope: { do: ["埋点与看板统一从点击算"], not: ["历史数据回刷"] }, priority: { level: "medium", reason: "影响 #521 的验收数字" }, paths: ["src/stats/**"], issue: { mode: "create" },
  }, "agent:sess-521");

  /* ── 任务：做 #xxx ── */
  const claim = (iid: number, sess: string) => ok("task_claim", { task: `#${iid}`, sessionId: sess }, `agent:${sess}`);
  const ms = (iid: number, sess: string, name: string, note?: string) => ok("milestone", { task: `#${iid}`, sessionId: sess, name, note }, `agent:${sess}`);
  const plan = (iid: number, sess: string, body: string, impact: string[], html: string, rejected: Array<{ option: string; why: string }> = []) =>
    ok("plan_submit", { task: `#${iid}`, body, impact_paths: impact, explain_html: html, rejected }, `agent:${sess}`);
  const checks = (iid: number, sess: string, list: Array<Record<string, unknown>>) => ok("checks_upsert", { task: `#${iid}`, checks: list }, `agent:${sess}`);

  // #505 门绿、没什么要留意
  await claim(505, "sess-505");
  await ms(505, "sess-505", "看完代码", "降档逻辑在 src/abr/policy.ts");
  await plan(505, "sess-505", "连续两段慢就降一档；稳住 10 秒才升回；手动选过不动。", ["src/abr/**"], explain("R-41-plan.html", "R-41-plan.html"), [{ option: "按平均网速降档", why: "反应太慢" }]);
  await checks(505, "sess-505", [{ code: "C1", name: "连续两段慢就降一档", category: "unit", criteria: { text: "两段下载速度都低于所需 1.2 倍时降一档", tests: [TEST_REF] } }]);
  seedCi({ deps } as never, { mrIid: 307, head: sha("c"), pipelineId: 8812, jobId: 98812, junit: junit("pass"), testFileSha: hex64("7") });
  await ok("round_report", { task: "#505", sessionId: "sess-505", done: "实现降档", mr_iid: 307, head_sha: sha("c"), evidence: ["ci:mr/307"] }, "agent:sess-505");
  await ok("evidence_fetch", { task: "#505", source: "manual", check: "C2", outcome: "pass", note: "演示：人工确认 iPhone 弱网转圈" }, HUMAN).catch(() => null);
  await ok("gate_check", { mr_iid: 307 }, "agent:sess-505").catch(() => null);

  // #488 门红：有一条审核意见没结论
  await claim(488, "sess-488");
  await plan(488, "sess-488", "拖动时取缩略图，取不到显示占位。", ["src/ui/seekbar*", "src/core/fhls/seek*"], "<!doctype html><meta charset=utf-8><p>拖动进度条时先显示缩略图，取不到显示占位。</p>");
  await checks(488, "sess-488", [{ name: "缩略图取不到时显示占位", category: "unit", criteria: { text: "取图失败时渲染占位", tests: [TEST_REF] } }]);
  seedCi({ deps } as never, { mrIid: 301, head: sha("d"), pipelineId: 8813, jobId: 98813, junit: junit("pass"), testFileSha: hex64("8") });
  await ok("round_report", {
    task: "#488", sessionId: "sess-488", done: "实现拖动预览", mr_iid: 301, head_sha: sha("d"), evidence: ["ci:mr/301"],
    review_findings: [
      { text: "缩略图缓存没有上限", by_kind: "model", by: "GLM 审 Opus", conclusion: "fixed", fix_commit: "c3d4e5f" },
      { text: "占位图的时间文本没有本地化", by_kind: "human", by: "你", conclusion: "wont_fix", detail: "播放器暂只支持中文" },
      { text: "占位图在深色模式下太亮", by_kind: "human", by: "你", conclusion: "open" },
    ],
  }, "agent:sess-488");
  await ok("gate_check", { mr_iid: 301 }, "agent:sess-488");

  // #520 发问 · 停着等；#521 发问 · 先按建议做（依赖 #505）
  await claim(520, "sess-520");
  await ms(520, "sess-520", "复现中", "Safari 17 上 20 次 0 次复现");
  await ok("ask_human", { task: "#520", sessionId: "sess-520", question: "复现不了，要不要加日志观察？", context: "Safari 17 上 20 次都没复现", options: [{ id: "a", label: "加日志等下次出现" }, { id: "b", label: "按代码推断直接修" }], suggestion: { option: "a", reason: "没复现就修风险大" }, why_human: "要不要先上观测是产品取舍", mode: "blocking" }, "agent:sess-520");
  await ok("task_open", { task: "#521", depends_on: ["#505"] }, HUMAN);
  await claim(521, "sess-521");
  await ok("ask_human", { task: "#521", sessionId: "sess-521", question: "低清起播用 360p 还是 480p？", options: [{ id: "a", label: "360p" }, { id: "b", label: "480p" }], suggestion: { option: "b", reason: "多数机型上够清楚" }, why_human: "体验取舍", mode: "proceeding" }, "agent:sess-521");

  // #501 问过人一次、回答了
  await claim(501, "sess-501");
  await ms(501, "sess-501", "复现完成", "切后台 20 秒 ×10 → 7 次卡住");
  const a501 = await ok("ask_human", { task: "#501", sessionId: "sess-501", question: "回到前台后，最后一帧旧到多久就重新拉？", options: [{ id: "a", label: "3 秒" }, { id: "b", label: "5 秒" }], suggestion: { option: "a", reason: "门槛低更保险" }, why_human: "黑屏 0.5 秒与卡住之间的取舍", mode: "blocking" }, "agent:sess-501");
  await ok("card_decide", { card: a501.card, decision: "confirm", answers: { q: "a" }, text: "3 秒，按建议", via: "ui" }, HUMAN);
  await plan(501, "sess-501", "回到前台后看最后一帧时间，旧到 3 秒就重新拉。", ["src/fhls/foreground*"], explain("B-17-plan.html", "R-41-plan.html"));

  // #512、#509、#511、#498：刚建 / 只领了
  await ok("task_open", { task: "#512" }, HUMAN);
  await claim(509, "sess-509");
  await claim(511, "sess-511");
  await ok("task_open", { task: "#498" }, HUMAN);

  // #470 已合入 → 完成；之后溯源 → 审批卡 · 规则变更（归因）
  await claim(470, "sess-470");
  await checks(470, "sess-470", [{ name: "回直播后延迟数字不为负", category: "unit", criteria: { text: "切回直播后 delayMs ≥ 0", tests: [TEST_REF] } }]);
  seedCi({ deps } as never, { mrIid: 295, head: sha("9"), pipelineId: 8501, jobId: 98501, junit: junit("pass"), testFileSha: hex64("3") });
  await ok("round_report", { task: "#470", sessionId: "sess-470", done: "回直播时同步统计起点", mr_iid: 295, head_sha: sha("9"), evidence: ["ci:mr/295"] }, "agent:sess-470");
  await ok("gate_check", { mr_iid: 295 }, "agent:sess-470");
  ports.gitlab.seedMr(GL_PATH, { iid: 295, sha: sha("9"), state: "merged", merged_at: new Date(Date.now() - 86400000).toISOString(), title: "回直播后延迟数字为负" });
  await reconcileAll(deps, {}, { project: "h5player" });
  ports.gitlab.seedMr(GL_PATH, { iid: 262, sha: sha("7"), state: "merged", merged_at: "2026-10-20T00:00:00Z", title: "回直播按钮" });
  const commit = ports.gitlab.seedCommit(GL_PATH, { id: sha("7"), title: "回直播按钮" }, [262]);
  ports.gitlab.seedBlame(GL_PATH, "src/player/switch/live.ts", "main", [{ commit, start: 40, end: 60 }]);
  await ok("trace", { task: "#470", file: "src/player/switch/live.ts", line: 52 }, "agent:sess-470");
  await ok("attribution_propose", { task: "#470", category: "missing_check", note: "当时只有单测，没查统计数字", rule: { paths: ["src/player/switch/**"], must_have: [{ category: "iphone" }] } }, "agent:sess-470");

  /* ── 审批卡 · 规则变更（智能体提）、绕过卡、发版与豁免 ── */
  await ok("rule_upsert", { paths: ["src/render/**"], must_have: [{ category: "android" }, { category: "regression", scenario: "#411" }], reason: "首帧黑屏修好后留下的回归场景没有规则可挂" }, "agent:sess-b11");
  ports.gitlab.seedMr(GL_PATH, { iid: 299, sha: sha("e"), state: "merged", merged_at: new Date(Date.now() - 20 * 3600000).toISOString(), title: "调整播放器默认音量" });
  ports.gitlab.seedMrChanges(GL_PATH, 299, ["src/ui/volume/default.ts"]);
  await ok("gate_bypass_scan", {}, HUMAN);
  const CANDIDATE = w2.buildHashOf([{ path: "h5player.js", sha256: "5".repeat(64) }, { path: "h5player.wasm", sha256: "d".repeat(64) }]);
  await ok("release_create", { version: "5.2.8", candidate_fingerprint: CANDIDATE, candidate_label: "rc2", candidate_built_at: new Date(Date.now() - 3 * 3600000).toISOString(), tasks: ["#488", "#505", "#470"] }, HUMAN);

  /* ── 需要留意（演示直接写，真实由定时对账生成） ── */
  await q(`insert into reminder(project_id, kind, task_id, detail, dedupe_key, first_seen, last_seen) select t.project_id, 'stuck', t.id, $2::jsonb, 'stuck:' || t.code, now(), now() from task t where t.code = $1`, ["#509", JSON.stringify({ task: "#509", text: "第 1 段领取超过 6 小时没汇报" })]);
  void REMOTE_DIR;
  void REMOTE_REG;
  return { cards: (await q("select count(*)::int as n from card where status = 'pending'")).rows[0].n };
}

const s = await seed();
const count = (await q("select (select count(*) from task) t, (select count(*) from lead) l, (select count(*) from card where status='pending') k, (select count(*) from rule) r")).rows[0];
console.log(`演示数据：任务 ${count.t} · 线索 ${count.l} · 等你 ${count.k}（seed ${s.cards}）· 规则 ${count.r} · schema ${schema}`);
if (process.argv.includes("--seed-only")) {
  await db.end();
  process.exit(0);
}
const app = await createApp({ deps, token: cfg.token, logLevel: "warn", uiActor: HUMAN });
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/ （身份 ${HUMAN}，令牌在 ${cfg.home}/token）`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
