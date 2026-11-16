// K5 走查脚本：照技能文本逐条调工具（智能体走 MCP、人走 HTTP），假 GitLab，库 gix3_test 的独立 schema（跑完删）。
// 用法：cd gix3/packages/server && node scripts/k5-walk.ts   （能力指南目录可用 K5_CAP_DIR 换；退出码 0 = 全部符合）
// 为什么不是 claude -p：临时 HOME 下 claude 未登录（见 docs/走查-K5.md）。
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createTestEnv, minimalExplainHtml } from "@gix3/core/testing";
import { runWrite, upsertProject } from "@gix3/core";
import { createApp } from "../src/app.ts";

const TOKEN = "k5walk";
const HUMAN = "human:k5walk";
const S = "cc-20261116-k5w1"; // sessionId
const CC = "4f3a9c1e-k5walk-session"; // Claude Code session_id
const GL = "lsst/lss/backend/media-platform/media-platform";
const P = "media-platform";
const SKILLS_DIR = path.resolve(import.meta.dirname, "../../../skills");
const SK = path.join(SKILLS_DIR, "gix-claim/explain");
const CAP = process.env.K5_CAP_DIR ?? "/Users/techbosch/Documents/work2/mp-gix3/capabilities";
const tmp = mkdtempSync(path.join(tmpdir(), "k5walk-"));

