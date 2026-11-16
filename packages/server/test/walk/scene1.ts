import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { runWrite, upsertProject, w2 } from "@gix3/core";
import { createTestEnv, type TestEnv } from "@gix3/core/testing";
import { createApp } from "../../src/app.ts";
import { GL_PATH, REMOTE_DIR, REMOTE_REG, hex64, junit, seedCi, sha } from "../../../core/test/w2/seed.ts";

/**
 * 场景一走查（W4）：起一个带假 GitLab / 假 Remote 的临时服务，按技能文字一步步用 HTTP 调工具，
 * 模拟智能体照 gix-lead → gix-intake → gix-decide → gix-claim（方案轮）→ gix-decide → gix-report →
 * gix-claim（修复轮）→ gix-verify → gix-report → gix-merge 操作。目的：检验技能写的入参与真实工具一致。
 * 每一步记一行：技能 · 工具 · 结果 · next。另附「探针」：技能里刻意不用、但容易写错的写法，记录工具的实际反应。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(HERE, "../../../../deploy/hooks/session-end.sh");
const TOKEN = "gix3_walk_token";
const P = "h5player";
const S_PLAN = "cc-walk-plan";
const S_FIX = "cc-walk-fix";
const HEAD_TEST = sha("1");
const HEAD_FIX = sha("2");
const MR = 307;
const RUNS = [1, 2, 3, 4, 5].map((i) => `run-b17-${i}`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Env = { ok: boolean; data?: any; next?: { text: string; waiting_on: string; command?: string }; code?: string; message?: string; hint?: string };

export interface WalkStep {
  n: number;
  skill: string;
  tool: string;
  ok: boolean;
  summary: string;
  next?: string;
  probe?: boolean;
  /** 技能里写明会失败、用来演示失败码处理的一步 */
  expectedFail?: boolean;
}

export interface WalkResult {
  base: string;
  steps: WalkStep[];
  findings: string[];
}

