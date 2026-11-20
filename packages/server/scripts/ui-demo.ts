#!/usr/bin/env node
/**
 * 客户端界面演示实例：独立 schema（默认 gix3_test 库的 w5demo）+ 假 GitLab / 假 Remote / 假本机冒烟，
 * 用工具调用（少量状态用 SQL 直插）按新流程造出审阅页 S1–S14 里的多数情况（任务 = issue）、发问两种、立项卡、审批卡、绕过卡、规则、发版，再起 HTTP 服务（界面第 4 版）。
 * 不读写 ~/.gix3：GIX3_HOME 必须显式给（令牌、图解都放那里）。
 *
 *   GIX3_HOME=<临时目录> node scripts/ui-demo.ts [--port 7339] [--schema k4demo] [--seed-only]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTools, createPool, defaultCoreConfig, dropSchema, invokeTool, migrate, reconcileAll, runWrite, upsertProject, w2, type Actor, type ServiceDeps } from "@gix3/core";
import { createFakePorts, minimalExplainHtml, TEST_DATABASE_URL } from "@gix3/core/testing";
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
const schema = arg("schema", "k4demo");
const dbUrl = process.env.GIX3_DATABASE_URL ?? TEST_DATABASE_URL;
const cfg = loadConfig({ ...process.env, GIX3_PORT: String(port) }, { ensureToken: true });

await dropSchema(dbUrl, schema);
await migrate(dbUrl, schema);
const db = createPool({ connectionString: dbUrl, schema, max: 8 });
const ports = createFakePorts();
const clock = { now: new Date(), fixed: false };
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

/* ── 图解：原型第 4 版的样例（work2/gix-ui-v2-20261113/explain/<issue>.html，带 #gix-explain 数据块与高度回报）；没有就用一段最简 HTML ── */
const PROTO = "/Users/techbosch/Documents/work2/gix-ui-v2-20261113/explain";
const explain = (name: string) => {
  const p = path.join(PROTO, name);
  return existsSync(p) ? readFileSync(p, "utf8") : `<!doctype html><meta charset="utf-8"><p>${name}（演示：本机没有原型图解样例）</p>`;
};
const summaryOf = (html: string, fallback: string) => {
  const m = /<script[^>]*id="gix-explain"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  try {
    return m ? (JSON.parse(m[1]!).summary as string) || fallback : fallback;
  } catch {
    return fallback;
  }
};
void HERE;

/**
 * 没有原型样例的任务，用 #511 的一屏版当模板换字（标题、一句话、改前改后、怎么证明、数据块），让图解核对能过。
 * 改前改后图换成两个方框各一行字；数据块不列检查项（编号由 GIX 分配，避免引用对不上）。
 */
