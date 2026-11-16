#!/usr/bin/env node
/**
 * W5 客户端界面演示实例：独立 schema（默认 gix3_test 库的 w5demo）+ 假 GitLab / 假 Remote / 假本机冒烟，
 * 用工具调用（少量状态用 SQL 直插）造出与 BRIEF 第 8 节相近的任务 / 卡 / 线索 / 规则 / 发版，再起 HTTP 服务。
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

const Q = (id: string, text: string, opts: Array<[string, string]>, sug: string, reason: string) => ({
  id, text, options: opts.map(([oid, label]) => ({ id: oid, label })), suggestion: { option: sug, reason },
});
/** 人按建议（没有建议取第一项）确认一张卡 */
async function decideAll(card: string) {
  const c = await ok("card_get", { card }, HUMAN);
  const answers = Object.fromEntries(c.questions.filter((x: { preselected?: string }) => x.preselected === undefined).map((x: { id: string; suggestion?: { option: string }; options: Array<{ id: string }> }) => [x.id, x.suggestion?.option ?? x.options[0]!.id]));
  await ok("card_decide", { card, decision: "confirm", via: "ui", answers }, HUMAN);
}
const base = { summary: "整合结论", priority: { level: "medium", reason: "按排期" } };

async function seed() {
  await runWrite(db, { kind: "system", id: "ui-demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL_PATH }));

  for (const iid of [470, 480, 488, 496, 498, 499, 501, 505, 507, 509, 511, 512]) ports.gitlab.seedIssue(GL_PATH, { iid, title: `issue #${iid}` });
  /* ── 回归场景与规则（人手写，直接生效） ── */
  await ok("scenario_upsert", { code: "B-07", name: "长暂停恢复", smoke_case: { cases: ["b07-long-pause"] } }, HUMAN);
  await ok("scenario_upsert", { code: "B-11", name: "首帧 1 秒内出画", smoke_case: { cases: ["b11-first-frame"] } }, HUMAN);
  await ok("scenario_upsert", { code: "B-14", name: "回直播延迟不为负", smoke_case: { cases: ["b14-live-delay"] } }, HUMAN);
  const R = (paths: string[], must: Array<{ category: string; scenario?: string }>, tier: string, run_when = "pre_merge", reason = "手写") =>
    ok("rule_upsert", { paths, must_have: must, tier, run_when, reason }, HUMAN);
  await R(["src/core/fhls/**"], [{ category: "iphone" }, { category: "android" }, { category: "local_smoke" }], "medium");
  await R(["src/fhls/background*"], [{ category: "iphone" }, { category: "regression", scenario: "B-07" }], "large", "pre_merge", "后台恢复两次漏网（B-07、B-17），保持大档");
  await R(["src/abr/**"], [{ category: "unit" }, { category: "iphone" }, { category: "android" }], "medium");
  await R(["src/stats/**"], [{ category: "unit" }, { category: "iphone" }], "medium", "pre_merge", "B-10 归因：加 iPhone 真机");
  await R(["src/ui/**"], [{ category: "unit" }, { category: "manual" }], "small", "post_merge", "B-12 归因：加人工看");
  await R(["docs/**"], [], "tiny");

  /* ── 线索 ── */
  const lead = async (kind: string, text: string, source_type: string, o: Record<string, unknown> = {}, actor = "agent:sess-notes") =>
    (await ok("lead_record", { kind, text, source_type, ...o }, actor)).code as string;
  const L31 = await lead("requirement", "11-12 播放器周会纪要：「弱网下首帧太慢，用户说转圈很久才出画」", "meeting", { source_ref: "周会纪要 11-12" });
  const L32 = await lead("defect", "「弹幕层会挡住字幕」", "meeting", { source_ref: "周会纪要 11-12" });
  const L33 = await lead("requirement", "「弱网时能不能先出低清，再慢慢升」", "conversation");
  const L34 = await lead("requirement", "客户反馈文档「首帧慢」：「4G 弱信号下打开直播要 6–8 秒」", "customer_feedback", { source_ref: "客户反馈 2026-11" }, HUMAN);
  const L36 = await lead("defect", "#512「iPad 横竖屏切换后画面拉伸」", "gitlab_issue", { source_ref: "#512" });
  const L37 = await lead("defect", "「iPad 转屏后画面变形，要刷新才好」", "customer_feedback", {}, HUMAN);
  await lead("requirement", "接入文档评审：「缺少低延迟直播参数说明」", "document", {}, HUMAN);
  await lead("defect", "#520「Safari 17 下音量记忆失效」", "gitlab_issue", { source_ref: "#520" });
  await ok("lead_withdraw", { lead: L32, reason: "业务已改需求，弹幕下线" }, HUMAN);

  /* ── R-1 弱网时自动降清晰度（中档 · 已决定做 · 等方案与验证卡） ── */
  const lr41 = await lead("requirement", "弱网时自动降清晰度（11-12 对话里你说「就做」）", "conversation", { decided: true });
  const r41 = (await ok("intake_draft", { ...base, kind: "requirement", title: "弱网时自动降清晰度", leads: [lr41], scope: { do: ["弱网时按网速自动降档"], not: ["手动选过的档位"] }, paths: ["src/abr/policy.ts"], issue: { mode: "link", main: 505 }, decided_reason: "就做" })).task as string;
  await ok("task_claim", { task: r41, sessionId: "sess-r41" });
  await ok("plan_submit", {
    task: r41, body: "连续两段慢就降一档；稳住 10 秒才升回；手动选过不动。", impact_paths: ["src/abr/**"], explain_html: explain("R-41-plan.html", "R-41-plan.html"),
    questions: [
      Q("q1", "网速低到所需的几倍就降档？", [["a", "1.2 倍"], ["b", "1.5 倍"]], "a", "多数时候保持高清，两成余量够应付普通抖动"),
      Q("q2", "自动降档时，要不要告诉用户？", [["a", "提示 2 秒「网络较慢，已切到标清」"], ["b", "不提示"]], "a", "用户知道变糊是网的原因"),
      Q("q3", "网速恢复后，稳住多久才升回？", [["a", "10 秒"], ["b", "30 秒"]], "a", "网好了很快回到高清"),
    ],
  }, "agent:sess-r41");
  await ok("verify_submit", {
    task: r41, explain_html: explain("R-41-verify.html", "R-43-verify.html"),
    checks: [
      { name: "连续两段慢就降一档", category: "unit", criteria: { text: "两段下载速度都低于所需 1.2 倍时降一档" }, needs_red_first: true, test_draft: "it('连续两段慢就降一档', () => {\n  // 准备\n  const abr = createAbr({ levels: [360, 720, 1080] });\n  // 操作\n  abr.onSegment({ speed: 0.8 });\n  abr.onSegment({ speed: 0.9 });\n  // 判断条件\n  expect(abr.level).toBe(720);\n});" },
      { name: "稳住 10 秒才升回", category: "unit", criteria: { text: "网速恢复后 10 秒内不升档" }, needs_red_first: true, test_draft: "it('稳住 10 秒才升回', () => {\n  const abr = createAbr();\n  abr.recover({ after: 9_000 });\n  expect(abr.level).toBe(720);\n});" },
      { name: "手动选过不动", category: "unit", criteria: { text: "用户手动选档后不自动切" } },
      { name: "地铁弱网转圈 ≤ 5 秒（iPhone）", category: "iphone", criteria: { text: "弱网脚本下转圈总时长 ≤ 5 秒" } },
      { name: "地铁弱网转圈 ≤ 5 秒（Android）", category: "android", criteria: { text: "弱网脚本下转圈总时长 ≤ 5 秒" } },
    ],
  }, "agent:sess-r41");

  /* ── R-2 弱网下首帧更快（立项卡 · 依赖 R-1） ── */
  await ok("intake_draft", {
    kind: "requirement", title: "弱网下首帧更快", leads: [L31, L33, L34],
    summary: "三处来源都在说弱网起播慢，合为 1 个任务；「首帧统计口径」拆出另记线索。",
    split_out: [{ kind: "requirement", text: "「首帧统计口径不一致：埋点从点击算，看板从加载算」" }],
    scope: { do: ["弱网时先用低清起播，3 秒内出画，再按网速升档"], not: ["首帧统计口径（已拆出）", "点播首帧（下一个任务）"] },
    priority: { level: "high", reason: "3 处来源说同一件事；客户在催；建议排 5.2.9" },
    paths: ["src/abr/startup.ts"], depends_on: [r41], issue: { mode: "create" },
    questions: [Q("s1", "点播首帧要不要一起做？", [["a", "不，下个任务"], ["b", "一起做"]], "a", "这次只管直播起播，范围小、风险可控")],
  }, "agent:sess-r45");

  /* ── B-1 iPad 横竖屏切换后画面拉伸（立项卡） ── */
  await ok("intake_draft", {
    kind: "defect", title: "iPad 横竖屏切换后画面拉伸", leads: [L36, L37], duplicates: [{ lead: L37, of: L36 }],
    summary: "L-36（#512）与 L-37（客户反馈）判为同一件事，合为 1 个缺陷。现象：iPad Air · iPadOS 18 · Safari 横竖屏切换后画面拉伸，10 次 10 次，5.2.7 起。",
    scope: { do: ["横竖屏切换后画面比例正确"], not: [] }, priority: { level: "medium", reason: "严重度 中 × 频率 必现 → 建议排 5.2.9" },
    paths: ["src/render/resize.ts"], issue: { mode: "link", main: 512 },
  }, "agent:sess-b18");

  /* ── B-2 iPhone 切到后台 20 秒再回来，画面卡住（线上回归 · 免立项 · 大档 · 等方案卡） ── */
  const lb17 = await lead("defect", "客户：iPhone 切到后台 20 秒再回来，画面卡住不动", "customer_feedback", {}, HUMAN);
  const b17 = (await ok("intake_draft", { ...base, kind: "defect", title: "iPhone 切到后台 20 秒再回来，画面卡住", leads: [lb17], severity: "online_regression", scope: { do: ["回前台后画面继续播放"], not: ["Android"] }, paths: ["src/fhls/foreground.ts"], issue: { mode: "link", main: 501 } })).task as string;
  await ok("task_claim", { task: b17, sessionId: "sess-b17" });
  await ok("defect_update", { task: b17, update: { step: "reproduce", criteria: "切到后台 20 秒再回来，3 秒内画面不动算「卡住」", result: "×10 → 7 次卡住；对照：切走 5 秒 0/10 · 切走 10 秒 0/10", scenario: "iPhone 13 · iOS 18.1 · Safari · Remote" } }, "agent:sess-b17");
  await ok("defect_update", { task: b17, update: { step: "root_cause", summary: "回到前台时播放器只看自己记的「在播」，不去重新拉；可存货已被 Safari 收走，画面停住。", location: "src/fhls/foreground.ts:142" } }, "agent:sess-b17");
  await ok("plan_submit", {
    task: b17, body: "回到前台后看最后一帧时间，旧到 3 秒就重新拉。", impact_paths: ["src/fhls/foreground*", "src/fhls/background*"], explain_html: explain("B-17-plan.html", "R-41-plan.html"),
    questions: [
      Q("q1", "回到前台后，最后一帧旧到多久就重新拉？", [["a", "3 秒"], ["b", "5 秒"]], "a", "门槛低更保险；切走 3–5 秒回来会多黑约 0.5 秒"),
      Q("q2", "重新拉的时候画面会黑约 0.5 秒，能接受吗？", [["a", "接受"], ["b", "不接受"]], "a", "只在切走超过 3 秒再回来时黑一下，比一直卡住好得多"),
    ],
  }, "agent:sess-b17");

  /* ── R-3 设置页加「关于」入口（小档 · 立项卡已确认 · 等验证卡） ── */
  const lr43 = await lead("requirement", "设置页加「关于」入口（父 issue #498 拆出）", "gitlab_issue", { source_ref: "#498" });
  const d43 = await ok("intake_draft", { ...base, kind: "requirement", title: "设置页加「关于」入口", leads: [lr43], scope: { do: ["设置列表加「关于」"], not: ["英文界面"] }, paths: ["src/ui/settings/about.ts"], issue: { mode: "link", main: 499, parent: 498 } }, "agent:sess-r43");
  await decideAll(d43.card);
  const r43 = d43.task as string;
  await ok("task_claim", { task: r43, sessionId: "sess-r43" });
  await ok("plan_submit", { task: r43, body: "设置列表末尾加「关于」，点进去显示版本号。", impact_paths: ["src/ui/settings/**"] }, "agent:sess-r43");
  await ok("verify_submit", {
    task: r43, explain_html: explain("R-43-verify.html", "R-43-verify.html"),
    checks: [
      { name: "设置列表最后一项是「关于」", category: "unit", criteria: { text: "列表末项文字为「关于」" }, needs_red_first: true, test_draft: "it('设置列表最后一项是关于', () => {\n  const list = renderSettings();\n  expect(list.items.at(-1).text).toBe('关于');\n});" },
      { name: "点进去看到版本号、返回回到设置", category: "unit", criteria: { text: "版本号可见，返回键回设置" }, needs_red_first: true },
      { name: "人工看「关于」页排版", category: "manual", when: "post_merge", criteria: { text: "浅色 / 深色 × 宽屏 / 窄屏四格" } },
    ],
  }, "agent:sess-r43");

  /* ── 一路走到实现的任务（R-4 回看拖动预览、R-5 状态栏延迟、R-6 接入文档、B-3 MP4、R-7 统计口径、B-4 回直播延迟） ── */
  async function toImplement(o: { kind: "requirement" | "defect"; title: string; paths: string[]; impact: string[]; checks: Array<Record<string, unknown>>; sess: string; issue: number; severity?: string; defect?: boolean }) {
    const l = await lead(o.kind, o.title, "conversation", { decided: true });
    const d = await ok("intake_draft", { ...base, kind: o.kind, title: o.title, leads: [l], scope: { do: [o.title], not: [] }, paths: o.paths, issue: { mode: "link", main: o.issue }, decided_reason: "就做", ...(o.severity ? { severity: o.severity } : {}) }, `agent:${o.sess}`);
    const t = d.task as string;
    await ok("task_claim", { task: t, sessionId: o.sess }, `agent:${o.sess}`);
    if (o.kind === "defect") {
      await ok("defect_update", { task: t, update: { step: "reproduce", criteria: "按现象复现", result: "×5 → 5 次", scenario: "本机冒烟 · Chrome 130" } }, `agent:${o.sess}`);
      await ok("defect_update", { task: t, update: { step: "root_cause", summary: "见方案", location: `${o.impact[0]!.replace("**", "x.ts")}:1` } }, `agent:${o.sess}`);
    }
    await ok("plan_submit", { task: t, body: `${o.title}：方案正文`, impact_paths: o.impact, explain_html: "<!doctype html><meta charset=utf-8><h1>方案图解</h1><p>演示</p>", questions: [Q("q1", "按建议做？", [["a", "按建议"], ["b", "再想想"]], "a", "演示")] }, `agent:${o.sess}`);
    const v = await ok("verify_submit", { task: t, checks: o.checks, explain_html: "<!doctype html><meta charset=utf-8><h1>验证图解</h1><p>演示</p>" }, `agent:${o.sess}`);
    void v;
    for (;;) {
      const pend = await ok("card_list", { task: t }, HUMAN);
      if (!pend.cards.length) break;
      for (const c of pend.cards) await decideAll(c.code);
    }
    await ok("round_report", { task: t, sessionId: o.sess, done: "方案与验证设计已确认" }, `agent:${o.sess}`);
    await ok("task_claim", { task: t, sessionId: `${o.sess}-impl` }, `agent:${o.sess}-impl`);
    return t;
  }

  const r38 = await toImplement({
    kind: "requirement", title: "回看拖动进度条预览缩略图", paths: ["src/core/fhls/seek.ts", "src/ui/seekbar.ts"], impact: ["src/core/fhls/seek*", "src/ui/seekbar*"], sess: "sess-r38", issue: 488,
    checks: [
      { name: "切后台再回来，缩略图还能正常出", category: "iphone", criteria: { text: "切后台 20 秒回来，2 秒内缩略图能出；5 次" } },
      { name: "拖动时缩略图跟手", category: "iphone", criteria: { text: "拖动 10 次，每次 300 毫秒内出缩略图" } },
      { name: "缩略图取不到时显示占位", category: "unit", criteria: { text: "取图失败时渲染占位，含时间文本", tests: [TEST_REF] }, needs_red_first: true, test_draft: "it('取图失败时显示占位和时间', async () => {\n  const bar = mountSeekBar({ thumbs: fakeThumbs({ fail: true }) });\n  await bar.hover(0.42);\n  expect(bar.preview()).toMatchObject({ kind: 'placeholder' });\n});" },
      { name: "Android 拖动预览正常", category: "android", criteria: { text: "拖动 10 次，每次 300 毫秒内出缩略图" } },
      { name: "回看页拖动预览（本机冒烟）", category: "local_smoke", criteria: { text: "本机打开回看页拖动 20 次，每次都出预览、控制台 0 报错" } },
      { name: "人工看 · 深色模式下占位图样式", category: "manual", when: "post_merge", criteria: { text: "深色下占位图不刺眼" } },
    ],
  });
  seedCi({ deps } as never, { mrIid: 301, head: sha("c"), pipelineId: 8812, jobId: 98812, junit: junit("pass"), testFileSha: hex64("7") });
  await ok("round_report", {
    task: r38, sessionId: "sess-r38-impl", done: "实现拖动预览；C3 单测改后绿（改前红在编译错误上）", mr_iid: 301, source_branch: "gixn/r38-thumb", head_sha: sha("c"), evidence: ["ci:mr/301"],
    review_findings: [
      { text: "缩略图缓存没有上限，长视频会占满内存", by_kind: "model", by: "GLM 审 Opus", conclusion: "fixed", fix_commit: "c3d4e5f" },
      { text: "拖动结束后没取消未完成的取图请求", by_kind: "model", by: "GLM 审 Opus", conclusion: "fixed", fix_commit: "b7e2a10" },
      { text: "缓存上限应写成配置项", by_kind: "model", by: "GLM 审 Opus", conclusion: "out_of_scope", detail: "范围外" },
      { text: "占位图的时间文本没有本地化", by_kind: "human", by: "你", conclusion: "wont_fix", detail: "播放器暂只支持中文" },
      { text: "占位图在深色模式下太亮", by_kind: "human", by: "你", conclusion: "open" },
    ],
  }, "agent:sess-r38-impl");
  await ok("task_claim", { task: r38, sessionId: "sess-r38-r4" }, "agent:sess-r38-r4");

  const r40 = await toImplement({
    kind: "requirement", title: "直播延迟显示到状态栏", paths: ["src/ui/statusbar.ts"], impact: ["src/ui/statusbar*"], sess: "sess-r40", issue: 509,
    checks: [
      { name: "状态栏显示延迟秒数", category: "unit", criteria: { text: "延迟超过 5 秒标黄" }, needs_red_first: true },
      { name: "人工看：深色下黄色可读", category: "manual", when: "post_merge", criteria: { text: "深色下黄色可读" } },
    ],
  });
  const r44 = await toImplement({ kind: "requirement", title: "更新接入文档", paths: ["docs/integration.md"], impact: ["docs/**"], sess: "sess-r44", issue: 511, checks: [{ name: "人工看文档", category: "manual", when: "post_merge", criteria: { text: "两节文字通顺" } }] });

  /* B-3：合入前通过、等合入；Android 真机申请发版关口豁免 */
  const b15 = await toImplement({
    kind: "defect", title: "MP4 音频在前的文件不能播", paths: ["src/demux/mp4.ts"], impact: ["src/demux/mp4*"], sess: "sess-b15", issue: 496,
    checks: [
      { name: "音频轨在前的 MP4 能播", category: "unit", criteria: { text: "按类型取视频轨", tests: [TEST_REF] } },
      { name: "Android 播放音频在前文件", category: "android", when: "post_merge", criteria: { text: "Android 上 3 个样例都能播" } },
    ],
  });
  seedCi({ deps } as never, { mrIid: 298, head: sha("b"), pipelineId: 8701, jobId: 98701, junit: junit("pass"), testFileSha: hex64("5") });
  await ok("round_report", { task: b15, sessionId: "sess-b15-impl", done: "按类型取视频轨；合入前全过", mr_iid: 298, source_branch: "gixn/b15-mp4", head_sha: sha("b"), evidence: ["ci:mr/298"] }, "agent:sess-b15-impl");
  await ok("gate_check", { mr_iid: 298 }, "agent:sess-b15-impl");

  /* R-7：一路到已验收 */
  const r36 = await toImplement({ kind: "requirement", title: "播放统计改用媒体起点", paths: ["src/stats/origin.ts"], impact: ["src/stats/**"], sess: "sess-r36", issue: 480, checks: [{ name: "统计改读媒体起点", category: "unit", criteria: { text: "起点 = 媒体起点", tests: [TEST_REF] } }, { name: "iPhone 统计数字正确", category: "iphone", when: "post_merge", criteria: { text: "iPhone 上统计数字与媒体时间一致" } }] });
  seedCi({ deps } as never, { mrIid: 296, head: sha("a"), pipelineId: 8601, jobId: 98601, junit: junit("pass"), testFileSha: hex64("4") });
  await ok("round_report", { task: r36, sessionId: "sess-r36-impl", done: "统计改读媒体起点；第 1 个实现轮就过合入前", mr_iid: 296, source_branch: "gixn/r36-origin", head_sha: sha("a"), evidence: ["ci:mr/296"] }, "agent:sess-r36-impl");
  await ok("gate_check", { mr_iid: 296 }, "agent:sess-r36-impl");
  ports.gitlab.seedMr(GL_PATH, { iid: 296, sha: sha("a"), state: "merged", merged_at: new Date(Date.now() - 6 * 86400000).toISOString(), title: "播放统计改用媒体起点" });

  /* B-4 回直播后延迟数字为负：合入后溯源 → 归因卡 */
  const b14 = await toImplement({ kind: "defect", title: "回直播后延迟数字为负", paths: ["src/player/switch/live.ts"], impact: ["src/player/switch/**"], sess: "sess-b14", issue: 470, severity: "online_regression", checks: [{ name: "回直播后延迟数字不为负", category: "unit", criteria: { text: "切回直播后 delayMs ≥ 0", tests: [TEST_REF] } }] });
  seedCi({ deps } as never, { mrIid: 295, head: sha("9"), pipelineId: 8501, jobId: 98501, junit: junit("pass"), testFileSha: hex64("3") });
  await ok("round_report", { task: b14, sessionId: "sess-b14-impl", done: "回直播时同步统计起点", mr_iid: 295, source_branch: "gixn/b14-live-delay", head_sha: sha("9"), evidence: ["ci:mr/295"] }, "agent:sess-b14-impl");
  await ok("gate_check", { mr_iid: 295 }, "agent:sess-b14-impl");
  ports.gitlab.seedMr(GL_PATH, { iid: 295, sha: sha("9"), state: "merged", merged_at: new Date(Date.now() - 86400000).toISOString(), title: "回直播后延迟数字为负" });
  await reconcileAll(deps, {}, { project: "h5player" });
  ports.gitlab.seedMr(GL_PATH, { iid: 262, sha: sha("7"), state: "merged", merged_at: "2026-10-20T00:00:00Z", title: "R-29 回直播按钮" });
  const commit = ports.gitlab.seedCommit(GL_PATH, { id: sha("7"), title: "回直播按钮" }, [262]);
  ports.gitlab.seedBlame(GL_PATH, "src/player/switch/live.ts", "main", [{ commit, start: 40, end: 60 }]);
  await q("update task set stage = 'plan' where code = $1", [b14]); // 演示：把溯源放在已合入之后（trace 只在方案格可记）
  await ok("trace", { task: b14, file: "src/player/switch/live.ts", line: 52 }, "agent:sess-b14-impl");
  await ok("attribution_propose", { task: b14, category: "missing_check", note: "当时只有单测「切回直播」，没查统计数字；建议新规则 src/player/switch/** → iPhone 真机 + ↺B-14", rule: { paths: ["src/player/switch/**"], must_have: [{ category: "iphone" }] } }, "agent:sess-b14-impl");
  await q("update task set stage = 'done' where code = $1", [b14]);

  /* B-5 Android 切清晰度偶发黑屏：观测中 */
  const lb16 = await lead("defect", "客户反馈：Android 切清晰度时偶发黑屏 1 秒", "customer_feedback", {}, HUMAN);
  const d16 = await ok("intake_draft", { ...base, kind: "defect", title: "Android 切清晰度时偶发黑屏 1 秒", leads: [lb16], scope: { do: ["切清晰度不黑屏"], not: [] }, paths: ["src/player/quality.ts"], issue: { mode: "link", main: 507 } }, "agent:sess-b16");
  await ok("card_decide", { card: d16.card, decision: "confirm", via: "chat", humanQuote: "立项，中档" }, "agent:sess-b16");
  await ok("task_claim", { task: d16.task, sessionId: "sess-b16" }, "agent:sess-b16");
  await ok("defect_update", { task: d16.task, update: { step: "reproduce", criteria: "切清晰度后画面黑超过 0.5 秒算复现", result: "20 次 0 次黑屏", scenario: "Pixel 7 · Chrome 130 · Remote", reproduced: false } }, "agent:sess-b16");
  await ok("defect_update", { task: d16.task, update: { step: "observing", reason: "Remote 上 20 次复现不了", observation: "线上埋点：黑屏超过 500 毫秒时记录档位、缓冲和设备" } }, "agent:sess-b16");
  await ok("round_report", { task: d16.task, sessionId: "sess-b16", done: "Remote 上 20 次 0 次黑屏；加了线上观测埋点，等下次出现" }, "agent:sess-b16");

  /* ── 审批卡 · 规则变更（智能体提）、绕过卡、发版与豁免 ── */
  await ok("rule_upsert", { paths: ["src/render/**"], must_have: [{ category: "android" }, { category: "regression", scenario: "B-11" }], tier: "medium", reason: "B-11「首帧黑屏」修好后留下的回归场景 ↺B-11 没有规则可挂；不挂的话以后改 src/render/** 不会再跑它" }, "agent:sess-b11");
  ports.gitlab.seedMr(GL_PATH, { iid: 299, sha: sha("e"), state: "merged", merged_at: new Date(Date.now() - 20 * 3600000).toISOString(), title: "调整播放器默认音量", author: { username: "dev-a" } } as never);
  ports.gitlab.seedMrChanges(GL_PATH, 299, ["src/ui/volume/default.ts", "src/ui/volume/slider.ts"]);
  await ok("gate_bypass_scan", {}, HUMAN);

  const CANDIDATE = w2.buildHashOf([{ path: "h5player.js", sha256: "5".repeat(64) }, { path: "h5player.wasm", sha256: "d".repeat(64) }]);
  await ok("release_create", { version: "5.2.8", candidate_fingerprint: CANDIDATE, candidate_label: "rc2", candidate_built_at: new Date(Date.now() - 3 * 3600000).toISOString(), tasks: [r38, b15, r36, r40, b17, d16.task] }, HUMAN);
  await ok("release_create", { version: "5.2.9", candidate_fingerprint: w2.buildHashOf([{ path: "h5player.js", sha256: "9".repeat(64) }]), candidate_label: "rc0", tasks: [r41, r43, b14] }, HUMAN);
  await ok("release_waiver_request", { version: "5.2.8", task: b15, check: "C2", reason: "只影响 iOS 封装：音频在前的文件只出现在 iOS 录制的回看里" }, "agent:sess-b15-impl");

  /* ── 需要留意（对账提醒；演示直接写，真实由定时对账生成）与等待时长 ── */
  const rem = async (task: string, kind: string, detail: string) =>
    q(`insert into reminder(project_id, kind, task_id, detail, dedupe_key, first_seen, last_seen) select t.project_id, $2, t.id, $3::jsonb, $2 || ':' || t.code, now(), now() from task t where t.code = $1`, [task, kind, JSON.stringify({ task, text: detail })]);
  await rem(r38, "maybe_stale", "main 上 !303 改了 src/core/fhls/seek.ts，在方案 v1 写的影响范围内");
  await rem(r40, "stuck", "第 2 轮 实现 · 最后一次汇报超过 6 小时");
  await rem(r44, "unpushed", "分支 gixn/r44-docs 有 2 个提交（4a1c、4a2e），没有合入请求，超过 24 小时");
  await q(`update round set claimed_at = now() - interval '7 hours', renewed_at = now() - interval '7 hours' where ended_at is null and task_id = (select id from task where code = $1)`, [r40]);
  const ages: Record<string, number> = { plan_verify: 120, intake: 60, plan: 40, verify: 10, approval: 180, attribution: 1440, bypass: 1210 };
  const cards = (await q(`select id, type, no from card where status = 'pending' order by no`)).rows;
  let i = 0;
  for (const c of cards) await q(`update card set created_at = now() - make_interval(mins => $2) where id = $1`, [c.id, (ages[c.type] ?? 30) + i++ * 7]);
  void REMOTE_DIR;
  void REMOTE_REG;
  return { cards: cards.length };
}

const s = await seed();
const count = (await q("select (select count(*) from task) t, (select count(*) from lead) l, (select count(*) from card where status='pending') k, (select count(*) from rule) r")).rows[0];
console.log(`演示数据：任务 ${count.t} · 线索 ${count.l} · 待确认卡 ${count.k}（seed ${s.cards}）· 规则 ${count.r} · schema ${schema}`);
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