export async function runWalk(o: { port: number; keep?: boolean; log?: (line: string) => void }): Promise<WalkResult> {
  const env: TestEnv = await createTestEnv("w4_walk");
  const app: FastifyInstance = await createApp({ deps: env.deps, token: TOKEN, logLevel: "silent" });
  const base = await app.listen({ host: "127.0.0.1", port: o.port });
  env.deps.config.publicUrl = base;
  const steps: WalkStep[] = [];
  const findings: string[] = [];
  const say = (s: WalkStep) => {
    steps.push(s);
    o.log?.(`[${String(s.n).padStart(2, "0")}] ${s.probe ? "探针 " : ""}${s.skill} · ${s.tool} → ${s.ok ? "ok" : "失败"}：${s.summary}${s.next ? `\n     next：${s.next}` : ""}`);
  };
  let n = 0;
  async function call(skill: string, tool: string, body: Record<string, unknown>, actor: string, summarize: (e: Env) => string, opt: { probe?: boolean; expectFail?: string } = {}): Promise<Env> {
    const r = await fetch(`${base}/api/tools/${tool}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-gix3-actor": actor },
      body: JSON.stringify(body),
    });
    const e = (await r.json()) as Env;
    const next = e.next ? `${e.next.text}（等 ${e.next.waiting_on}）${e.next.command ? ` ⟶ ${e.next.command}` : ""}` : undefined;
    say({ n: ++n, skill, tool, ok: e.ok, summary: e.ok ? summarize(e) : `${e.code} ${e.message} / ${e.hint}`, next, probe: opt.probe, expectedFail: !!opt.expectFail });
    if (opt.expectFail) {
      if (e.ok || e.code !== opt.expectFail) throw new Error(`第 ${n} 步 ${tool} 期望失败 ${opt.expectFail}，实得 ${e.ok ? "ok" : e.code}`);
    } else if (!e.ok) throw new Error(`第 ${n} 步 ${tool} 失败：${e.code} ${e.message}`);
    return e;
  }
  // 智能体（MCP 无会话头 = agent:anonymous，靠入参 sessionId）与人
  const AGENT = "agent:anonymous";
  const HUMAN = "human:qingkong";

  try {
    // ── 准备：项目（deploy/gix3.sh project 等价）、项目规则（人写）──
    await runWrite(env.db, { kind: "system", id: "deploy" }, { action: "project.upsert" }, (w) => upsertProject(w, { key: P, gitlab_path: GL_PATH }));
    await call("（人）", "rule_upsert", { project: P, paths: ["src/fhls/foreground*"], must_have: [{ category: "iphone" }], tier: "medium", reason: "回前台恢复要真机证明" }, HUMAN, (e) => `规则 ${e.data.id?.slice?.(0, 8) ?? "已建"}`);

    // ── gix-lead ──
    const tools = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }).then((r) => r.json() as Promise<{ result: { tools: Array<{ name: string }> } }>);
    const names = new Set(tools.result.tools.map((t) => t.name));
    say({ n: ++n, skill: "装机", tool: "MCP tools/list", ok: true, summary: `${names.size} 个工具；trace ${names.has("trace") ? "有" : "没有（W3 未合入，gix-claim 按「有则用」走 trace_source 手写）"}` });
    await call("gix-lead", "lead_record", { project: P, kind: "defect", text: "客户：iPhone 切到后台 20 秒再回来，画面卡住不动", source_type: "customer_feedback", source_ref: "doc://feedback/1114" }, AGENT, (e) => `${e.data.code} 待立项`);
    await call("gix-lead", "lead_record", { project: P, kind: "defect", text: "iOS 回前台偶发卡帧", source_type: "conversation", source_ref: `session:${S_PLAN}` }, AGENT, (e) => `${e.data.code}`);

    // ── gix-intake ──
    await call("gix-intake", "lead_list", { project: P, status: ["pending"] }, AGENT, (e) => `${e.data.leads.length} 条待立项`);
    await call("gix-intake", "rule_match", { project: P, paths: ["src/fhls/foreground.ts"] }, AGENT, (e) => JSON.stringify(e.data).slice(0, 120));
    const draft = await call(
      "gix-intake",
      "intake_draft",
      {
        project: P, kind: "defect", title: "iPhone 切后台 20 秒回来，画面卡住", leads: ["L-1", "L-2"], duplicates: [{ lead: "L-2", of: "L-1" }],
        summary: "两条线索是同一件事：iOS Safari 切后台约 20 秒后回前台，画面停住",
        scope: { do: ["回前台后画面能继续播放"], not: ["Android 后台恢复（另立）"] },
        priority: { level: "high", reason: "严重度 高 × 频率 7/10" }, severity: "normal", paths: ["src/fhls/foreground.ts"], issue: { mode: "create" },
        questions: [{ id: "q1", text: "Android 要不要一起查？", options: [{ id: "no", label: "不，另立" }, { id: "yes", label: "一起查" }], suggestion: { option: "no", reason: "范围小、先保 iPhone" } }],
      },
      AGENT,
      (e) => `任务 ${e.data.task} ${e.data.tier}（规则档 ${e.data.rule_tier}），卡 ${e.data.card}，skipped=${e.data.skipped}`,
    );
    const task = draft.data.task as string;
    const k1 = draft.data.card as string;

    // ── gix-decide（立项卡）──
    const c1 = await call("gix-decide", "card_get", { project: P, card: k1 }, AGENT, (e) => `${e.data.type_label}「${e.data.title}」；题：${e.data.questions.map((q: { id: string; preselected?: string }) => `${q.id}${q.preselected ? `(默认 ${q.preselected})` : ""}`).join("、")}；${e.data.lock_preview}`);
    if (!c1.data.questions.find((q: { id: string }) => q.id === "tier")?.preselected) findings.push("立项卡档位题没有预选规则档");
    await call("gix-decide", "card_decide", { project: P, card: k1, decision: "confirm", answers: {}, via: "chat", humanQuote: "可以" }, AGENT, () => "", { expectFail: "need_answer" });
    await call("gix-decide", "card_decide", { project: P, card: k1, decision: "confirm", answers: { q1: "no" }, via: "chat", humanQuote: "立项，Android 另立，中档没问题" }, AGENT, (e) => `${e.data.card} ${e.data.status} → ${e.data.stage}，issue #${e.data.effects?.issue?.iid}`);

    // ── gix-claim 方案轮 ──
    await call("gix-claim", "updates", { project: P, sessionId: S_PLAN }, AGENT, (e) => `${e.data.events?.length ?? 0} 条动静`);
    const h1 = await call("gix-claim", "task_claim", { project: P, task, sessionId: S_PLAN }, AGENT, (e) => `第 ${e.data.handoff.round.n} 轮 ${e.data.handoff.round.label}（${e.data.handoff.round.actor}）；todo ${e.data.handoff.todo.length} 条；规则 ${e.data.handoff.rules.length} 条`);
    if (h1.data.handoff.round.actor !== `agent:${S_PLAN}`) findings.push("领取轮次 actor 不是 agent:<sessionId>");
    await call("gix-claim", "plan_submit", { project: P, task, body: "x", impact_paths: ["src/fhls/foreground*"] }, AGENT, () => "", { expectFail: "need_root_cause" });
    await call("gix-claim", "defect_update", { project: P, task, update: { step: "reproduce", criteria: "回前台 3 秒内画面不动算卡住", result: "切后台 20 秒 ×10 → 7 次卡住", scenario: "iPhone 15 · iOS 18 · Safari · 直播流", evidence_ref: "rm-repro-1" } }, AGENT, (e) => `sub_status=${e.data.sub_status}`);
    await call("gix-claim", "defect_update", { project: P, task, update: { step: "root_cause", summary: "回前台只信播放状态，没看画面是否在走", location: "src/fhls/foreground.ts:142" } }, AGENT, (e) => `sub_status=${e.data.sub_status}`);
    await call("gix-claim", "defect_update", { project: P, task, update: { step: "trace_source", summary: "foreground.ts:142 来自提交 abc1234（!244 R-12），当时没有真机检查项", chain: ["提交 abc1234", "!244", "R-12"] } }, AGENT, (e) => `sub_status=${e.data.sub_status}`);
    const plan = await call(
      "gix-claim",
      "plan_submit",
      {
        project: P, task, body: "## 根因\n回前台只信状态\n## 改法\n回前台后看画面时间是否前进，不前进就重新拉流\n## 放弃\n定时轮询（耗电）",
        impact_paths: ["src/fhls/foreground*"], explain_html: "<!doctype html><title>方案图解</title><h1>回前台只信状态 → 改成看画面</h1>",
        questions: [{ id: "q1", text: "画面不动多久判卡住？", options: [{ id: "a", label: "3 秒" }, { id: "b", label: "5 秒" }], suggestion: { option: "a", reason: "复现时卡住都超过 5 秒" } }],
      },
      AGENT,
      (e) => `方案 v${e.data.plan_version} ${e.data.plan_status}，图解 ${e.data.explain_url}，卡 ${e.data.card ?? "无（中档等验证设计）"}`,
    );
    const html = await fetch(plan.data.explain_url);
    say({ n: ++n, skill: "gix-decide", tool: "GET 图解链接", ok: html.status === 200, summary: `HTTP ${html.status} ${html.headers.get("content-type")}` });
    const assertions = REMOTE_REG.assertions; // 假 Remote 的封存报告是预先录好的，断言必须与之一字不差（见走查文档）
    const verify = await call(
      "gix-claim",
      "verify_submit",
      {
        project: P, task, explain_html: "<!doctype html><title>验证图解</title><h1>怎么证明修好了</h1>",
        checks: [
          { name: "回前台后画面在走", category: "unit", needs_red_first: true, criteria: { text: "模拟回前台、画面时间不前进 → 3 秒内重新拉流", tests: ["src/fhls/__tests__/foreground.test.ts › 切后台 20 秒回来画面继续走"] }, test_draft: "准备：播放中\n操作：切后台 20 秒再回前台，画面时间冻结\n判断条件：3 秒内触发重新拉流" },
          { name: "iPhone 切后台 20 秒 ×5", category: "iphone", required_level: "sealed", criteria: { text: "5/5 回前台 3 秒内画面在走", expect: { assertions, min_runs: 5 } }, test_draft: "准备：iPhone 打开直播\n操作：切后台 20 秒回前台 ×5\n判断条件：每次 3 秒内画面时间前进" },
        ],
      },
      AGENT,
      (e) => `验证设计 v${e.data.verify_version}，检查项 ${e.data.checks.map((c: { code: string; category: string }) => `${c.code}:${c.category}`).join(" ")}，规则缺项 ${e.data.missing_by_rule.length}，卡 ${e.data.card}（${e.data.card_type}）`,
    );
    const k2 = verify.data.card as string;

    // ── gix-decide（方案与验证卡）──
    await call("gix-decide", "card_get", { project: P, card: k2 }, AGENT, (e) => `${e.data.type_label}；图解 ${JSON.stringify(e.data.explain_urls)}；检查项 ${e.data.checks?.length}；缺项 ${e.data.missing_by_rule.length}；${e.data.lock_preview}`);
    await call("gix-decide", "card_decide", { project: P, card: k2, decision: "confirm", answers: { q1: "a" }, via: "chat", humanQuote: "3 秒，按你的验证清单来" }, AGENT, (e) => `${e.data.card} ${e.data.status} → ${e.data.stage}`);

    // ── gix-report（方案轮）──
    await call("gix-report", "round_report", { project: P, task, sessionId: S_PLAN, done: "复现 7/10、根因 foreground.ts:142、方案 v1 与验证设计 v1 已确认", decisions: ["卡住判据 3 秒（K-2 人选）"], remaining: "修复：先推测试再推修复" }, AGENT, (e) => `第 ${e.data.n} 轮结束，stage=${e.data.stage}`);

    // ── gix-claim 修复轮（新会话）──
    const h2 = await call("gix-claim", "task_claim", { project: P, task, sessionId: S_FIX }, AGENT, (e) => `第 ${e.data.handoff.round.n} 轮 ${e.data.handoff.round.label}；检查项 ${e.data.handoff.checks.map((c: { code: string; required_level: string }) => `${c.code}:${c.required_level}`).join(" ")}；上一轮异常=${e.data.handoff.last_round?.abnormal}`);
    if (h2.data.handoff.checks.find((c: { category: string }) => c.category === "iphone")?.required_level !== "sealed") findings.push("真机检查项 required_level 不是 sealed");

    // 会话结束钩子：修复轮在途时结束会话 → 提醒（dry-run）
    const hookHome = mkdtempSync(path.join(tmpdir(), "gix3-hook-"));
    writeFileSync(path.join(hookHome, "token"), `${TOKEN}\n`);
    writeFileSync(path.join(hookHome, "config.yaml"), `port: ${new URL(base).port}\n`);
    const hookOut = await new Promise<string>((resolve) => {
      const c = execFile("bash", [HOOK], { env: { ...process.env, GIX3_HOME: hookHome, GIX3_HOOK_DRY_RUN: "1" }, timeout: 15000 }, (_err, out, errOut) => resolve(`${out}${errOut}`.trim()));
      c.stdin?.end(JSON.stringify({ session_id: S_FIX, reason: "other" }));
    });
    say({ n: ++n, skill: "会话结束钩子", tool: "deploy/hooks/session-end.sh", ok: hookOut.includes(task), summary: hookOut || "（无输出）" });

    // 先推测试：CI 红在断言上 → evidence_fetch 让 GIX 看到第一次红、锁测试指纹
    seedCi(env, { mrIid: MR, head: HEAD_TEST, pipelineId: 44361, jobId: 90001, junit: junit("assertion"), testFileSha: hex64("7") });
    await call("gix-claim", "evidence_fetch", { project: P, task, source: "ci", mr_iid: MR }, AGENT, (e) => `取到 ${e.data.fetched.map((f: { check: string; outcome: string }) => `${f.check}:${f.outcome}`).join(" ")}；锁定指纹 ${e.data.locked.map((l: { check: string }) => l.check).join(" ") || "无"}`);
    await call("gix-claim", "task_renew", { project: P, task, sessionId: S_FIX }, AGENT, (e) => `续到 ${e.data.expires_at}`);
    // 再推修复：CI 绿
    seedCi(env, { mrIid: MR, head: HEAD_FIX, pipelineId: 44362, jobId: 90002, junit: junit("pass"), testFileSha: hex64("7") });

    // ── gix-verify ──
    const reg = await call("gix-verify", "verify_register", { project: P, task, check: "C2", package_fingerprint: REMOTE_REG.fingerprint, commit: HEAD_FIX, scenario: { name: "切后台 20 秒回前台" }, assertions, min_runs: 5 }, AGENT, (e) => `登记 ${e.data.registration}，${e.data.assertions.length} 条断言，至少 ${e.data.min_runs} 次`);
    const registration = reg.data.registration as string;
    const report = JSON.parse(readFileSync(path.join(REMOTE_DIR, "report.json"), "utf8"));
    for (const id of RUNS) env.deps.ports.remote.put(id, readFileSync(path.join(REMOTE_DIR, "runs", `${id}.json`), "utf8"), { report });
    say({ n: ++n, skill: "gix-verify", tool: "（假 Remote：5 次运行封存，debugId=dbg-b17）", ok: true, summary: RUNS.join(",") });

    // 审核意见（gix-report：先登记、下结论）
    const f = await call("gix-report", "review_finding_add", { project: P, task, text: "重新拉流前没清旧的计时器", by_kind: "model", by: "gpt-review" }, AGENT, (e) => `意见 ${String(e.data.finding).slice(0, 8)}`);
    await call("gix-report", "review_finding_conclude", { project: P, finding: f.data.finding, conclusion: "fixed", fix_commit: HEAD_FIX }, AGENT, (e) => `${e.data.conclusion ?? "已下结论"}`);

    // 探针：W2-D5 的字符串写法、W1 schema 的字段名
    await call("（探针）", "round_report", { project: P, task, sessionId: S_FIX, done: "探针", evidence: ["ci:mr/307"] }, AGENT, () => "", { probe: true, expectFail: "bad_input" });
    findings.push("round_report.evidence 只收对象：W2-D5 写的字符串写法（ci:mr/307、remote:V-…:dbg:run…）被 zod 拒（bad_input）；技能改用对象写法");

    // ── gix-report（修复轮）──
    const ev = [
      { source: "ci", mr_iid: MR },
      { source: "remote", check: "C2", registration, debug_id: "dbg-b17", run_ids: RUNS },
    ];
    await call(
      "gix-report",
      "round_report",
      {
        project: P, task, sessionId: S_FIX, done: "先推测试（CI 红在断言上）再推修复（CI 绿）；iPhone 跑 5 次已封存", decisions: ["重新拉流前清计时器"], remaining: "合入",
        mr_iid: MR, mr_url: `https://gitlab.iptco.me/${GL_PATH}/-/merge_requests/${MR}`, source_branch: "fix/b-1-foreground", head_sha: HEAD_FIX,
        changed_paths: ["src/fhls/foreground.ts", "src/fhls/__tests__/foreground.test.ts"], evidence: ev,
        review_findings: [{ text: "重新拉流前没清旧的计时器", by_kind: "model", by: "gpt-review", conclusion: "fixed", fix_commit: HEAD_FIX }],
        log: "/tmp/walk.log",
      },
      AGENT,
      (e) => `第 ${e.data.n} 轮结束，stage=${e.data.stage}；存下的证据位置 ${e.data.report.evidence.length} 条`,
    );
    const stored = await env.db.query("select report from round where task_id = (select id from task where code = $1) and n = 2", [task]);
    const kept = stored.rows[0].report.evidence[1];
    if (!Array.isArray(kept.run_ids)) findings.push("round_report 没保住 evidence 的 run_ids / debug_id（passthrough 失效）");
    await call("gix-report", "evidence_fetch", { project: P, task, source: "report" }, AGENT, (e) => `取到 ${e.data.fetched.map((f: { check: string; outcome: string; level: string }) => `${f.check}:${f.outcome}/${f.level}`).join(" ")}、认不出 ${e.data.unrecognized.length}、出错 ${e.data.errors.length}`);
    await call("gix-report", "check_status", { project: P, task, mr_iid: MR }, AGENT, (e) => e.data.checks.map((c: { code: string; state: string }) => `${c.code}:${c.state}`).join(" "));

    // 探针：用 W1 schema 描述里的字段名（run_id / pipeline）写证据位置，GIX 认不出
    const w1Style = { source: "remote", check: "C2", registration, run_id: RUNS[0] };
    const parsed = w2.parseEvidenceRef(w1Style);
    say({ n: ++n, skill: "（探针）", tool: "w2.parseEvidenceRef（W1 描述的字段名 run_id）", ok: parsed !== null, probe: true, summary: parsed ? JSON.stringify(parsed) : "认不出（null）：W1 round_report 描述写 run_id / pipeline / job / report_path，W2 取证读 run_ids / pipeline_id / job_id / path" });
    if (!parsed) findings.push("round_report.evidence 的字段说明（run_id / pipeline / job / report_path）与 W2 取证读的字段（run_ids / pipeline_id / job_id / path / debug_id）不一致；照 W1 说明写会被当成「认不出」；技能按 W2 字段名写");

    // ── gix-merge ──
    const g = await call("gix-merge", "gate_check", { project: P, mr_iid: MR }, AGENT, (e) => `result=${e.data.result} head_sha=${String(e.data.head_sha).slice(0, 8)} 版本 ${e.data.version}；缺 ${e.data.missing.length}${e.data.missing.length ? `：${e.data.missing.map((m: { ref: string; state?: string }) => `${m.ref} ${m.state ?? ""}`).join("、")}` : ""}；自动取证 ${e.data.auto_fetch?.fetched?.length ?? 0} 条`);
    if (g.data.result !== "pass") findings.push(`合入门没过：${JSON.stringify(g.data.missing)}`);
    say({ n: ++n, skill: "gix-merge", tool: "（照 next 合入）", ok: true, summary: `NO_PROXY=gitlab.iptco.me no_proxy=gitlab.iptco.me ${g.next?.command ?? "?"} --yes（走查不真合）；MR 备注：${env.deps.ports.gitlab.notesOf(GL_PATH, MR).map((x) => x.body).join(" | ")}` });
    await call("gix-merge", "task_get", { project: P, task }, AGENT, (e) => `stage=${e.data.stage ?? e.data.task?.stage}`);
    return { base, steps, findings };
  } finally {
    await app.close();
    if (!o.keep) await env.cleanup();
  }
}