const env = await createTestEnv("k5walk");
(env.deps as { now: () => Date }).now = () => new Date();
await runWrite(env.db, { kind: "system", id: "setup" }, { action: "project.upsert" }, (w) =>
  upsertProject(w, { key: P, gitlab_path: GL, default_branch: "release/0.0.1", local_repo_path: "/Users/techbosch/Documents/work2/mp-gix3/media-platform" }),
);
const app = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
const base = await app.listen({ host: "127.0.0.1", port: 0 });
env.deps.config.publicUrl = base;
const gl = env.deps.ports.gitlab;
let failures = 0;
const log = (step: string, msg: string) => console.log(`[${step}] ${msg}`);
const check = (step: string, cond: unknown, what: string) => {
  if (!cond) failures++;
  console.log(`[${step}] ${cond ? "✓" : "✕"} ${what}`);
};
const human = async (tool: string, body: unknown) => {
  const r = await fetch(`${base}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": HUMAN }, body: JSON.stringify(body) });
  return r.json() as Promise<any>;
};
const mcp = new Client({ name: "k5walk", version: "0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-gix3-actor": `agent:${S}` } } }));
const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
  const r = await mcp.callTool({ name, arguments: args });
  return JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
};

try {
  // 准备：issue、能力登记（人）
  gl.seedIssue(GL, { iid: 104, title: "时移事件对外通知", description: "进入 / 退出时移时对外发事件，替代老版 4 个时移事件", labels: ["feature"] });
  gl.seedIssue(GL, { iid: 86, title: "倍速播放", description: "支持 0.5–2 倍速", labels: ["feature"] });
  for (const [kind, name] of [["ci", "ci"], ["remote", "remote"], ["local_smoke", "local-smoke"], ["human", "human"]])
    await human("capability_upsert", { project: P, kind, name, summary: readFileSync(`${CAP}/${name}.md`, "utf8").split("\n")[0]!.replace(/^# (能力：)?/, ""), guide_source: `${CAP}/${name}.md` });
  const tools = (await mcp.listTools()).tools.map((t) => t.name);
  const skillText = ["gix-claim", "gix-report", "gix-verify", "gix-decide", "gix-intake", "gix-lead"].map((s) => readFileSync(path.join(SKILLS_DIR, s, "SKILL.md"), "utf8")).join("\n");
  const named = [...new Set([...skillText.matchAll(/`([a-z]+_[a-z_]+)[ `{]/g)].map((m) => m[1]!))].filter((n) => !/^(mr_|source_|head_|changed_|review_findings|run_ids|debug_id|export_dir|session_id|explain_|impact_|must_report|last_segment|open_review|plan_history|renew_every|auto_fetch|rule_added|default_branch|why_human|needs_red|required_level|test_draft|scenario_ref|guide|page_url|review_url|cache_|input_|output_|cost_|started_|ended_|transcript_|state_label|expired_previous|skipped_reason|split_out|decided_reason|depends_on|min_runs|package_fingerprint|pipeline_id|job_id|by_kind|fix_commit|local_smoke|online_regression|evidence_not_ready|explain_lint)/.test(n));
  const unknown = named.filter((n) => !tools.includes(n) && !["mr_reassign", "glossary_set", "capability_upsert", "task_set_status", "round_busy", "not_claimable", "task_closed", "not_found", "port_error", "need_session_id", "round_expired", "no_active_round", "not_your_round", "bad_input", "need_answer", "need_reason", "need_human_quote", "card_not_pending", "lead_not_pending", "no_project", "rule_required", "mr_not_reported", "post_merge", "pre_merge", "wont_fix", "out_of_scope", "waiting_on", "scope_files", "type_label", "waited_minutes", "humanQuote", "trace_id", "version_checks", "gitlab_path", "size_floor", "no_proxy", "review_finding", "gitlab_issue", "customer_feedback", "during_work"].includes(n));
  check("0 工具表", unknown.length === 0, `技能里点名的工具都在 MCP 工具表里（不认识的：${unknown.join("、") || "无"}）`);

  // gix-claim §0：project_list 推断项目与目标分支
  const pl = await call("project_list", {});
  check("claim §0", pl.data.projects[0].default_branch === "release/0.0.1", `project_list → ${pl.data.projects[0].key} 默认分支 ${pl.data.projects[0].default_branch}`);

  // §1 领取「做 #104」
  const c = await call("task_claim", { project: P, task: "#104", sessionId: S, session_id: CC });
  check("claim §1", c.ok && c.data.created === true, `task_claim #104 → created=${c.data?.created} next=「${c.next?.text}」`);
  const pkg = c.data.package;
  check("claim §2", pkg.issue?.title === "时移事件对外通知" && pkg.capabilities.length === 4 && pkg.must_report.length >= 6 && pkg.last_segment === null, `任务包：issue「${pkg.issue?.title}」、能力 ${pkg.capabilities.map((x: any) => x.name).join("/")}、must_report ${pkg.must_report.length} 条、how=「${pkg.capabilities[0].how}」`);
  check("claim §2", pkg.task.ref === "media-platform#104", `编号写法 ref=${pkg.task.ref}`);

  // §3 节点
  const m = await call("milestone", { project: P, task: "media-platform#104", sessionId: S, name: "看完代码", note: "事件从时移控制器发" });
  check("claim §3", m.ok, `milestone「看完代码」`);
  // §8 取能力指南全文
  const cap = await call("capabilities", { project: P, kind: "local_smoke" });
  check("claim §8 / verify §1", cap.ok && cap.data.capabilities[0].guide.body.length > 500, `capabilities kind=local_smoke → ${cap.data.capabilities[0].name}，指南 ${cap.data.capabilities[0].guide.body.length} 字`);

  // §6 发问（proceeding + 一屏小图解）
  const askFile = path.join(tmp, "104-ask.html");
  writeFileSync(askFile, minimalExplainHtml({ summary: "事件名有两种写法，先按和现有命名一致的做。" }));
  const ask = await call("ask_human", { project: P, task: "#104", sessionId: S, question: "进入时移的事件名用 timeshift:enter 还是 ts-enter？", context: "业务方监听事件名", options: [{ id: "a", label: "timeshift:enter" }, { id: "b", label: "ts-enter" }], suggestion: { option: "a", reason: "和现有 timeshift:* 一致" }, why_human: "对外接口命名，改起来要通知业务", mode: "proceeding", explain_path: askFile });
  check("claim §6", ask.ok && /^K-/.test(ask.data.card) && ask.data.explain_url, `ask_human proceeding → ${ask.data?.card} explain_url=${ask.data?.explain_url}`);
  // gix-decide：摆卡 → 人答 → card_decide via chat + humanQuote + text
  const cl = await call("card_list", { project: P });
  const cg = await call("card_get", { project: P, card: ask.data.card });
  check("decide §1-2", cl.data.cards?.[0]?.code === ask.data.card || JSON.stringify(cl.data).includes(ask.data.card), `card_list 有 ${ask.data.card}；card_get 摆出 题干/背景/why_human/建议：${cg.data.ask?.question ? "✓" : "?"}/${cg.data.ask?.context ? "✓" : "?"}/${cg.data.ask?.why_human ? "✓" : "?"}/${cg.data.ask?.suggestion?.option}`);
  const bad = await call("card_decide", { project: P, card: ask.data.card, decision: "confirm", answers: { q: "a" }, via: "ui" });
  check("decide §失败码", !bad.ok && bad.code === "forbidden", `智能体 via=ui → ${bad.code}`);
  const dec = await call("card_decide", { project: P, card: ask.data.card, decision: "confirm", answers: { q: "a" }, text: "用 timeshift:enter，退出用 timeshift:exit", via: "chat", humanQuote: "【走查模拟】用 timeshift:enter，退出用 timeshift:exit" });
  check("decide §4", dec.ok, `card_decide chat → ${dec.ok ? "ok" : dec.code + " " + dec.message}；next=「${dec.next?.text}」`);
  await call("milestone", { project: P, task: "#104", sessionId: S, name: "人定：事件名", note: "原话：用 timeshift:enter，退出用 timeshift:exit" });

  // §5 检查项
  const up = await call("checks_upsert", { project: P, task: "#104", checks: [
    { name: "进入时移发事件", category: "unit", criteria: { text: "进入发一条", tests: ["src/timeshift/__tests__/event.test.ts › 时移 > 进入发事件"] } },
    { name: "退出时移发事件", category: "unit", criteria: { text: "退出发一条", tests: ["src/timeshift/__tests__/event.test.ts › 时移 > 退出发事件"] } },
    { name: "业务对照表", category: "manual", criteria: { text: "老版 5 项都有对应" } },
    { name: "演示站看事件日志", category: "manual", when: "post_merge", criteria: { text: "进出各一条" } },
  ] });
  check("claim §5", up.ok && up.data.checks.length === 4, `checks_upsert → ${up.data.checks.map((x: any) => `${x.code}:${x.category}:${x.source}`).join(" ")}`);

  // §4 图解：先故意带技术名词 → explain_lint 报 term + use → 改回 → ok → plan_submit
  const tpl = readFileSync(path.join(SK, "505.html"), "utf8");
  const badFile = path.join(tmp, "104-bad.html");
  writeFileSync(badFile, tpl.replace(/(<section[^>]*data-part="problem"[^>]*>[\s\S]*?<p[^>]*>)/, "$1解码器回调里少发了事件。"));
  const l1 = await call("explain_lint", { project: P, task: "#104", explain_path: badFile });
  const term = l1.data.problems.find((x: any) => x.kind === "term");
  check("claim §4 lint", l1.ok && l1.data.ok === false && term?.use, `explain_lint（带技术名词）→ ok=${l1.data.ok}，${l1.data.problems.map((x: any) => `${x.kind}:${x.word ?? ""}→${x.use ?? ""}`).join("；")}`);
  const goodFile = path.join(tmp, "104.html");
  writeFileSync(goodFile, tpl);
  const l2 = await call("explain_lint", { project: P, task: "#104", explain_path: goodFile });
  check("claim §4 lint", l2.data.ok, `explain_lint（按样例改好）→ ok=${l2.data.ok} ${l2.data.size_label} ${l2.data.words}/${l2.data.limit}`);
  const ps = await call("plan_submit", { project: P, task: "media-platform#104", body: "## 目标\n进出时移对外发事件。\n## 改哪里\n时移控制器。\n## 怎么证明\nC1–C4。", impact_paths: ["media-sdk-kits/packages/media-player/src/timeshift/**"], rejected: [{ option: "轮询状态", why: "延迟高、耗电" }], asks: [ask.data.card], explain_path: goodFile });
  check("claim §4", ps.ok && ps.data.version === 1 && ps.data.explain_lint?.ok === true, `plan_submit → v${ps.data?.version} explain_url=${ps.data?.explain_url} explain_lint.ok=${ps.data?.explain_lint?.ok}`);
  await call("milestone", { project: P, task: "#104", sessionId: S, name: "方案 v1", note: "标准版图解核对通过" });

  // §7 审核意见（自审）+ §9 建 MR（假 GitLab 代替 glab mr create）+ 登记
  const head = "a".repeat(40);
  gl.seedMr(GL, { iid: 512, sha: head, source_branch: "feat/104-timeshift-events", target_branch: "release/0.0.1" });
  gl.seedMrChanges(GL, 512, ["media-sdk-kits/packages/media-player/src/timeshift/events.ts", "media-sdk-kits/packages/media-player/src/timeshift/__tests__/event.test.ts"]);
  gl.seedPipeline(GL, { id: 9001, sha: head, ref: "refs/merge-requests/512/head", status: "success", web_url: "", created_at: new Date().toISOString() }, [
    { id: 9101, name: "test", stage: "test", status: "success", pipeline_id: 9001, sha: head, web_url: "", finished_at: new Date().toISOString(), failure_reason: null } as any,
  ]);
  gl.seedArtifact(GL, 9101, "reports/junit.xml", `<?xml version="1.0"?><testsuites tests="2"><testsuite name="t" tests="2"><testcase classname="src/timeshift/__tests__/event.test.ts" name="时移 &gt; 进入发事件" time="0.01"></testcase><testcase classname="src/timeshift/__tests__/event.test.ts" name="时移 &gt; 退出发事件" time="0.01"></testcase></testsuite></testsuites>`);
  gl.seedFile(GL, head, "src/timeshift/__tests__/event.test.ts", "f".repeat(64));
  const rep = await call("round_report", { project: P, task: "media-platform#104", sessionId: S, done: "实现进出时移事件 + 单测；建合入请求 !512", decisions: ["事件名 timeshift:enter / timeshift:exit（K 卡人选的）", "放弃轮询：延迟高"], remaining: "C3 业务对照表等人确认", mr_iid: 512, mr_url: `https://gitlab.iptco.me/${GL}/-/merge_requests/512`, source_branch: "feat/104-timeshift-events", head_sha: head, changed_paths: ["media-sdk-kits/packages/media-player/src/timeshift/events.ts"], evidence: ["ci:mr/512"], review_findings: [{ text: "退出事件少了 reason 字段", by_kind: "model", by: "self", conclusion: "fixed", fix_commit: head }] });
  check("claim §9.3 / report", rep.ok && rep.data.has_mr, `round_report 带 MR → has_mr=${rep.data?.has_mr} auto_fetch.fetched=${JSON.stringify(rep.data?.auto_fetch?.fetched?.map((x: any) => `${x.check}:${x.outcome}`))}`);

  // §9.4 门：先红，看缺项与 hint
  const g1 = await call("gate_check", { project: P, mr_iid: 512 });
  check("claim §9.4", g1.ok && g1.data.result === "fail", `gate_check → ${g1.data?.result}，缺：${g1.data?.missing?.map((x: any) => `${x.kind}:${x.ref}（${x.hint}）`).join("；")}`);
  // 人在对话里说 C3 对照表看过了 → §8 人工看代登记
  const ev = await call("evidence_fetch", { project: P, task: "#104", source: "manual", check: "C3", outcome: "pass", quote: "【走查模拟】对照表我看了，5 项都对得上", commit: head });
  check("claim §8 manual", ev.ok, `evidence_fetch manual（智能体代登记人的原话）→ ${ev.ok ? "ok" : ev.code + " " + ev.message}；regate=${JSON.stringify(ev.data?.regate ?? null)}`);
  const g2 = await call("gate_check", { project: P, mr_iid: 512 });
  check("claim §9.4-5", g2.ok && g2.data.result === "pass" && g2.data.next?.waiting_on !== "agent" && g2.data.review_url, `gate_check → ${g2.data?.result}；review_url=${g2.data?.review_url}；gitlab.status.ok=${g2.data?.gitlab?.status?.ok} note.ok=${g2.data?.gitlab?.note?.ok}；next=「${g2.next?.text}」(${g2.next?.waiting_on})；command=${g2.next?.command ?? "无"}`);
  const st = gl.statusesOf(GL, head).map((x: any) => `${x.name}:${x.state}`);
  check("claim §9.4", st.includes("gix/gate:success"), `假 GitLab 提交状态：${st.join(", ")}；MR 备注 ${gl.notesOf(GL, 512).filter((n: any) => n.body.startsWith("**GIX 合入门**")).length} 条`);
  await call("milestone", { project: P, task: "#104", sessionId: S, name: "门绿", note: "等人看审阅页后在 GitLab 合入" });

  // report：hook 自动报 token（按 session_id 找任务）
  const tr = await call("trail_report", { session_id: CC, source: "hook", model: "claude-opus-4-1", input_tokens: 1000, output_tokens: 2000 });
  check("report token", tr.ok && tr.data.recorded === true && tr.data.task === "media-platform#104", `trail_report（只带 session_id，模拟 hook）→ recorded=${tr.data?.recorded} task=${tr.data?.task}`);

  // 「继续做 #104」：上一段已汇报，再领 = 新一段；再收尾
  const c2 = await call("task_claim", { project: P, task: "media-platform#104", sessionId: S, session_id: CC });
  check("claim §1 继续做", c2.ok && c2.data.package.segment.n === 2 && c2.data.package.last_segment?.abnormal === false, `继续做 → 第 ${c2.data?.package?.segment?.n} 段，last_segment.abnormal=${c2.data?.package?.last_segment?.abnormal}，open_review_findings=${c2.data?.package?.open_review_findings?.length}`);
  const rep2 = await call("round_report", { project: P, task: "#104", sessionId: S, done: "门绿，交给人审阅", remaining: "人看审阅页后在 GitLab 合入；C4 合入后验收" });
  check("report", rep2.ok, `round_report 收尾 → next=「${rep2.next?.text}」`);

  const v = (await human("task_get", { task: "media-platform#104" })).data;
  check("审阅页", v.state === "in_review" && v.gate.state === "pass", `task_get：${v.state_label}、门 ${v.gate.label}、时间线 ${v.process.timeline.map((e: any) => e.kind + (e.text ? `「${e.text}」` : "")).join(" → ")}`);
  check("审阅页", v.process.sessions?.length === 1 && v.process.asks?.[0]?.answer?.quote, `过程：会话 ${v.process.sessions?.length} 个（${v.process.summary?.headline}）；发问原话「${v.process.asks?.[0]?.answer?.quote}」`);

  // gix-intake：已有 issue 直接建任务；没 issue 的线索出立项卡
  const op = await call("task_open", { project: P, task: "media-platform#86" });
  check("intake §1", op.ok && op.data.created === true && (await call("card_list", { project: P, type: ["intake"] })).data.cards.length === 0, `task_open #86 → created=${op.data?.created}，没出立项卡`);
  const lead = await call("lead_record", { project: P, kind: "defect", text: "【走查模拟】往回拖时两片同时下", source_type: "conversation", source_ref: `session:${S}` });
  const dr = await call("intake_draft", { project: P, kind: "defect", title: "往回拖两片同时下", leads: [lead.data.code], summary: "一条线索", scope: { do: ["往回拖只下一片"], not: [] }, priority: { level: "medium", reason: "中 × 偶发" }, issue: { mode: "create" } });
  check("intake §2", dr.ok && /^K-/.test(dr.data.card ?? ""), `lead_record ${lead.data?.code} → intake_draft → 立项卡 ${dr.data?.card}；next.command=${dr.next?.command}`);
  const di = await call("card_decide", { project: P, card: dr.data.card, decision: "confirm", via: "chat", humanQuote: "【走查模拟】确认立项" });
  check("intake §2.4 / decide", di.ok, `立项卡 confirm → ${JSON.stringify(di.data?.task ?? di.data?.status)}；next.command=${di.next?.command}`);

  // 失败码：GitLab 没有的 issue
  const nf = await call("task_claim", { project: P, task: "#999", sessionId: S });
  check("claim §1 失败码", !nf.ok, `task_claim #999 → ${nf.code}：${nf.message}`);
} finally {
  await mcp.close();
  await app.close();
  await env.cleanup();
  console.log(failures ? `\n走查：${failures} 处不符` : "\n走查：全部符合");
  process.exit(failures ? 1 : 0);
}