function oneScreen(o: { issue: number; type: string; title: string; summary: string; before: string; after: string; proof: string; scope: string[] }) {
  let h = explain("511.html");
  if (!h.includes('id="gix-explain"')) return `<!doctype html><meta charset="utf-8"><p>${o.summary}</p>`;
  const svg = `<svg viewBox="0 0 720 120" role="img" aria-label="改前改后"><text class="t tl tr bold" x="10" y="20">改前</text><rect class="bx" x="10" y="30" width="320" height="80" rx="10"/><text class="t ts" x="26" y="76">${o.before}</text><line class="ln" x1="340" y1="70" x2="384" y2="70" marker-end="url(#ah)"/><text class="t tl tg bold" x="390" y="20">改后</text><rect class="bx" x="390" y="30" width="320" height="80" rx="10"/><text class="t ts tb bold" x="406" y="76">${o.after}</text></svg>`;
  h = h.replace(/<title>#511 图解<\/title>/, `<title>#${o.issue} 图解</title>`)
    .replace(/<span>#511<\/span>/, `<span>#${o.issue}</span>`)
    .replace(/<span class="tag blue">需求<\/span>/, o.type === "缺陷" ? '<span class="tag red">缺陷</span>' : '<span class="tag blue">需求</span>')
    .replace(/<h1 data-nocount>更新接入文档<\/h1>/, `<h1 data-nocount>${o.title}</h1>`)
    .replace(/<p class="verdict" data-part="summary">[\s\S]*?<\/p>/, `<p class="verdict" data-part="summary">${o.summary}</p>`)
    .replace(/<svg viewBox="0 0 720 196"[\s\S]*?<\/svg>/, svg)
    .replace(/(<p class="proofline" data-part="proof"><span class="k">怎么证明的<\/span><span>)[\s\S]*?(<\/span><\/p>)/, `$1${o.proof}$2`);
  const m = /(<script type="application\/json" id="gix-explain">)([\s\S]*?)(<\/script>)/.exec(h)!;
  const d = JSON.parse(m[2]!);
  Object.assign(d, { issue: o.issue, type: o.type, title: o.title, summary: o.summary, checks: [], refs: [], scope_files: o.scope });
  return h.replace(m[0], `${m[1]}\n${JSON.stringify(d, null, 2)}\n${m[3]}`);
}

/** 演示时钟：造数据时按「多少分钟前」拨，造完回到真实时间（时间线、已等多久才有真实的先后） */
const ago = (min: number) => {
  clock.now = new Date(Date.now() - min * 60000);
};
deps.now = () => (clock.fixed ? clock.now : new Date());

const MP_PATH = "lsst/lss/backend/media-platform";
/** 在假 GitLab 上灌一条流水线 + junit（任意项目路径；seedCi 只认 h5player） */
function ciAt(gl: string, o: { mrIid: number; head: string; pipelineId: number; jobId: number; pass: boolean; testFileSha: string }) {
  const g = ports.gitlab;
  const xml = junit(o.pass ? "pass" : "assertion");
  g.seedMr(gl, { iid: o.mrIid, sha: o.head, source_branch: `feat/${o.mrIid}` });
  g.seedPipeline(gl, { id: o.pipelineId, sha: o.head, ref: `refs/merge-requests/${o.mrIid}/head`, status: o.pass ? "success" : "failed", web_url: "", created_at: clock.now.toISOString() }, [
    { id: o.jobId, name: "test", stage: "test", status: o.pass ? "success" : "failed", pipeline_id: o.pipelineId, sha: o.head, web_url: "", finished_at: clock.now.toISOString(), failure_reason: o.pass ? null : "script_failure" },
  ]);
  g.seedArtifact(gl, o.jobId, "reports/junit.xml", xml);
  g.seedFile(gl, o.head, TEST_REF.split(" › ")[0]!, o.testFileSha);
}

/**
 * K4：按新流程造出审阅页 S1–S14 里尽量多的情况（V4-SPEC Z3）：
 * S1 #505 门绿 · S2 #501 测试改过 + 问过 1 次 · S3 #498 合入后由人看 · S4 #511 规则不要求检查 · S5/S8 #488 缺证据 + 意见没结论 ·
 * S6 media-platform#509 未通过 · S7 #496 改到图解外 · S9 #521 依赖没合入 · S11 #470 已合入 · S12 #507 图解没过核对 · S14 #520 进行中（发问停着等）；
 * 发问两种（#520 停着等、#521 先按建议做）、立项卡一张、审批卡两张（含归因）、绕过卡一张、发版 5.2.8。
 */
async function seed() {
  clock.fixed = true;
  ago(26 * 60);
  await runWrite(db, { kind: "system", id: "ui-demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "h5player", gitlab_path: GL_PATH }));
  await runWrite(db, { kind: "system", id: "ui-demo" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: "media-platform", gitlab_path: MP_PATH }));
  const issue = (iid: number, title: string, labels: string[] = [], gl = GL_PATH) => ports.gitlab.seedIssue(gl, { iid, title, labels, description: `${title}（演示 issue 原文）` });
  issue(470, "回直播后延迟数字为负", ["bug"]);
  issue(488, "回看拖动进度条预览缩略图");
  issue(496, "MP4 音频在前的文件不能播", ["bug"]);
  issue(498, "设置页加「关于」入口");
  issue(501, "iPhone 切到后台 20 秒再回来，画面卡住", ["bug"]);
  issue(505, "弱网时自动降清晰度");
  issue(507, "Android 切清晰度偶发黑屏", ["bug"]);
  issue(511, "更新接入文档");
  issue(512, "iPad 横竖屏切换后画面拉伸", ["bug"]);
  issue(520, "Safari 17 下音量记忆失效", ["bug"]);
  issue(521, "弱网下首帧更快");
  issue(509, "直播延迟显示到状态栏", [], MP_PATH);

  /* ── 回归场景与规则（人手写，直接生效） ── */
  await ok("scenario_upsert", { code: "#407", name: "长暂停恢复", smoke_case: { cases: ["b07-long-pause"] } }, HUMAN);
  await ok("scenario_upsert", { code: "#411", name: "首帧 1 秒内出画", smoke_case: { cases: ["b11-first-frame"] } }, HUMAN);
  const R = (paths: string[], must: Array<{ category: string; scenario?: string }>, run_when = "pre_merge", reason = "手写", project = "h5player") =>
    ok("rule_upsert", { project, paths, must_have: must, run_when, reason }, HUMAN);
  await R(["src/core/fhls/**"], [{ category: "iphone" }, { category: "android" }, { category: "local_smoke" }]);
  await R(["src/fhls/background*", "src/fhls/foreground*"], [{ category: "iphone" }, { category: "regression", scenario: "#407" }], "pre_merge", "后台恢复两次漏网，必须真机 + 回归场景");
  await R(["src/abr/**"], [{ category: "unit" }]);
  await R(["src/ui/**"], [{ category: "manual" }], "post_merge", "界面改动合入后人看");
  await R(["src/demux/**"], [{ category: "unit" }]);
  await R(["web/**"], [{ category: "unit" }], "pre_merge", "手写", "media-platform");

  /* ── 线索：没 issue 的出立项卡 ── */
  const lead = async (kind: string, text: string, source_type: string, o: Record<string, unknown> = {}, actor = "agent:sess-notes") =>
    (await ok("lead_record", { kind, text, source_type, ...o }, actor)).code as string;
  const L1 = await lead("requirement", "「首帧统计口径不一致：埋点从点击算，看板从加载算」", "during_work", { source_ref: "#521 执行中发现" });
  await lead("defect", "「弹幕层会挡住字幕」", "meeting", { source_ref: "周会纪要 11-12" });
  await lead("requirement", "接入文档评审：「缺少低延迟直播参数说明」", "document", {}, HUMAN);

  // P4：人先建任务再让智能体领（智能体 task_claim 顺手建的算「智能体自建」，演示里只留 #543 一个）
  const claim = async (iid: number, sess: string, project = "h5player") => {
    await ok("task_open", { project, task: `#${iid}` }, HUMAN).catch(() => null);
    return ok("task_claim", { project, task: `#${iid}`, sessionId: sess }, `agent:${sess}`);
  };
  const ms = (iid: number, sess: string, name: string, note?: string, project = "h5player") => ok("milestone", { project, task: `#${iid}`, sessionId: sess, name, note }, `agent:${sess}`);
  const plan = (iid: number, sess: string, body: string, impact: string[], html: string, rejected: Array<{ option: string; why: string }> = [], project = "h5player") =>
    ok("plan_submit", { project, task: `#${iid}`, body, summary: summaryOf(html, body), impact_paths: impact, explain_html: html, rejected }, `agent:${sess}`);
  const checks = (iid: number, sess: string, list: Array<Record<string, unknown>>, project = "h5player") => ok("checks_upsert", { project, task: `#${iid}`, checks: list }, `agent:${sess}`);
  const unit = (name: string, text: string) => ({ name, category: "unit", criteria: { text, tests: [TEST_REF] } });
  const report = (iid: number, sess: string, mr: number, head: string, extra: Record<string, unknown> = {}, project = "h5player") =>
    ok("round_report", { project, task: `#${iid}`, sessionId: sess, done: "实现并建合入请求", mr_iid: mr, head_sha: head, evidence: [`ci:mr/${mr}`], ...extra }, `agent:${sess}`);
  const judge = (mr: number, sess: string, project = "h5player") => ok("gate_check", { project, mr_iid: mr }, `agent:${sess}`);
  const trail = (iid: number, sess: string, model: string, minutes: number, out: number, cny: number, project = "h5player") =>
    ok("trail_report", { project, task: `#${iid}`, session_id: `${sess}-cc`, executor: "claude_code", model, started_at: new Date(clock.now.getTime() - minutes * 60000).toISOString(), ended_at: clock.now.toISOString(), input_tokens: out * 6, output_tokens: out, cost_cny: cny, transcript_path: `~/.claude/projects/demo/${sess}.jsonl`, summary: `#${iid} 的一段执行（演示）`, source: "manual" }, `agent:${sess}`).catch(() => null);

  /** 按图解数据块里的检查项建检查项（编号、名字对上，图解核对的「引用」才过）；真机 / 冒烟 / 人工看放到合入后验（演示里没有真机证据） */
  const KIND: Record<string, string> = { 自动测试: "unit", 本机冒烟: "local_smoke", "iPhone 真机": "iphone", "Android 真机": "android", 弱网真机: "iphone", 人工看: "manual" };
  const checksFromExplain = (iid: number, sess: string, html: string) => {
    const m = /<script[^>]*id="gix-explain"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    const list = m ? (JSON.parse(m[1]!).checks as Array<{ id: string; name: string; kind: string }>) : [];
    if (!list.length) return Promise.resolve(null);
    // 新检查项由 GIX 按顺序分配编号（C1、C2…），按图解里的编号排好再交
    const sorted = list.slice().sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
    return checks(iid, sess, sorted.map((c) => {
      const cat = KIND[c.kind] ?? "manual";
      return cat === "unit" ? { ...unit(c.name, c.name), needs_red_first: iid === 501 } : { name: c.name, category: cat, when: "post_merge", criteria: { text: c.name } };
    }));
  };

  // S11 #470 已合入 → 完成；之后溯源 → 审批卡 · 规则变更（归因）
  ago(25 * 60);
  await claim(470, "sess-470");
  await ms(470, "sess-470", "复现完成", "回看 10 次后回直播，延迟 3 次为负");
  await checks(470, "sess-470", [unit("回直播后延迟数字不为负", "切回直播后 delayMs ≥ 0")]);
  await plan(470, "sess-470", "回直播后延迟从直播画面的时间算。", ["src/player/switch/clock.ts"], oneScreen({ issue: 470, type: "缺陷", title: "回直播后延迟数字为负", summary: "回直播后，延迟改从直播画面的时间算，不再从页面打开时算；延迟不再出现负数。", before: "延迟从页面打开时算，会出现负数", after: "延迟从直播画面的时间算", proof: "自动测试：回直播后延迟数字不小于零。", scope: ["src/player/switch/clock.ts"] }));
  ago(24 * 60);
  seedCi({ deps } as never, { mrIid: 295, head: sha("9"), pipelineId: 8501, jobId: 98501, junit: junit("pass"), testFileSha: hex64("3") });
  await report(470, "sess-470", 295, sha("9"));
  await judge(295, "sess-470");
  await trail(470, "sess-470", "claude-opus", 160, 52000, 6.4);
  ports.gitlab.seedMr(GL_PATH, { iid: 295, sha: sha("9"), state: "merged", merged_at: new Date(Date.now() - 22 * 3600000).toISOString(), title: "回直播后延迟数字为负" });
  await reconcileAll(deps, {}, { project: "h5player" });
  ports.gitlab.seedMr(GL_PATH, { iid: 262, sha: sha("7"), state: "merged", merged_at: "2026-10-20T00:00:00Z", title: "回直播按钮" });
  const commit = ports.gitlab.seedCommit(GL_PATH, { id: sha("7"), title: "回直播按钮" }, [262]);
  ports.gitlab.seedBlame(GL_PATH, "src/player/switch/live.ts", "main", [{ commit, start: 40, end: 60 }]);
  ago(21 * 60);
  await ok("trace", { task: "#470", file: "src/player/switch/live.ts", line: 52 }, "agent:sess-470");
  await ok("attribution_propose", { task: "#470", category: "missing_check", note: "当时只有单测，没查真机上回直播的延迟数字", rule: { paths: ["src/player/switch/**"], must_have: [{ category: "iphone" }] } }, "agent:sess-470");

  // S7 #496 门绿，但改到了图解没提的地方；一条审核意见不改
  ago(22 * 60);
  await claim(496, "sess-496");
  await ms(496, "sess-496", "复现完成", "3 个声音在前的样本都打不开");
  const h496 = explain("496.html");
  await checksFromExplain(496, "sess-496", h496);
  await plan(496, "sess-496", "读文件头时按类型找画面那一路，不再固定取第一路。", ["src/demux/mp4/demuxer.ts"], h496);
  ago(21 * 60);
  seedCi({ deps } as never, { mrIid: 298, head: sha("4"), pipelineId: 8602, jobId: 98602, junit: junit("pass"), testFileSha: hex64("4") });
  ports.gitlab.seedMrChanges(GL_PATH, 298, ["src/demux/mp4/demuxer.ts", "src/demux/mp4/box.ts", "test/demux/mp4.test.ts"]);
  await report(496, "sess-496", 298, sha("4"), {
    review_findings: [
      { text: "读文件头的循环里，找不到画面那一路时要不要报错", by_kind: "human", by: "演示审阅人", conclusion: "wont_fix", detail: "保持原来静默跳过；报错会让只有声音的旧文件直接播不了" },
      { text: "按类型找画面那一路时，先比类型再比编号", by_kind: "human", by: "演示审阅人", conclusion: "fixed", fix_commit: sha("4") },
    ],
  });
  await judge(298, "sess-496");
  await trail(496, "sess-496", "claude-opus", 90, 21000, 4.2);

  // S2 #501 缺陷 · 大版 · 问过你 1 次 · 测试第一次失败后被改过 · 门绿
  ago(20 * 60);
  await claim(501, "sess-501");
  await ms(501, "sess-501", "复现完成", "切后台 20 秒 ×10 → 7 次卡住");
  const h501v1 = explain("501-v1.html");
  await plan(501, "sess-501", "回前台把等画面的时间从 5 秒拉长到 15 秒。", ["src/player/resume/foreground.ts"], h501v1);
  ago(19 * 60);
  const a501 = await ok("ask_human", { task: "#501", sessionId: "sess-501", question: "重新拉取会黑约 0.5 秒，能不能接受？", context: "回到前台后看最后一帧，旧于 3 秒就重新拉取；重新拉取时画面会黑约 0.5 秒。", options: [{ id: "a", label: "接受" }, { id: "b", label: "不接受，改成先显示最后一帧再换" }], suggestion: { option: "a", reason: "黑 0.5 秒比卡住好得多" }, why_human: "黑屏与卡住之间的体验取舍", mode: "blocking" }, "agent:sess-501");
  ago(18 * 60 + 45);
  await ok("card_decide", { card: a501.card, decision: "confirm", answers: { q: "a" }, text: "接受", via: "ui" }, HUMAN);
  const h501 = explain("501.html");
  await checksFromExplain(501, "sess-501", h501);
  await plan(501, "sess-501", "回到前台时看画面动没动：最后一帧旧于 3 秒就重新拉取。", ["src/player/resume/foreground.ts"], h501, [{ option: "把等画面的时间拉长到 15 秒", why: "复现后发现多等也不会自己好" }]);
  ago(18 * 60);
  seedCi({ deps } as never, { mrIid: 307, head: sha("1"), pipelineId: 8701, jobId: 98701, junit: junit("assertion"), testFileSha: hex64("1") });
  await report(501, "sess-501", 307, sha("1"));
  await judge(307, "sess-501").catch(() => null);
  ago(17 * 60);
  await claim(501, "sess-501");
  seedCi({ deps } as never, { mrIid: 307, head: sha("2"), pipelineId: 8702, jobId: 98702, junit: junit("pass"), testFileSha: hex64("2") });
  ports.gitlab.seedMrChanges(GL_PATH, 307, ["src/player/resume/foreground.ts", "src/fhls/__tests__/foreground.test.ts"]);
  await report(501, "sess-501", 307, sha("2"), { review_findings: [{ text: "3 秒这个门槛写成常量，别散在两处", by_kind: "human", by: "演示审阅人", conclusion: "fixed", fix_commit: sha("2") }] });
  await judge(307, "sess-501");
  await trail(501, "sess-501", "claude-opus", 100, 61000, 18.0);

  // S3 #498 一屏版 · 合入后由人看
  ago(80);
  await claim(498, "sess-498");
  const h498 = explain("498.html");
  await checksFromExplain(498, "sess-498", h498);
  await plan(498, "sess-498", "设置列表最后加「关于」。", ["src/ui/settings/list.ts", "src/ui/settings/about.ts"], h498);
  ago(70);
  seedCi({ deps } as never, { mrIid: 304, head: sha("5"), pipelineId: 8801, jobId: 98801, junit: junit("pass"), testFileSha: hex64("5") });
  ports.gitlab.seedMrChanges(GL_PATH, 304, ["src/ui/settings/list.ts", "src/ui/settings/about.ts"]);
  await report(498, "sess-498", 304, sha("5"));
  await judge(304, "sess-498");
  await trail(498, "sess-498", "glm-5", 25, 4000, 0.8);

  // S4 #511 只改文档 · 规则不要求检查
  ago(40);
  await claim(511, "sess-511");
  const h511 = explain("511.html");
  await plan(511, "sess-511", "接入文档补两个设置项。", ["docs/integration.md"], h511);
  ago(30);
  ports.gitlab.seedMr(GL_PATH, { iid: 305, sha: sha("6"), source_branch: "docs/511" });
  ports.gitlab.seedMrChanges(GL_PATH, 305, ["docs/integration.md"]);
  await ok("round_report", { task: "#511", sessionId: "sess-511", done: "改文档", mr_iid: 305, head_sha: sha("6") }, "agent:sess-511");
  await judge(305, "sess-511");

  // S1 #505 需求 · 标准版 · 门绿 · 没什么要留意
  ago(130);
  await claim(505, "sess-505");
  await ms(505, "sess-505", "看完代码", "降档逻辑在 src/abr/controller.ts");
  const h505 = explain("505.html");
  await checksFromExplain(505, "sess-505", h505);
  await plan(505, "sess-505", "连续两段慢就降一档；稳住 10 秒才升回；手动选过不动。", ["src/abr/controller.ts"], h505, [{ option: "按平均网速降档", why: "反应太慢" }]);
  ago(120);
  seedCi({ deps } as never, { mrIid: 306, head: sha("c"), pipelineId: 8812, jobId: 98812, junit: junit("pass"), testFileSha: hex64("7") });
  ports.gitlab.seedMrChanges(GL_PATH, 306, ["src/abr/controller.ts", "test/abr/controller.test.ts"]);
  await report(505, "sess-505", 306, sha("c"), { review_findings: [{ text: "降档前要排除只慢一段的偶发情况", by_kind: "human", by: "演示审阅人", conclusion: "fixed", fix_commit: sha("c") }] });
  await judge(306, "sess-505");
  await trail(505, "sess-505", "claude-opus", 130, 48000, 14.2);

  // S5 / S8 #488 门红：缺真机与冒烟证据 + 一条你的意见没结论
  ago(320);
  await claim(488, "sess-488");
  await plan(488, "sess-488", "拖动时停 0.2 秒就取缩略图，取不到显示灰色占位。", ["src/core/fhls/thumb.ts", "src/ui/seekbar/preview.ts"], oneScreen({ issue: 488, type: "需求", title: "回看拖动进度条预览缩略图", summary: "拖动进度条时停 0.2 秒就显示那一刻的缩略图，取不到时显示灰色占位和时间。", before: "拖动时只有时间数字", after: "停 0.2 秒出缩略图，取不到显示占位", proof: "自动测试验占位；iPhone、Android 真机和本机冒烟验出图速度。", scope: ["src/core/fhls/thumb.ts", "src/ui/seekbar/preview.ts"] }));
  await checks(488, "sess-488", [unit("取不到时显示灰色占位 + 时间", "取图失败时渲染占位")]);
  ago(260);
  seedCi({ deps } as never, { mrIid: 301, head: sha("d"), pipelineId: 8813, jobId: 98813, junit: junit("pass"), testFileSha: hex64("8") });
  ports.gitlab.seedMrChanges(GL_PATH, 301, ["src/core/fhls/thumb.ts", "src/ui/seekbar/preview.ts"]);
  await report(488, "sess-488", 301, sha("d"), {
    review_findings: [
      { text: "缩略图缓存没有上限", by_kind: "human", by: "演示审阅人", conclusion: "fixed", fix_commit: "c3d4e5f" },
      { text: "占位图在深色模式下太亮", by_kind: "human", by: "演示审阅人", conclusion: "open" },
    ],
  });
  await judge(301, "sess-488");
  ago(40);
  await claim(488, "sess-488");
  await ms(488, "sess-488", "补 iPhone 真机证据", "Remote 作业排队中");
  await trail(488, "sess-488", "glm-5", 320, 70000, 18.6);

  // S6 media-platform#509 门红 · 有未通过
  ago(7 * 60);
  await claim(509, "sess-509", "media-platform");
  await plan(509, "sess-509", "状态栏右侧显示直播延迟秒数，每秒刷新。", ["web/statusbar/latency.tsx"], oneScreen({ issue: 509, type: "需求", title: "直播延迟显示到状态栏", summary: "状态栏右侧显示直播延迟秒数，每秒刷新。", before: "状态栏不显示延迟", after: "右侧显示延迟秒数，每秒刷新", proof: "自动测试：延迟数字每秒刷新。", scope: ["web/statusbar/latency.tsx"] }), [], "media-platform");
  await checks(509, "sess-509", [{ code: "C1", ...unit("延迟数字每秒刷新", "10 秒内刷新 10 次") }], "media-platform");
  ciAt(MP_PATH, { mrIid: 88, head: sha("a"), pipelineId: 9120, jobId: 99120, pass: false, testFileSha: hex64("a") });
  ports.gitlab.seedMrChanges(MP_PATH, 88, ["web/statusbar/latency.tsx"]);
  await report(509, "sess-509", 88, sha("a"), {}, "media-platform");
  await judge(88, "sess-509", "media-platform").catch(() => null);
  await claim(509, "sess-509", "media-platform");
  await ms(509, "sess-509", "修窄屏换行", undefined, "media-platform");

  // S14 #520 进行中 · 还没建合入请求 · P2：中途在对话里问人，GIX 只记「停在对话里等你回答 · 等了多久 · 去哪里答」
  ago(40);
  await claim(520, "sess-520");
  await ok("plan_submit", { task: "#520", sessionId: "sess-520", phase: "start", intent: { readiness: "ready", reason: "issue 写清了现象", line: "Safari 17 下调过的音量刷新后还在", statements: [
    { part: "now", text: "Safari 17 下调了音量，刷新后变回默认", source: { kind: "issue", ref: "#520" } },
    { part: "goal", text: "Safari 17 下调过的音量刷新后还在", source: { kind: "issue", ref: "#520" } },
    { part: "done", text: "Safari 17 调音量后刷新 ×5 都还是调过的音量", source: { kind: "issue", ref: "#520" } },
  ] } }, "agent:sess-520");
  await ms(520, "sess-520", "复现中", "Safari 17.4 普通窗口与隐私窗口各试 6 次都记住了");
  ago(25);
  await ok("chat_wait", { task: "#520", session_id: "sess-520", state: "waiting", question: "复现不了：要不要先加日志观察，还是你提供复现环境？", where: { who: "dev-a 的 MacBook", executor: "claude_code", session_name: "h5player#520 复现" } }, "agent:sess-520");

  // S9 #521 依赖 #505 没合入 · 发问先按建议做
  ago(75);
  await ok("task_open", { task: "#521", depends_on: ["#505"] }, HUMAN);
  await claim(521, "sess-521");
  await ok("ask_human", { task: "#521", sessionId: "sess-521", question: "低清起播用 360p 还是 480p？", context: "起播先用低清再升档。360p 出画快约 0.6 秒，但前 3 秒画面明显糊；480p 慢约 0.3 秒、清楚不少。", options: [{ id: "a", label: "360p" }, { id: "b", label: "480p" }], suggestion: { option: "a", reason: "出画最快" }, why_human: "两个都能 3 秒内出画，差别在前 3 秒清不清楚，是体验取舍", mode: "proceeding" }, "agent:sess-521");
  await plan(521, "sess-521", "弱网时先用 360p 起播，3 秒内出画，再按网速往上升。", ["src/abr/startup.ts"], oneScreen({ issue: 521, type: "需求", title: "弱网下首帧更快", summary: "弱网时先用 360p 起播，3 秒内出画，再按网速往上升。", before: "弱网起播沿用上次清晰度，转圈 6 到 8 秒", after: "先用 360p 起播，3 秒内出画", proof: "自动测试：模拟 4G 弱信号，起播清晰度是 360p。", scope: ["src/abr/startup.ts"] }));
  await checks(521, "sess-521", [{ code: "C1", ...unit("弱网时先用 360p 起播", "模拟 4G 弱信号，起播清晰度是 360p") }]);
  ago(60);
  seedCi({ deps } as never, { mrIid: 310, head: sha("b"), pipelineId: 8901, jobId: 98901, junit: junit("pass"), testFileSha: hex64("b") });
  ports.gitlab.seedMrChanges(GL_PATH, 310, ["src/abr/startup.ts"]);
  await report(521, "sess-521", 310, sha("b"));
  await judge(310, "sess-521").catch(() => null);

  // #507 进行中；#512 已有 issue 直接成为任务（还没领取）
  ago(110);
  await claim(507, "sess-507");
  await ms(507, "sess-507", "复现中", "20 次 0 次");
  ago(90);
  await ms(507, "sess-507", "加日志观察");
  ago(70);
  await ms(507, "sess-507", "复现 1 次", "日志抓到");
  await plan(507, "sess-507", "切清晰度时先留住上一帧，新清晰度第一帧出来再换。", ["src/core/fhls/switch.ts"], explain("507.html"));
  ago(50);
  seedCi({ deps } as never, { mrIid: 309, head: sha("f"), pipelineId: 8951, jobId: 98951, junit: junit("pass"), testFileSha: hex64("f") });
  ports.gitlab.seedMrChanges(GL_PATH, 309, ["src/core/fhls/switch.ts"]);
  await report(507, "sess-507", 309, sha("f"));
  await judge(309, "sess-507").catch(() => null);
  await ms(507, "sess-507", "按核对意见改图解");
  ago(60);
  await ok("task_open", { task: "#512" }, HUMAN);

  /* ── 立项卡（线索还没有 issue）── */
  ago(300);
  await ok("intake_draft", {
    kind: "requirement", title: "首帧统计口径统一", leads: [L1], summary: "1 条线索 → 1 个需求：埋点和看板统一从「点击播放」算首帧。",
    scope: { do: ["埋点与看板统一从点击算"], not: ["历史数据回补"] }, priority: { level: "medium", reason: "看板和埋点对不上；#521 的「3 秒内出画」也要按新口径看" }, paths: ["src/stats/**"], issue: { mode: "create" },
  }, "agent:sess-521");

  /* ── 审批卡 · 规则变更（智能体提）、绕过卡、发版 ── */
  ago(48 * 60);
  await ok("rule_upsert", { paths: ["src/render/**"], must_have: [{ category: "android" }, { category: "regression", scenario: "#411" }], reason: "首帧黑屏修好后留下的回归场景，它改的目录还没有规则可挂" }, "agent:sess-b11");
  ago(20 * 60);
  ports.gitlab.seedMr(GL_PATH, { iid: 299, sha: sha("e"), state: "merged", merged_at: new Date(Date.now() - 20 * 3600000).toISOString(), title: "调整播放器默认音量" });
  ports.gitlab.seedMrChanges(GL_PATH, 299, ["src/ui/volume/default.ts"]);
  await ok("gate_bypass_scan", {}, HUMAN);
  const CANDIDATE = w2.buildHashOf([{ path: "h5player.js", sha256: "5".repeat(64) }, { path: "h5player.wasm", sha256: "d".repeat(64) }]);
  ago(3 * 60);
  await ok("release_create", { version: "5.2.8", candidate_fingerprint: CANDIDATE, candidate_label: "rc2", candidate_built_at: clock.now.toISOString(), tasks: ["#488", "#501", "#496", "#470"] }, HUMAN);

  /* ── 放行门第 17 版（落地 P3）：#530 有一处没回开始门问的偏离，结论「可以合」并标出；另有一处智能体自己定的 ── */
  issue(530, "iPhone 切后台 20 秒再回来，画面卡住（放行门演示）", ["bug"]);
  ago(200);
  await claim(530, "sess-530");
  await ok("plan_submit", { task: "#530", sessionId: "sess-530", phase: "start", intent: { readiness: "ready", reason: "issue 写清了现象和怎么算做到", statements: [
    { part: "now", text: "切后台 20 秒再回来，画面停住，声音还在", source: { kind: "issue", ref: "#530" } },
    { part: "goal", text: "切后台 20 秒再回来，画面 2 秒内继续播", source: { kind: "issue", ref: "#530" } },
    { part: "out", text: "不改回前台时的提示和界面", source: { kind: "issue", ref: "#530" } },
    { part: "done", text: "iPhone 真机切后台 20 秒 ×5 都在 2 秒内恢复", source: { kind: "issue", ref: "#530" } },
  ] } }, "agent:sess-530");
  await checks(530, "sess-530", [{ name: "回前台先看画面动没动", category: "unit", criteria: { text: "画面不动就重连", tests: [TEST_REF] } }, { name: "人工 · 切后台 20 秒 1 次", category: "manual", criteria: { text: "人看回来 2 秒内继续播" } }]);
  const node = (a: string, title: string, body: string, dev = "") => `<div class="node${dev ? " dev" : ""}" data-anchor="${a}" style="border:1px solid #ccd;border-radius:8px;padding:8px 10px;margin:6px 0"><b>${title}</b><div>${body}</div>${dev ? `<div style="color:#b45309">${dev}</div>` : ""}</div>`;
  const h530 = minimalExplainHtml({ summary: "回前台时先看画面在不在动，不动就重连，跳到最新画面。", checks: ["C1", "C2"] }).replace("parent.postMessage({type:'gix-height',h:1},'*');", "(function(){var p=function(){parent.postMessage({type:'gix-height',h:document.documentElement.scrollHeight+8},'*')};addEventListener('load',p);setTimeout(p,300);setTimeout(p,1500);addEventListener('message',p)})();").replace('<p class="verdict" data-part="summary">', `<section class="card">${node("bg", "① 切后台 20 秒", "系统暂停播放（原有）")}${node("check", "② 回来：先看画面动没动", "这次：回前台后看 1 秒内画面帧有没有变化（智能体自己定：停 1 秒算卡住）")}${node("hint", "③ 不动就重连", "这次：重连并跳到最新画面", "和约定不一样：回来时多了「正在恢复」的提示（约定是不改提示和界面）")}</section><p class="verdict" data-part="summary">`);
  await ok("plan_submit", {
    task: "#530", sessionId: "sess-530", body: "回前台先看画面帧有没有变化，不动就重连并跳到最新画面。", impact_paths: ["src/player/resume/**"],
    outcome: "切后台再回来，画面不动就自动重连、跳到最新画面；回来时会先看到一行「正在恢复」",
    deviations: [
      { what: "回来时多了「正在恢复」的提示", agreed: "不改回前台时的提示和界面（开工约定 · 不做）", actual: "重连期间画面上方显示一行「正在恢复」，恢复后消失", why: "重连要 1 秒多，没提示时用户以为又卡了",
        reach: "所有 iPhone 用户回前台时都会看到；接入方如果自己也有恢复提示，会出现两层", worst: "接入方的提示和这行叠在一起，挡住画面上方 1 秒左右", fallback: "有：接入参数 hideResumeHint 可以关掉这行提示",
        back_cost: "打回这处约 20 分钟：去掉提示，其余改动不受影响，重跑检查；不打回就上线这行提示", verify: { claim: "重连期间显示「正在恢复」、恢复后消失", commit: sha("e").slice(0, 7), refs: ["check:C1"] },
        anchor: "hint", covers: ["intent:out"] },
      { what: "画面停 1 秒算卡住", agreed: "约定没说多久算卡住", actual: "回前台后 1 秒内画面帧没变就判卡住、去重连", why: "正常恢复都在 0.5 秒内，1 秒留了余量", reach: "只影响判卡住的时机", worst: "网络很慢时多重连一次", fallback: "重连本身无副作用",
        verify: { claim: "停 1 秒判卡住", refs: ["check:C1"] }, anchor: "check", class: "decided" },
    ],
    explain_html: h530,
  }, "agent:sess-530");
  ago(150);
  seedCi({ deps } as never, { mrIid: 330, head: sha("e"), pipelineId: 8830, jobId: 98830, junit: junit("pass"), testFileSha: hex64("9") });
  ports.gitlab.seedMrChanges(GL_PATH, 330, ["src/player/resume/foreground.ts", "src/player/resume/hint.ts", "test/player/resume.test.ts"]);
  await report(530, "sess-530", 330, sha("e"), { review_findings: [{ text: "重连时没清掉旧的解码缓冲", by_kind: "human", by: "演示审阅人", conclusion: "fixed", fix_commit: sha("e") }] });
  await ok("evidence_fetch", { task: "#530", source: "manual", check: "C2", outcome: "pass", quote: "回来 1 秒就继续播了", commit: sha("e") }, HUMAN);
  await judge(330, "sess-530");
  await trail(530, "sess-530", "claude-opus", 200, 52000, 16.4);

  /* ── 中间第 17 版（落地 P2）：#511 免审；#517 中途回开始门（验收要改，待你授权）+ 另一笔范围提案（没答就合入会作废） ── */
  ago(35);
  await ok("review_skip", { task: "#511", sessionId: "sess-511", reason: "只改接入文档的一节，没有代码改动；示例已在示例工程里跑过" }, "agent:sess-511");
  issue(517, "起播音量渐入");
  ago(180);
  await claim(517, "sess-517");
  await ok("plan_submit", { task: "#517", sessionId: "sess-517", phase: "start", intent: { readiness: "ready", reason: "issue 写清了要做什么和怎么验", line: "起播时声音用 0.5 秒从无到设定音量，不再一出声就很响；暂停再播不渐入", statements: [
    { part: "now", text: "起播一出声就是设定音量，弱网下 Android 偶发爆音", source: { kind: "issue", ref: "#517" } },
    { part: "goal", text: "起播时声音用 0.5 秒从无到设定音量", source: { kind: "issue", ref: "#517" } },
    { part: "out", text: "暂停再播不渐入", source: { kind: "issue", ref: "#517" } },
    { part: "done", text: "起播音量 0.5 秒内渐入（自动测试）", source: { kind: "issue", ref: "#517" } },
    { part: "done", text: "Android 弱网下起播不爆音 ×5：录外放声音，人听有没有爆音", source: { kind: "issue", ref: "#517" } },
  ] } }, "agent:sess-517");
  await checks(517, "sess-517", [unit("起播音量 0.5 秒内渐入", "起播后 0.5 秒内音量从 0 升到设定值"), { name: "Android 弱网下起播不爆音 ×5（录外放声音，人听）", category: "manual", criteria: { text: "人听外放没有爆音" } }]);
  await plan(517, "sess-517", "起播时用 0.5 秒把音量从 0 拉到设定值；暂停再播不渐入。", ["src/player/audio/fade.ts"], oneScreen({ issue: 517, type: "需求", title: "起播音量渐入", summary: "起播时声音用 0.5 秒从无到设定音量；暂停再播不渐入。", before: "起播一出声就是设定音量", after: "起播 0.5 秒渐入", proof: "自动测试 + Android 真机起播听感。", scope: ["src/player/audio/fade.ts"] }));
  ago(120);
  seedCi({ deps } as never, { mrIid: 317, head: sha("1"), pipelineId: 8817, jobId: 98817, junit: junit("pass"), testFileSha: hex64("1") });
  ports.gitlab.seedMrChanges(GL_PATH, 317, ["src/player/audio/fade.ts", "test/player/fade.test.ts"]);
  await report(517, "sess-517", 317, sha("1"));
  await ok("evidence_fetch", { task: "#517", source: "manual", check: "C2", outcome: "pass", quote: "外放听了 5 次，没爆音", commit: sha("1") }, HUMAN);
  await judge(317, "sess-517");
  ago(40);
  await ok("start_back", {
    task: "#517", sessionId: "sess-517", case: "loosen", title: "C2 Android 起播爆音：GIX 取不到证据，验收要改", targets: ["s5"],
    situation: "开工约定里 C2 是「Android 弱网下起播不爆音 ×5」，取证方式是录外放声音。真机平台只能录音频输出的电平，录不了外放声音，GIX 取不到这项证据；能在真机旁听的 dev-a 这周出差，测试组的人工听验排到下周三以后。不换方式，这项一直没有独立证据。",
    options: [
      { id: "A", label: "改成读电平曲线", effect: "Claude Code 改作业脚本约 20 分钟，跑 5 次约 15 分钟；改完要有这一版的结果才能合", pros: "还是有独立证据，Android 也验到了", cons: "电平平滑不等于人耳听不到爆音（极少数机型外放会失真）",
        after: "C2 · Android 弱网下起播不爆音 ×5：真机平台录音频输出的电平曲线，起播后 0.5 秒内从 0 单调升到设定值、中间没有超过 3 dB 的突跳（这是代理指标，不等于有人听过）",
        edits: [{ id: "s5", mode: "rep", text: "Android 弱网下起播不爆音 ×5：真机平台录电平曲线，0.5 秒内单调升到设定值、没有超过 3 dB 的突跳" }],
        checks: { upsert: [{ code: "C2", name: "Android 起播电平曲线无突跳 ×5", category: "manual", criteria: { text: "电平曲线 0.5 秒内单调升到设定值，没有超过 3 dB 的突跳" } }] } },
      { id: "B", label: "这项去掉", effect: "C2 不再等", pros: "最快", cons: "Android 上起播爆音没人验；验收变松了", after: "（删去 C2）Android 起播爆音这次不验；开工约定记一条「Android 起播爆音不验」", edits: [{ id: "s5", mode: "del" }], checks: { remove: ["C2"] } },
    ],
    wrong_cost: "选 A 而曲线判不准，最坏是漏掉少数机型的外放失真，合入后能补人工听；选 B 等于验收变松，以后想补要再回开始门。两种都能撤回：没合入前随时可以改回。",
    suggestion: { option: "A", reason: "爆音几乎都出在音量突跳，电平曲线能看出来；而且证据由真机平台独立产生，不靠智能体自述" },
  }, "agent:sess-517");
  ago(15);
  await ok("start_back", {
    task: "#517", sessionId: "sess-517", case: "scope", title: "要不要顺手把「暂停再播」也做成渐入", targets: ["s3"],
    situation: "做渐入时发现暂停再播也会一下子出声，有用户反馈过。约定里写的是暂停再播不渐入；要做就改了范围。",
    options: [
      { id: "A", label: "也做", effect: "多半天；暂停再播也渐入", pros: "一次做完", cons: "范围变大，合入晚半天", after: "暂停再播也用 0.5 秒渐入", edits: [{ id: "s3", mode: "rep", part: "goal", text: "暂停再播也用 0.5 秒渐入" }] },
      { id: "B", label: "不做，记成线索另排", effect: "照原约定；暂停再播仍直接出声", pros: "这次不变大", cons: "要另排一次", after: "（不变）暂停再播不渐入", edits: [] },
    ],
    wrong_cost: "都能撤回：选 A 做多了可以回退那一处；选 B 以后另立任务",
    suggestion: { option: "B", reason: "范围外的新问题默认记成线索另做" },
  }, "agent:sess-517");
  await trail(517, "sess-517", "claude-opus", 120, 30000, 8.2);

  /* ── 等你 / 任务列表第 17 版（落地 P4）：issue 开始门、退回重写、智能体自建（等你 / 叫停）、一条时间线走全（授权 → 打回 → 撤销 → 合入） ── */
  const startIntent = (ref: string, o: { readiness?: "ready" | "needs_alignment" } = {}) => ({
    line: "iPhone 上看直播，切到后台约 20 秒再回来，画面停住、声音也没了；改成回来后画面和声音都恢复，恢复后播哪里等你定。只切走一下的照旧。Android 不动。",
    worth: "高 · iPhone 直播用户每次切后台都会撞上 · 无依赖 · issue 已决定要做",
    cost: { size: "约 1 天；只动回前台那一处", hard: [] },
    statements: [
      { part: "now", text: "切到别的 App 约 20 秒再切回来，画面停在切走那一刻、没声音，要手动刷新", source: { kind: "issue", ref } },
      { part: "now", text: "回到前台时只看播放状态，不看画面有没有在动", source: { kind: "code", ref: "src/fhls/foreground.ts:31" } },
      { part: "out", text: "Android 不动", source: { kind: "issue", ref } },
      { part: "goal", text: "回来后画面和声音自己恢复，不用手动刷新", source: { kind: "inferred" } },
      { part: "done", text: "iPhone 真机切后台 20 秒再回来，从回到前台起 2 秒内画面继续动、声音恢复 ×5", source: { kind: "inferred" } },
      { part: "how", text: "判断「卡住」用「画面或声音超过 1 秒没动」", source: { kind: "agent", why: "1 秒以内人感觉不到；以后改一个常数就能调" } },
    ],
    readiness: o.readiness ?? "needs_alignment",
    reason: "issue 没写怎么算修好、回来以后应该播哪里",
  });
  const direction = {
    id: "dir", text: "直播切后台回来，跳到最新画面，还是接着从停住的地方播？",
    situation: "切走 20 秒，直播已经往前走了 20 秒。两种方向都先恢复画面和声音，只差恢复后从哪播。技术上没有对错，看产品更想要哪种体验。",
    options: [
      { id: "A", label: "跳到最新画面", effect: "恢复后看到的是正在发生的画面；中间 20 秒没看到", pros: "和别人看的同步，弹幕、互动对得上", cons: "错过切走期间的 20 秒", verify: "恢复后的画面和直播最新进度相差不超过 3 秒 ×5", verify_category: "iphone" },
      { id: "B", label: "接着从停住处播", effect: "不漏内容，但开头比直播晚约 20 秒；1.1 倍速约 3 分 20 秒追上", pros: "不错过内容", cons: "约 3 分 20 秒里和弹幕对不上；切走越久追得越久", verify: "恢复后接着播的位置离停住的那一秒不超过 2 秒 ×5", verify_category: "iphone" },
    ],
    wrong_cost: "代价小，能撤回。两种只差回来那一刻怎么拉流，改起来约半天；合入前改不用重做别的。",
    suggestion: { option: "A", reason: "直播的价值在「正在发生」，大多数直播 App 回来也是跳到最新" },
  };
  // #540 issue 没写怎么验 → 开始门卡（等你 · 开始门 · 看验收）
  issue(540, "iPhone 切后台 20 秒回来，画面卡住（开始门演示）", ["bug"]);
  ago(95);
  await claim(540, "sess-540");
  await ok("plan_submit", { task: "#540", sessionId: "sess-540", phase: "start", impact_paths: ["src/fhls/foreground.ts"], intent: startIntent("#540"), direction }, "agent:sess-540");
  // #541 开始门卡被整张退回重写（任务列表：开始门 · 智能体在重写）
  issue(541, "弱网下切清晰度后字幕不同步", ["bug"]);
  ago(70);
  await claim(541, "sess-541");
  const s541 = await ok("plan_submit", { task: "#541", sessionId: "sess-541", phase: "start", intent: { ...startIntent("#541"), line: "弱网切清晰度后字幕慢半拍；改成切完字幕仍对齐" } }, "agent:sess-541");
  ago(50);
  const k541 = (await q("select code from card where type = 'start' and status = 'pending' and task_id = (select id from task where issue_iid = 541)")).rows[0]?.code ?? s541.card;
  await ok("card_decide", { card: k541, decision: "revise", reason: "「做完」那两条写的是切后台，和这条 issue 无关，重写", via: "ui" }, HUMAN);
  // #543 智能体自建（等你 · 智能体自建 · 去处理）；#542 智能体自建后人叫停（任务列表：已叫停）
  issue(543, "埋点上报合并成一批发");
  issue(542, "播放器日志改成彩色");
  ago(45);
  await ok("task_claim", { task: "#543", sessionId: "sess-543" }, "agent:sess-543");
  await ok("task_claim", { task: "#542", sessionId: "sess-542" }, "agent:sess-542");
  ago(30);
  await ok("task_self_made_ack", { task: "#542", decision: "stop", reason: "范围外的小事，录线索攒批再立项" }, HUMAN);
  // #544 一条时间线走全：开始门确认 → 回开始门授权 → 交方案、门绿 → 打回一处 → 撤销打回 → 合入
  issue(544, "回放进度条拖动时显示缩略图");
  ago(400);
  await claim(544, "sess-544");
  await ok("plan_submit", { task: "#544", sessionId: "sess-544", phase: "start", intent: {
    line: "回放拖进度条时看不到画面，只能松手再看；改成拖动时显示缩略图", readiness: "needs_alignment", reason: "issue 没写缩略图多大、多密",
    statements: [
      { part: "now", text: "回放拖进度条时只显示时间，看不到画面", source: { kind: "issue", ref: "#544" } },
      { part: "goal", text: "拖动时进度条上方显示当前位置的缩略图", source: { kind: "issue", ref: "#544" } },
      { part: "out", text: "直播不做缩略图", source: { kind: "inferred" } },
      { part: "done", text: "拖动时缩略图 200 毫秒内出现 ×5", source: { kind: "inferred" } },
    ],
  } }, "agent:sess-544");
  ago(380);
  const k544 = (await q("select code from card where type = 'start' and status = 'pending' and task_id = (select id from task where issue_iid = 544)")).rows[0]!.code as string;
  await ok("card_decide", { card: k544, decision: "confirm", via: "ui" }, HUMAN);
  await checks(544, "sess-544", [unit("拖动缩略图 200 毫秒内出现", "拖动时 200 毫秒内显示缩略图"), { name: "人工 · 拖动看缩略图 5 次", category: "manual", criteria: { text: "人看缩略图跟手" } }]);
  ago(300);
  const b544 = await ok("start_back", {
    task: "#544", sessionId: "sess-544", case: "loosen", title: "缩略图 200 毫秒验不到：老机型要 400 毫秒", targets: ["s4"],
    situation: "iPhone 8 上解码一帧缩略图要 300～400 毫秒，200 毫秒的验收在老机型上过不了；新机型都在 150 毫秒内。",
    options: [
      { id: "A", label: "放宽到 400 毫秒", effect: "改验收，不改代码", pros: "老机型也能验过", cons: "新机型其实更快，验收松了", after: "拖动时缩略图 400 毫秒内出现 ×5（含 iPhone 8）", edits: [{ id: "s4", mode: "rep", text: "拖动时缩略图 400 毫秒内出现 ×5（含 iPhone 8）" }] },
      { id: "B", label: "老机型不显示缩略图", effect: "多半天：iPhone 8 及以下只显示时间", pros: "验收不松", cons: "老机型没有这个功能", after: "新机型 200 毫秒内出现 ×5；iPhone 8 及以下只显示时间", edits: [{ id: "s4", mode: "rep", text: "新机型拖动时缩略图 200 毫秒内出现 ×5；iPhone 8 及以下只显示时间" }] },
    ],
    wrong_cost: "都能撤回：合入前可以再改", suggestion: { option: "A", reason: "400 毫秒人仍觉得跟手" },
  }, "agent:sess-544");
  ago(280);
  await ok("card_decide", { card: b544.card, decision: "confirm", answers: { q: "A" }, via: "ui", text: "放宽到 400 吧" }, HUMAN);
  ago(260);
  await plan(544, "sess-544", "拖动时按位置取最近的关键帧解码成缩略图，缓存最近 20 张。", ["src/player/seek/thumb.ts"], oneScreen({ issue: 544, type: "需求", title: "回放拖动缩略图", summary: "拖动时按位置取关键帧解成缩略图。", before: "拖动只显示时间", after: "拖动显示缩略图", proof: "自动测试 + 人工拖动 5 次。", scope: ["src/player/seek/thumb.ts"] }));
  ago(200);
  seedCi({ deps } as never, { mrIid: 344, head: sha("4"), pipelineId: 8844, jobId: 98844, junit: junit("pass"), testFileSha: hex64("4") });
  ports.gitlab.seedMrChanges(GL_PATH, 344, ["src/player/seek/thumb.ts", "test/player/thumb.test.ts"]);
  await report(544, "sess-544", 344, sha("4"));
  await ok("evidence_fetch", { task: "#544", source: "manual", check: "C2", outcome: "pass", quote: "拖了 5 次都跟手", commit: sha("4") }, HUMAN);
  await judge(344, "sess-544");
  ago(120);
  await ok("review_reject", { task: "#544", reason: "other", text: "缓存 20 张会不会太占内存？先撤出缓存这块", anchor: { kind: "plan", ref: "缓存最近 20 张" } }, HUMAN).catch(() => ok("review_reject", { task: "#544", reason: "other", text: "缓存 20 张会不会太占内存？先别合" }, HUMAN));
  ago(100);
  await ok("review_reject_undo", { task: "#544", note: "看了内存曲线，20 张不到 2MB，撤销打回" }, HUMAN);
  await judge(344, "sess-544").catch(() => null);
  ago(60);
  ports.gitlab.seedMr(GL_PATH, { iid: 344, sha: sha("4"), state: "merged", merged_at: clock.now.toISOString(), merge_commit_sha: "a".repeat(40), source_branch: "feat/544-thumb" } as never);
  await reconcileAll(deps, {}, { project: "h5player" });
  await trail(544, "sess-544", "claude-opus", 400, 41000, 11.3);
  // #498 整单打回（任务列表：已整单打回；不进等你）
  ago(10);
  await ok("review_reject", { task: "#498", reason: "direction", text: "「关于」入口放到设置页最底下，不要放第一行" }, HUMAN);

  /* ── gix#10014 开始门首屏：三句人话 → 图直接显示（或不画图的理由）→ 要你拍板的 → 有出处的收成一行 ── */
  const i550 = (o: Record<string, unknown> = {}) => ({
    line: "交叉审核在执行记录还没报上来时认不出执行者、只能手动指定审核者；改成退回用领任务时记下的执行端来判断",
    plain: { problem: "智能体埋头做了半小时、中途没停过，GIX 就认不出它是哪种模型，换模型审核拉不起来", impact: "得你或智能体手动指定审核者，审核记录里还缺「谁做的」", change: "认不出时，改用领任务那一刻记下的执行端来判断" },
    statements: [
      { part: "now", text: "交叉审核不带审核者时，GIX 先找调用方会话的执行记录，再找本任务最近的执行记录，都没有就报「认不出执行者是哪种模型」", source: { kind: "code", ref: "src/review/run.ts:79-90" } },
      { part: "now", text: "执行记录是 Claude Code 每次停下来时才报给 GIX 的；一个会话领了任务后连续做了半小时没停过，GIX 里就还没有它的执行记录", source: { kind: "code", ref: "deploy/hooks/gix3-trail.mjs:2-15" } },
      { part: "now", text: "gix#10011 里 Claude Code 会话做了半小时后调交叉审核仍报认不出，只能手动指定 codex", source: { kind: "lead", ref: "L-37" } },
      { part: "goal", text: "执行记录还没报上来时，GIX 也能判出执行者是 Claude Code 还是 Codex，自动拉起另一种模型审核", source: { kind: "inferred" } },
      { part: "goal", text: "执行记录没有时，改用领任务时记下的执行端来判断；两样都没有才报错", source: { kind: "agent", why: "领任务这一步每个执行端都会走，而且发生在交叉审核之前，信息一定先到" } },
      { part: "out", text: "不改「执行者是哪种就选另一种」的规则和项目默认审核者", source: { kind: "inferred" } },
      { part: "done", text: "Claude Code 会话领任务后、还没有执行记录时调交叉审核，GIX 自动拉起 codex 审核", source: { kind: "inferred" } },
      { part: "done", text: "Codex 会话同样情况下自动拉起 claude 审核", source: { kind: "inferred" } },
      { part: "done", text: "两样都拿不到时报错写清，提示带审核者", source: { kind: "inferred" } },
    ],
    readiness: "needs_alignment",
    reason: "验收是推断",
    ...o,
  });
  const cmp = readFileSync(path.join(HERE, "demo-10014-start.html"), "utf8");
  // #550 开工约定已确认（带图、三句人话；10013 的 9 条）
  issue(550, "交叉审核认不出执行者（开工约定页演示）", ["bug"]);
  ago(40);
  await claim(550, "sess-550");
  const s550 = await ok("plan_submit", { task: "#550", sessionId: "sess-550", phase: "start", intent: i550(), explain_html: cmp }, "agent:sess-550");
  await ok("card_decide", { card: s550.start_card, decision: "confirm", via: "ui" }, HUMAN);
  // #551 开始门卡带图（等你 · 开始门）；#552 开始门卡没画图、写了理由
  issue(551, "交叉审核认不出执行者（开始门卡带图演示）", ["bug"]);
  issue(552, "设置页「关于」改个文案（开始门卡不画图演示）");
  ago(20);
  await claim(551, "sess-551");
  await ok("plan_submit", { task: "#551", sessionId: "sess-551", phase: "start", intent: i550(), explain_html: cmp }, "agent:sess-551");
  await claim(552, "sess-552");
  await ok("plan_submit", { task: "#552", sessionId: "sess-552", phase: "start", intent: {
    line: "设置页「关于」写成「关于我们」，和其他页面不一致；改成「关于」",
    plain: { problem: "设置页的「关于」写成了「关于我们」", impact: "和其他页面叫法不一致，看着别扭", change: "统一改成「关于」" },
    no_explain: "只改一处文案，没有先后环节，也不改布局",
    statements: [
      { part: "now", text: "设置页列表第 5 项写的是「关于我们」", source: { kind: "code", ref: "src/ui/settings/list.ts:30" } },
      { part: "goal", text: "改成「关于」", source: { kind: "issue", ref: "#552" } },
      { part: "done", text: "设置页列表第 5 项显示「关于」（人看）", source: { kind: "inferred" } },
    ],
    readiness: "needs_alignment", reason: "验收是推断",
  } }, "agent:sess-552");

  // #553 放行门：方案档案没画图、写了理由（图的位置显示理由 + 要图 / 看不懂）
  issue(553, "接入文档补一节起播清晰度（放行门不画图演示）");
  ago(15);
  await claim(553, "sess-553");
  await ok("plan_submit", { task: "#553", sessionId: "sess-553", body: "接入文档「设置项」一节补上 startQuality 的说明和示例。", impact_paths: ["docs/integration.md"], outcome: "接入方能在文档里查到起播清晰度怎么设", no_explain: "只改接入文档的一节，没有先后环节，也不改界面" }, "agent:sess-553");
  ports.gitlab.seedMrChanges(GL_PATH, 353, ["docs/integration.md"]);
  ports.gitlab.seedMr(GL_PATH, { iid: 353, sha: sha("e"), state: "opened", title: "接入文档补起播清晰度" } as never);
  await report(553, "sess-553", 353, sha("e"), { evidence: [] });

  /* ── 需要留意（演示直接写，真实由定时对账生成） ── */
  await q(`insert into reminder(project_id, kind, task_id, detail, dedupe_key, first_seen, last_seen) select t.project_id, 'stuck', t.id, $2::jsonb, 'stuck:' || t.code, now(), now() from task t join project p on p.id = t.project_id where p.key = 'media-platform' and t.code = $1`, ["#509", JSON.stringify({ task: "#509", text: "7 小时没报阶段" })]);
  clock.fixed = false;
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
// 演示用：模拟「人在 GitLab 点了合入」——假 GitLab 上把合入请求标成已合入，再对账让 GIX 回读合入事实（真实环境由 GitLab 合入 + 定时对账完成）
app.post<{ Params: { iid: string } }>("/demo/merge/:iid", async (req) => {
  const iid = Number(req.params.iid);
  const mr = await ports.gitlab.getMr(GL_PATH, iid);
  if (!mr) return { ok: false, error: `没有 !${iid}` };
  ports.gitlab.seedMr(GL_PATH, { ...mr, iid, state: "merged", merged_at: new Date().toISOString(), merge_commit_sha: "f".repeat(40) } as never);
  const r = await reconcileAll(deps, {}, { project: "h5player" });
  return { ok: true, reconcile: r.map((x) => ({ project: x.project, mr_merged: x.mr_merged })) };
});
await app.listen({ host: "127.0.0.1", port });
console.log(`界面：http://127.0.0.1:${port}/ui/ （身份 ${HUMAN}，令牌在 ${cfg.home}/token）`);
const close = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
