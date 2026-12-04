import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** 10-map.js 是浏览器里的普通脚本（全局函数）；这里放进 vm 沙箱跑，取出换算函数直接测 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = (() => {
  const ctx = vm.createContext({});
  vm.runInContext(`${readFileSync(path.join(SRC_DIR, "10-map.js"), "utf8")}\n;globalThis.__M={lvSelfItems,lvJudgeDev,lvNeedsAlign,lvCheckMark,lvValTxt,lvTask,lvGate,lvCheck,lvAsk,lvPolicy,lvLead,lvRelease,lvExplainCheck,lvExplainBlock,lvExplainPath,lvRefKey,lvRefTokens,lvShortPath,lvCost,lvTokens,lvTimeline,lvComments,lvDur,lvPlain,lvBase,lvForge,lvMrMark,lvMrUrl,lvDiffUrl,lvCompareUrl,lvBlobUrl};`, ctx);
  return (ctx as { __M: unknown }).__M;
})();

const NOW = Date.parse("2026-11-16T14:20:00Z");
const ck = (o: Record<string, unknown>) => ({ code: "C1", name: "连续两段慢就降一档", category: "unit", category_label: "单测", when: "pre_merge", source: "rule", state: "pass", reason: "1 条单测全部通过", hint: "", evidence_ids: ["e1"], reused: false, test_fingerprint: "a".repeat(64), test_changed: null, criteria: { text: "两段都慢就降", tests: ["t › x"] }, ...o });
/**
 * 第 17 版：门的结论只读服务端 release_state（core task/release-state.ts）。夹具按门的状态给一份最小的放行状态，
 * 测的是界面把它原样映射成任务列表 / 队列用的门，不在客户端另算。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rsFor(v: any): any {
  const g = v.gate || {};
  const blocked = (kind: string, text: string, who = "agent") => ({ k: "blocked", main: "不能合", sub: text, blocker: { kind, text, who }, notes: [], dev: false });
  if (v.status === "merged" || v.status === "done" || g.state === "merged") return { k: "merged", main: "已合入", notes: [] };
  if (!v.mr) return { k: "none", main: "还没到合入", notes: [] };
  if (g.stale) return blocked("legacy", "门是按旧规则判的，要重判");
  if (g.state === "pass") return { k: "ok", main: "可以合", sub: "和约定一致", notes: [], dev: false, line: "可以合 · 和约定一致" };
  if (g.state === "stale") return blocked("running", "这一版的检查还在跑", "gix");
  if (g.state === "fail") {
    const m = (g.missing || [])[0];
    if (!m) return blocked("unknown", "还不能合");
    if (m.kind === "dependency") return blocked("dependency", `依赖 ${m.ref} 还没合入`);
    return blocked(m.kind, m.reason || m.kind);
  }
  return { k: "none", main: "还没到合入", notes: [] };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function view(o: Record<string, unknown> = {}): any {
  const v = viewRaw(o);
  return "release_state" in o ? v : { ...v, release_state: rsFor(v) };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function viewRaw(o: Record<string, unknown> = {}): any {
  return {
    ref: "h5player#505", project: "h5player", code: "#505", issue_iid: 505, title: "弱网时自动降清晰度", kind: "requirement", status: "open", state: "in_review",
    page_url: "http://127.0.0.1:7331/ui/#/tasks/h5player-505",
    issue: { iid: 505, url: "https://gitlab.x/g/h5player/-/issues/505", title: "弱网时自动降清晰度", fetched: true },
    mr: { iid: 306, head_sha: "c".repeat(40), state: "opened", merged_at: null },
    gate: { state: "pass", label: "可以合", head_sha: "c".repeat(40), at: "2026-11-16T12:20:00Z", missing: [], explain_check: { ok: true, size: "standard", size_label: "标准版", words: 471, limit: 600, problems: [] }, gitlab: { ok: true } },
    conclusion: "网变慢时自动降一档清晰度。", attention: [],
    plan: { version: 3, summary: "网变慢时自动降一档", explain_url: "http://127.0.0.1:7331/explain/h5player/505/v3", impact_paths: ["src/abr/controller.ts"] },
    checks: { rule: [ck({})], agent: [ck({ code: "C2", name: "稳住 10 秒才升回", source: "agent", evidence_ids: [] })], rules_hit: [{ paths: ["src/abr/**"] }], none_required: false },
    changes: { fetched: true, files: [{ path: "src/abr/controller.ts", in_scope: true }, { path: "src/abr/box.ts", in_scope: false }] },
    release: { version: "5.2.9", status: "preparing" },
    process: {
      summary: { duration_ms: 7800000, asks: 1, review_rounds: 1, cost: { cny: 14.2, partial: false, tokens: { input: 200000, output: 130000, cache_read: 0, cache_write: 0 }, models: ["claude-opus"] }, headline: "2 小时 10 分 · 约 ¥14 · 问过你 1 次 · 审核 1 轮" },
      timeline: [
        { at: "2026-11-16T10:10:00Z", kind: "milestone", text: "看完代码", note: "在 controller", actor: "agent:s1" },
        { at: "2026-11-16T10:20:00Z", kind: "plan", text: "方案 v1", version: 1, explain_url: "http://127.0.0.1:7331/explain/h5player/505/v1" },
        { at: "2026-11-16T10:40:00Z", kind: "plan", text: "方案 v3", version: 3, explain_url: "http://127.0.0.1:7331/explain/h5player/505/v3" },
        { at: "2026-11-16T10:50:00Z", kind: "ask", text: "降档要提示吗？", card: "K-2", mode: "blocking" },
        { at: "2026-11-16T11:00:00Z", kind: "answer", text: "不用", card: "K-2", option: "不提示", by: "human:me" },
        { at: "2026-11-16T11:50:00Z", kind: "review_round", n: 1, by: "GLM", by_kind: "model", findings: [{ id: "f1" }] },
        { at: "2026-11-16T12:20:00Z", kind: "gate", text: "门：通过", result: "pass", head_sha: "c".repeat(40) },
      ],
      asks: [{ code: "K-2", status: "confirmed", options: [{ id: "a", label: "不提示" }, { id: "b", label: "提示" }], suggestion: { option: "a" } }],
      review_rounds: [{ n: 1, by_kind: "model", by: "GLM", findings: [{ id: "f1", text: "排除偶发", conclusion: "fixed", fix_commit: "6b21aaaa" }] }],
      segments: [{ n: 1, actor: "agent:s1" }],
      sessions: [{ session_id: "s1", model: "claude-opus", duration_ms: 3600000, cost_cny: 14.2, transcript_path: "~/.claude/x.jsonl", summary: "做完", started_at: "2026-11-16T10:10:00Z" }],
    },
    archive: { leads: [], issues: [{ role: "main", issue_iid: 505 }], dependencies: [] },
    now: { text: "门变绿，等你看", at: "2026-11-16T12:20:00Z" },
    next: { claim_command: "继续做 #505" },
    ...o,
  };
}
const EV = [{ id: "e1", check: "C1", source: "ci", level: "independent", outcome: "pass", commit_sha: "c".repeat(40), job_ref: "ci:pipeline/8812/job/1", facts: { pipeline_id: 8812, cases: [{ ref: "t › x", status: "passed" }], reason: "1 条单测全部通过" }, fetched_at: "2026-11-16T12:10:00Z" }];

describe("任务换算（task_get → 审阅页）", () => {
  it("门绿：key / 门 / 图解 / 检查项两组 / 改动文件 / 花费都按服务端给的来", () => {
    const t = M.lvTask(view(), { me: "me", mainProject: "h5player", evidence: EV, now: NOW });
    expect(t.key).toBe("h5player-505");
    expect(t.ref).toBe("#505");
    expect(t._g).toMatchObject({ k: "green", dev: false });
    expect(t.mr).toBe("!306");
    expect(t.mrUrl).toBe("https://gitlab.x/g/h5player/-/merge_requests/306");
    expect(t.x).toMatchObject({ size: "标准版", version: "v3", audit: true, file: "h5player/505/v3", summary: "网变慢时自动降一档清晰度。" });
    expect(t.checks.map((c: { id: string; src: string; st: string; tier: string | null }) => [c.id, c.src, c.st, c.tier])).toEqual([["C1", "rule", "ok", "ind"], ["C2", "self", "ok", null]]);
    expect(t.checks[0].from).toBe("CI 流水线 #8812");
    expect(t.files).toEqual([["src/abr/controller.ts", null, null, null, true], ["src/abr/box.ts", null, null, null, false]]);
    expect(t.cost).toBe(14.2);
    expect(t.tok).toBe("约 33 万 token");
    expect(t.headline).toContain("约 ¥14");
    expect(t.sessions[0]).toMatchObject({ model: "claude-opus", cost: 14.2, dur: "1 小时" });
    expect(t.rel).toBe("5.2.9");
  });
  it("过程时间线：节点种类、旧版方案能点开、问答原话、审核意见下标", () => {
    const t = M.lvTask(view(), { me: "me", now: NOW });
    expect(t.tl.map((n: { k: string }) => n.k)).toEqual(["stage", "stage", "stage", "ask", "ans", "review", "gate"]);
    expect(t.tl[1].old).toBe("h5player/505/v1");
    expect(t.tl[2].old).toBeNull();
    expect(t.tl[2].note).toBe("当前版");
    expect(t.tl[3].opts).toBe("A 不提示（建议） / B 提示");
    expect(t.tl[4]).toMatchObject({ title: "你答：不提示", quote: "不用" });
    expect(t.tl[5].cm).toEqual([0]);
    expect(t.comments[0]).toMatchObject({ t: "排除偶发", c: "改了", commit: "6b21aaa", who: "复审（换模型 · GLM）" });
  });
  it("K2 / K3 字段没有时给 null，不造数据", () => {
    const v = view({ gate: { state: "pass", head_sha: "c".repeat(40), missing: [], explain_check: null } });
    (v.process.summary as Record<string, unknown>).cost = null;
    (v.process.summary as Record<string, unknown>).headline = undefined;
    const t = M.lvTask(v, { me: "me", now: NOW });
    expect(t.cost).toBeNull();
    expect(t.tok).toBeNull();
    expect(t.x.audit).toBeNull();
    expect(t.x.size).toBeNull();
  });
  it("没交方案、没合入请求：门「还没到」，图解为空，现在取最近节点", () => {
    const t = M.lvTask(view({ plan: null, mr: null, gate: { state: "not_yet", missing: [] }, now: null, changes: { fetched: false, files: [] } }), { me: "me", now: NOW });
    expect(t._g.k).toBe("none");
    expect(t.x).toBeNull();
    expect(t.files).toBeNull();
    expect(t.now).toBe("门：通过");
  });
  it("已合入 / 完成；绕过合入时标绕过", () => {
    expect(M.lvTask(view({ status: "done", state: "done", gate: { state: "merged", missing: [] } }), { me: "me" })._g.k).toBe("merged");
    const b = M.lvTask(view({ status: "merged", gate: { state: "merged", missing: [] }, attention: [{ kind: "gate_bypass" }] }), { me: "me" });
    expect(b._g.k).toBe("bypass");
    expect(b.merged).toBeTruthy();
    expect(b.done).toBe(false);
  });
});

describe("门的缺项换算", () => {
  const base = (missing: unknown[], extra: Record<string, unknown> = {}) => view({ gate: { state: "fail", head_sha: "c".repeat(40), missing, explain_check: null, ...extra } });
  it("检查项缺证据 / 未通过 / 规则 / 依赖 → 智能体在补；只缺依赖 → 等依赖", () => {
    const t = M.lvTask(base([{ kind: "check", ref: "C1", state: "fail", reason: "1 条失败" }, { kind: "check", ref: "C2", state: "missing", reason: "没证据" }, { kind: "rule", ref: "r", reason: "规则要求 iPhone 真机" }]), { me: "me" });
    expect(t._g.r).toBe("agent");
    expect(t._g.m.map((m: { k: string }) => m.k)).toEqual(["fail", "miss", "rule"]);
    expect(t._g.m[0].text).toBe("C1 单测 · 1 条失败");
    expect(t.ruleMiss).toEqual([{ cat: "规则要求 iPhone 真机", after: "C1" }]);
    const d = M.lvTask(base([{ kind: "dependency", ref: "#505", reason: "依赖没合入" }]), { me: "me" });
    expect(d._g).toMatchObject({ r: "dep", why: "依赖 #505 还没合入" });
    expect(d._g.m[0]).toMatchObject({ text: "依赖 #505 还没合入", dep: "h5player-505" });
  });
  it("你打回的那处还没撤出（服务端 release_state.k=back）→ 红、等智能体处理你的意见；门本身是绿的也一样", () => {
    const v = view({ release_state: { k: "back", main: "不能合", sub: "等 codex 撤出你打回的「降档提示」", notes: [] } });
    const t = M.lvTask(v, { me: "me" });
    expect(t._g).toMatchObject({ k: "red", r: "yours", why: "等 codex 撤出你打回的「降档提示」" });
    expect(t._g.m[0]).toMatchObject({ k: "yours" });
  });
  it("图解没过核对（精简改造 B1：门不再有 explain 缺项）→ 只提示，原因去重", () => {
    const t = M.lvTask(base([], { explain_check: { ok: false, size: "large", words: 802, limit: 750, problems: [{ kind: "words" }, { kind: "ref", detail: "引用的检查项 C9 不存在" }, { kind: "ref", detail: "引用的检查项 C9 不存在" }, { kind: "term", word: "解码器", use: "把画面解出来的那部分", advice: true }] } }), { me: "me" });
    // 第 17 版：图解核对只提示，不再由客户端塞进门的缺项；用词建议（advice）单独放
    expect(t._g.m.some((m: { k: string }) => m.k === "audit")).toBe(false);
    expect(t.x.advice).toEqual(["用了「解码器」，可以改说「把画面解出来的那部分」"]);
    expect(t.x).toMatchObject({ audit: false, size: "大版" });
  });
});

describe("旧规则门判（Codex r3 F11）", () => {
  const gv = (gate: Record<string, unknown>) => view({ gate: { head_sha: "c".repeat(40), missing: [], explain_check: null, ...gate } });
  const legacyNote = "这是旧规则下的门判，重跑 gate_check";
  it("旧绿灯（state=stale + stale:true）→ 红，智能体重跑 gate_check，不是「重新判定中」", () => {
    const t = M.lvTask(gv({ state: "stale", label: "旧规则下判的，要重跑 gate_check", stale: true, stale_note: legacyNote, rules_version: null }), { me: "me" });
    expect(t._g).toMatchObject({ k: "red", r: "agent", legacy: true });
    expect(t._g.m).toEqual([expect.objectContaining({ k: "miss", lab: "旧规则门判", text: legacyNote, who: "agent" })]);
  });
  it("旧红灯（fail + stale:true）→ 红，缺项前面加重跑提示；门判后有新提交（stale 无 stale:true）仍是「重新判定中」", () => {
    const t = M.lvTask(gv({ state: "fail", stale: true, stale_note: legacyNote, rules_version: 1, missing: [{ kind: "check", ref: "C1", state: "missing", reason: "没证据", who: "agent" }] }), { me: "me" });
    expect(t._g).toMatchObject({ k: "red", legacy: true });
    expect(t._g.m.map((m: { lab: string }) => m.lab)).toEqual(["旧规则门判", "缺证据"]);
    const re = M.lvTask(gv({ state: "stale", new_commits: true }), { me: "me" });
    expect(re._g).toMatchObject({ k: "re" });
  });
  it("合入审阅队列：新绿灯、新提交重判进队列，旧规则门判不进", () => {
    const live = readFileSync(path.join(SRC_DIR, "11-live.js"), "utf8");
    const fn = (name: string) => {
      const i = live.indexOf(`function ${name}(`);
      const j = live.indexOf("\nfunction ", i + 1);
      return live.slice(i, j);
    };
    const mk = (key: string, gate: Record<string, unknown>) => M.lvTask({ ...gv(gate), ref: `h5player#${key}`, issue_iid: Number(key) }, { me: "me" });
    const tasks = [
      mk("501", { state: "pass" }),
      mk("502", { state: "stale", new_commits: true }),
      mk("503", { state: "stale", stale: true, stale_note: legacyNote, rules_version: null }),
      mk("504", { state: "pass", stale: true, stale_note: legacyNote, rules_version: 1 }),
    ];
    const ctx = vm.createContext({ S: { askList: [], answers: {}, tasks, pol: {}, polDone: {} }, REVIEW_WAIT: {}, T: () => null, lvSelfItems: M.lvSelfItems });
    vm.runInContext(`${fn("gate")}\n${fn("lvLegacyGate")}\n${fn("queue")}\n;globalThis.__q=queue();`, ctx);
    const q = (ctx as { __q: Array<{ id: string; re: boolean }> }).__q;
    expect(q.map((x) => [x.id, x.re])).toEqual([["rv-h5player-501", false], ["rv-h5player-502", true]]);
  });
});

describe("卡、线索、发版、图解数据块", () => {
  it("发问卡：停着等 / 先按建议做，建议不预选、带理由", () => {
    const a = M.lvAsk({ code: "K-4", mode: "proceeding", waited_minutes: 75, ask: { question: "360p 还是 480p？", context: "背景", why_human: "体验取舍", options: [{ id: "a", label: "360p" }, { id: "b", label: "480p" }], suggestion: { option: "b", reason: "清楚" } }, explain_url: "http://h/explain/h5player/521/ask/K-4" }, "h5player-521");
    expect(a).toMatchObject({ id: "K-4", task: "h5player-521", mode: "go", waited: 75, recIdx: 1, hasRec: true, explain: "h5player/521/ask/K-4" });
    expect(a.opts[1]).toMatchObject({ t: "480p", oid: "b", rec: 1, after: "建议理由：清楚" });
    expect(M.lvAsk({ code: "K-2", mode: "blocking", ask: { question: "q", options: [] } }, "x").mode).toBe("stop");
  });
  it("审批卡 · 归因：改前 / 改后 / 为什么 / 溯源链", () => {
    const p = M.lvPolicy({ code: "K-5", type: "approval", title: "审批 · 归因后的规则变更 · #470", reason_text: "r", waited_minutes: 3,
      payload: { before: null, change: { paths: ["src/player/switch/**"], run_when: "pre_merge", must_have: [{ category: "iphone" }, { category: "regression", scenario: "#470" }] }, attribution: { category_label: "漏写检查项", note: "当时只有单测", chain: [{ kind: "line", text: "a.ts:52", file: "a.ts", line: 52 }, { kind: "stop", text: "止于 !262" }] }, proposed_by: "agent:s470" } }, "me");
    expect(p).toMatchObject({ kind: "rule", title: "归因后的规则变更 · #470", attr: "漏写检查项", why: "当时只有单测", who: "智能体（s470）" });
    expect(p.after).toBe("src/player/switch/** → 必须有 iPhone 真机 · ↺#470 · 合入前");
    expect(p.before).toBe("src/player/switch/** 还没有规则");
    expect(p.chain[0]).toEqual(["根因代码", "a.ts:52", 0, "a.ts:52"]);
  });
  it("立项卡与线索：草稿字段、立项中的线索指向卡", () => {
    const p = M.lvPolicy({ code: "K-1", type: "intake", title: "立项 · x", payload: { draft: { title: "首帧统计口径统一", kind: "requirement", summary: "统一", lead_codes: ["L-1"], scope: { do: ["a"], not: ["b"] } }, issue: { mode: "create" }, leads: [] } }, "me");
    expect(p).toMatchObject({ kind: "intake", lead: "L-1", title: "首帧统计口径统一", type: "req", issueMode: "create" });
    const l = M.lvLead({ code: "L-1", kind: "requirement", text: "原文\n第二行", source_type: "during_work", status: "pending", recorder: "human:me", created_at: "2026-11-16T10:00:00Z" }, { me: "me", project: "h5player", intakeCard: "in-K-1" });
    expect(l).toMatchObject({ id: "L-1", src: "执行中发现", st: "intake", card: "in-K-1", q: "原文", by: "你" });
  });
  it("发版就绪矩阵按类别汇总", () => {
    const r = M.lvRelease({ version: "5.2.8", status: "preparing", candidate: { label: "rc2", built_at: "2026-11-16T08:00:00Z" }, blockers: [], version_checks: [{ code: "V1", name: "发版冒烟", category: "local_smoke", state: "missing" }], waivers: [],
      tasks: [{ code: "#488", merged: false, checks: [{ category: "unit", state: "pass" }, { category: "iphone", state: "missing" }, { category: "android", state: "fail" }, { category: "manual", state: "missing", run_when: "post_merge" }] }] }, "h5player");
    expect(r.tasks).toEqual(["h5player-488"]);
    expect(r.mx["h5player-488"]).toEqual(["ok", "na", "miss1", "fail1", "post", "na"]);
    expect(r.vchk[0]).toMatchObject({ id: "V1", st: "miss", cat: "本机冒烟" });
  });
  it("图解数据块：大小 / 字数 / 智能体写的留意；地址换算", () => {
    const html = `<p>x</p><script type="application/json" id="gix-explain">{"size":"大版","words":{"count":644,"limit":750},"attention":["切走超过 3 秒会黑一下"]}</script>`;
    expect(M.lvExplainBlock(html)).toMatchObject({ size: "大版", words: 644, limit: 750, attention: ["切走超过 3 秒会黑一下"] });
    expect(M.lvExplainBlock("<p>没有数据块</p>")).toBeNull();
    expect(M.lvExplainPath("http://127.0.0.1:7331/explain/media-platform/104/v2")).toBe("media-platform/104/v2");
    expect(M.lvRefKey("media-platform#104", "h5player")).toBe("media-platform-104");
    expect(M.lvRefKey("#505", "h5player")).toBe("h5player-505");
  });
});

describe("精简改造：缺项谁来补、耗时切片、档案（D2 / D3）", () => {
  it("门缺项带 who 原样带出；流水线缺项单独标", () => {
    const v = view({ gate: { state: "fail", label: "还不能合", head_sha: "c".repeat(40), missing: [
      { kind: "check", ref: "C2", state: "missing", reason: "没有证据", who: "agent" },
      { kind: "pipeline", reason: "流水线失败", who: "gix" },
    ] } });
    const t = M.lvTask(v, { me: "me", now: NOW });
    expect(t._g.m.map((m: { lab: string; who?: string }) => [m.lab, m.who])).toEqual([["缺证据", "agent"], ["流水线", "gix"]]);
  });
  it("切片、花费拆分、关键决策、废弃方案、方案各版、问答原话；会话摘要去掉 markdown", () => {
    const base = view();
    const v = view({
      plan: { ...base.plan, rejected: [{ option: "**固定档位**", why: "弱网下卡顿" }] },
      plan_history: [{ version: 1, summary: "先试", explain_url: "http://127.0.0.1:7331/explain/h5player/505/v1", created_at: "2026-11-16T10:20:00Z" }, { version: 3, summary: "网变慢时自动降一档", explain_url: "http://127.0.0.1:7331/explain/h5player/505/v3", created_at: "2026-11-16T10:40:00Z" }],
      process: { ...base.process,
        summary: { ...base.process.summary, slices: { total_ms: 10, agent_ms: 4, human_ms: 3, external_ms: 2, unclassified_ms: 1 }, cost_split: { read: 1, write: 2, cache_read: 3, cache_write: 4, partial: false } },
        segments: [{ n: 1, actor: "agent:s1", report: { decisions: ["- 用 **两段** 判定"] } }],
        sessions: [{ ...base.process.sessions[0], summary: "## 做完\n- **改了** `abr`" }],
        asks: [{ code: "K-2", question: "降档要提示吗？", mode: "blocking", status: "confirmed", asked_at: "2026-11-16T10:50:00Z", options: [], answer: { option_label: "不提示", quote: "不用", by: "human:me", at: "2026-11-16T11:00:00Z" } }],
      },
    });
    const t = M.lvTask(v, { me: "me", now: NOW });
    expect(t.slices.agent_ms).toBe(4);
    expect(t.costSplit.write).toBe(2);
    expect(t.decisions).toEqual([{ n: 1, text: "用 两段 判定" }]);
    expect(t.rejected).toEqual([{ option: "固定档位", why: "弱网下卡顿" }]);
    expect(t.planHist.map((h: { ver: number; current: boolean; file: string }) => [h.ver, h.current, h.file])).toEqual([[1, false, "h5player/505/v1"], [3, true, "h5player/505/v3"]]);
    expect(t.qa[0]).toMatchObject({ q: "降档要提示吗？", ans: { label: "不提示", quote: "不用", by: "你" } });
    expect(t.sessions[0].summary).toBe("做完 改了 abr");
  });
});

describe("开始门与放行门（S1–S7）", () => {
  const intent = (o: Record<string, unknown> = {}) => ({ version: 2, readiness: "ready", reason: "都有出处", at: "2026-11-16T10:15:00Z", by: "agent:s1", statements: [{ part: "now", text: "网慢时卡", source: { kind: "issue", ref: "#505" } }, { part: "goal", text: "自动降一档", source: { kind: "inferred" } }], ...o });
  const extra = {
    intent: intent(),
    intent_history: [intent({ version: 1, readiness: "needs_alignment" }), intent()],
    checks_diff: { baseline_version: 2, added: ["C2"], removed: [{ code: "C4", name: "Android 真机" }], changed: [{ code: "C1", field: "criteria", from: { text: "两段慢" }, to: { text: "三段慢" } }] },
    deviations: [
      { kind: "intent_changed", text: "任务模型改过（v1 → v2）", ref: "v2" },
      { kind: "plan_changed", text: "方案改到 v3", ref: "v3" },
      { kind: "check_removed", text: "C4 被删了", ref: "C4" },
      { kind: "human_question", text: "你的追问还没回答：为什么", ref: "Q-1" },
    ],
    feedback: { questions: [{ code: "Q-1", text: "为什么", anchor: { kind: "plan", ref: "3" }, at: "2026-11-16T13:50:00Z", by: "human:me", reply: null }], rejects: [{ reason: "unclear", text: "看不懂", at: "2026-11-16T14:00:00Z", by: "human:me", mr_iid: 306, note: { ok: true, id: "n1", error: null } }] },
  };
  it("任务视图的新字段原样带过来，前端不自己算", () => {
    const t = M.lvTask({ ...view(), ...extra }, { me: "me", now: NOW });
    expect(t.intent.version).toBe(2);
    expect(t.intentH).toHaveLength(2);
    expect(t.checksDiff.removed[0].code).toBe("C4");
    expect(t.dev.map((d: { kind: string }) => d.kind)).toEqual(["intent_changed", "plan_changed", "check_removed", "human_question"]);
    expect(t.fb.questions[0].code).toBe("Q-1");
    expect(t.fb.rejects[0].reason).toBe("unclear");
    expect(t.planVer).toBe(3);
  });
  it("旧任务没有这些字段：给空，不崩", () => {
    const t = M.lvTask(view(), { me: "me", now: NOW });
    expect([t.intent, t.checksDiff, t.dev, t.fb]).toEqual([null, null, [], { questions: [], rejects: [] }]);
  });
  it("第一层「要你判断」不收方案改版和新加检查项", () => {
    expect(M.lvJudgeDev(extra.deviations).map((d: { kind: string }) => d.kind)).toEqual(["intent_changed", "check_removed", "human_question"]);
  });
  it("检查项相对基线的标记", () => {
    const d = { baseline_version: 1, added: ["C3"], removed: [], changed: [{ code: "C1", field: "criteria", from: { text: "a" }, to: { text: "b" } }, { code: "C2", field: "when", from: "pre_merge", to: "post_merge" }, { code: "C5", field: "name", from: "x", to: "y" }] };
    expect(M.lvCheckMark(d, "C3").label).toBe("新加");
    expect(M.lvCheckMark(d, "C1").label).toBe("判据改过");
    expect(M.lvCheckMark(d, "C2").label).toBe("挪到合入后");
    expect(M.lvCheckMark(d, "C5")).toBeNull();
    expect(M.lvCheckMark(null, "C1")).toBeNull();
    expect(M.lvValTxt("criteria", { text: "两段慢" })).toBe("两段慢");
  });
  it("任务列表「需要对齐」：needs_alignment 且有没答的发问才标", () => {
    expect(M.lvNeedsAlign({ readiness: "needs_alignment" }, { id: "K-1" })).toBe(true);
    expect(M.lvNeedsAlign({ readiness: "needs_alignment" }, null)).toBe(false);
    expect(M.lvNeedsAlign({ readiness: "ready" }, { id: "K-1" })).toBe(false);
    expect(M.lvNeedsAlign(null, { id: "K-1" })).toBe(false);
  });
  it("时间线新类型：开始档案、追问、回复、打回", () => {
    const v = view();
    v.process.timeline = [
      { at: "2026-11-16T10:15:00Z", kind: "intent", text: "开始档案 v1（需要对齐）", version: 1, readiness: "needs_alignment", by: "agent:s1" },
      { at: "2026-11-16T13:50:00Z", kind: "human_question", text: "为什么", question: "Q-1", by: "human:me" },
      { at: "2026-11-16T14:02:00Z", kind: "question_reply", text: "因为", question: "Q-1", refs: ["check:C4"], by: "agent:s1" },
      { at: "2026-11-16T14:10:00Z", kind: "reject", text: "打回（unclear）：看不懂", reason: "unclear", mr_iid: 306, by: "human:me" },
    ];
    const tl = M.lvTask(v, { me: "me", now: NOW }).tl;
    expect(tl.map((n: { k: string; title: string }) => [n.k, n.title])).toEqual([
      ["stage", "开始档案 v1（需要对齐）"], ["you", "你追问 Q-1"], ["ans", "智能体（s1）回复 Q-1"], ["you", "你打回 · 看不懂"]]);
    expect(tl[3].quote).toBe("看不懂");
  });
  it("出处 ref 拆成可点的几段：线索 / 卡 / 代码行，复合写法各自拆出；长路径只留两段", () => {
    expect(M.lvRefTokens("L-32 讨论结论")).toEqual([{ k: "lead", code: "L-32" }]);
    expect(M.lvRefTokens("L-28；lead/index.ts:32")).toEqual([{ k: "lead", code: "L-28" }, { k: "code", path: "lead/index.ts", a: 32, b: 32 }]);
    expect(M.lvRefTokens("packages/core/src/modules/round/index.ts:46-55；task/index.ts:81")).toEqual([
      { k: "code", path: "packages/core/src/modules/round/index.ts", a: 46, b: 55 },
      { k: "code", path: "task/index.ts", a: 81, b: 81 },
    ]);
    expect(M.lvRefTokens("K-12 里你说的，见 L-3、L-3")).toEqual([{ k: "card", code: "K-12" }, { k: "lead", code: "L-3" }]);
    expect(M.lvRefTokens("11-18 开始门改造拍板（决策 ST-D0）")).toEqual([]);
    expect(M.lvRefTokens("../etc/passwd:1")).toEqual([]);
    expect(M.lvRefTokens(undefined)).toEqual([]);
    expect(M.lvShortPath("packages/core/src/modules/lead/index.ts")).toBe("lead/index.ts");
    expect(M.lvShortPath("a.ts")).toBe("a.ts");
    const p = M.lvPolicy({ code: "K-2", type: "intake", title: "立项", explain_url: "http://127.0.0.1:7331/explain/gix/intake/K-2", payload: { draft: { lead_codes: [] } } }, "me");
    expect(p).toMatchObject({ explain: "gix/intake/K-2", explainUrl: "http://127.0.0.1:7331/explain/gix/intake/K-2" });
  });

  it("立项卡带 intake 两块", () => {
    const p = M.lvPolicy({ code: "K-9", type: "intake", title: "立项", payload: { draft: { lead_codes: ["L-35"], title: "首帧口径" } }, intake: { authorize: { leads: [], priority: "medium", depends_on: [] }, intent: { statements: [], readiness: "needs_alignment", reason: "回补没说", inferred: 1 } } }, "me");
    expect(p.authorize.priority).toBe("medium");
    expect(p.intent.inferred).toBe(1);
  });
});

describe("GitHub 托管（GH-D1）：项目根地址、合入请求的写法和地址形状按托管端", () => {
  const GH = "https://github.com/bulengjianghu/archdeck";
  it("项目根地址：GitHub 的 issue 地址没有 /-/ 也认；GitLab、本地托管照旧", () => {
    expect(M.lvBase(`${GH}/issues/12`)).toBe(GH);
    expect(M.lvBase(`${GH}/issues/12#comment-3`)).toBe(GH);
    expect(M.lvBase("https://gitlab.x/g/h5player/-/issues/505")).toBe("https://gitlab.x/g/h5player");
    expect(M.lvBase("http://127.0.0.1:7331/local/gix/-/issues/7")).toBe("http://127.0.0.1:7331/local/gix");
    expect(M.lvBase(null)).toBeNull();
    expect(M.lvBase("not a url")).toBeNull();
  });
  it("PR / 改动 / 比较 / 文件页：GitHub 的路径不带 /-/；GitLab 和本地托管带", () => {
    expect(M.lvMrMark(9, "github")).toBe("#9");
    expect(M.lvMrMark(9, "gitlab")).toBe("!9");
    expect(M.lvMrMark(3, "local")).toBe("!3");
    expect(M.lvMrUrl(GH, "github", 9)).toBe(`${GH}/pull/9`);
    expect(M.lvDiffUrl(GH, "github", 9)).toBe(`${GH}/pull/9/files`);
    expect(M.lvCompareUrl(GH, "github", "a1b2c3d", "e4f5a6b")).toBe(`${GH}/compare/a1b2c3d...e4f5a6b`);
    expect(M.lvBlobUrl(GH, "github", "a1b2c3d", "src/x.ts", 12)).toBe(`${GH}/blob/a1b2c3d/src/x.ts#L12`);
    expect(M.lvBlobUrl(GH, "github", "a1b2c3d", "/src/x.ts", "")).toBe(`${GH}/blob/a1b2c3d/src/x.ts`);
    expect(M.lvMrUrl("https://gitlab.x/g/h", "gitlab", 3)).toBe("https://gitlab.x/g/h/-/merge_requests/3");
    expect(M.lvDiffUrl("https://gitlab.x/g/h", "gitlab", 3)).toBe("https://gitlab.x/g/h/-/merge_requests/3/diffs");
    expect(M.lvCompareUrl("https://gitlab.x/g/h", "gitlab", "a", "b")).toBe("https://gitlab.x/g/h/-/compare/a...b");
    expect(M.lvBlobUrl("https://gitlab.x/g/h", "gitlab", null, "src/x.ts", 3)).toBe("https://gitlab.x/g/h/-/blob/HEAD/src/x.ts#L3");
    expect(M.lvMrUrl("http://127.0.0.1:7331/local/gix", "local", 3)).toBe("http://127.0.0.1:7331/local/gix/-/merge_requests/3");
    // 根地址、提交号缺了就不拼（界面显示成点不了的灰字），不拼半个地址出来
    expect(M.lvMrUrl(null, "github", 9)).toBeNull();
    expect(M.lvDiffUrl(GH, "github", null)).toBeNull();
    expect(M.lvCompareUrl(GH, "github", "a", null)).toBeNull();
    expect(M.lvBlobUrl(null, "github", "a", "x.ts", 1)).toBeNull();
  });
  it("任务：GitHub 项目的合入请求写 #号、地址是 PR 页和 PR 的改动页、来源写 GitHub issue", () => {
    const t = M.lvTask(view({
      project: "archdeck", ref: "archdeck#12", code: "#12", issue_iid: 12, forge: "github",
      issue: { iid: 12, url: `${GH}/issues/12`, title: "加一个按钮", fetched: true },
      mr: { iid: 9, head_sha: "d".repeat(40), state: "open", merged_at: null },
      archive: { leads: [], issues: [{ role: "main", issue_iid: 12 }], dependencies: [] },
    }), { me: "me", now: NOW, evidence: EV });
    expect(t.key).toBe("archdeck-12");
    expect(t.mr).toBe("#9");
    expect(t.base).toBe(GH);
    expect(t.mrUrl).toBe(`${GH}/pull/9`);
    expect(t.diffUrl).toBe(`${GH}/pull/9/files`);
    expect(t.forge).toBe("github");
    expect(t.src).toBe("GitHub issue archdeck#12");
  });
  it("登记时给了合入请求地址就用它（本地托管、GitHub 建的 PR 都带 web_url）", () => {
    const t = M.lvTask(view({ forge: "github", issue: { iid: 12, url: `${GH}/issues/12`, fetched: false }, mr: { iid: 9, head_sha: "d".repeat(40), state: "open", web_url: "https://github.com/x/y/pull/9" } }), { me: "me", now: NOW });
    expect(t.mrUrl).toBe("https://github.com/x/y/pull/9");
    expect(t.diffUrl).toBe(`${GH}/pull/9/files`);
  });
  it("托管端的名字；没给托管端按 GitLab 算，行为和以前一样", () => {
    expect(M.lvForge("github")).toBe("GitHub");
    expect(M.lvForge("local")).toBe("本地托管");
    expect(M.lvForge("gitlab")).toBe("GitLab");
    expect(M.lvForge(undefined)).toBe("GitLab");
    const t = M.lvTask(view(), { me: "me", now: NOW });
    expect(t.forge).toBe("gitlab");
    expect(t.mr).toBe("!306");
    expect(t.diffUrl).toBe("https://gitlab.x/g/h5player/-/merge_requests/306/diffs");
    expect(t.src).toBe("GitLab issue h5player#505");
    const l = M.lvTask(view({ forge: "local", archive: { leads: [], issues: [{ role: "main", issue_iid: 5 }], dependencies: [] } }), { me: "me", now: NOW });
    expect(l.src).toBe("本地 issue h5player#505");
  });
});
