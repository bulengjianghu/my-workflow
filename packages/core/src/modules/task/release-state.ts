import type { AttnCard } from "./release.ts";
import type { Regression } from "./runs.ts";

/**
 * 放行状态（第 17 版 R3、R4、R6、R7、X1；落地文档 P3；决策 P3-D*）：放行门、任务列表、「等你」那一行、角标都只读这一份。
 * 结论只由事实决定，顺序固定：
 *   没有合入请求 → 已合入 → 已整单打回 → 打回的那处还没撤出 → 和主干冲突 / 这一版检查在跑 / 必过检查没过或没结果（以及门的其它缺项）→ 可以合。
 * 偏离只提示、不进门、不拦合入；没有「认可」。纯函数，view.ts 取数后调。
 */

export type ReleaseKind = "none" | "merged" | "rejected" | "back" | "blocked" | "ok";

export interface DevCount {
  /** 和约定不一样、没回开始门问你的（对照首层逐处摆出） */
  n: number;
  /** 其中这一版还没验证的 */
  unverified: number;
  /** 回开始门授权过的改动 */
  authorized: number;
  /** 智能体自己定的 */
  decided: number;
}

/** 一处偏离这一版有没有验证（R4）：按核实里引用的检查项在当前头提交上的结果算；没写核实 / 没引用检查项 = 这一版没有验证记录 */
export interface DevVerify {
  state: "verified" | "unverified" | "failed" | "running" | "none";
  text: string;
  checks: string[];
}

export interface RejectLite {
  id: string;
  scope: "whole" | "part";
  anchor: { kind: string; ref: string; what?: string } | null;
  text: string;
  reason: string;
  consequence: string | null;
  at: string;
  by: string;
  /** 打回对应的人工审核意见结论：open = 还没撤出 / 还没处理 */
  finding: string | null;
  withdrawn_at: string | null;
}

export interface GateLite {
  state: string;
  label?: string;
  mr_iid: number | null;
  head_sha: string | null;
  judged_head_sha: string | null;
  new_commits?: boolean;
  target_moved?: { branch: string; from: string; to: string } | null;
  merge_check?: { state: string; target_branch: string; files?: string[] } | null;
  missing: Array<{ kind: string; ref?: string | null; state?: string | null; reason?: string | null; hint?: string | null; who?: string | null }>;
  stale?: boolean;
}

export interface CheckLite {
  code: string;
  name: string;
  when: string;
  state: string;
  head_run: { status: string; commit: string | null; reason?: string | null } | null;
}

export interface ReleaseState {
  k: ReleaseKind;
  /** 主结论：还没到合入 / 已合入 / 已整单打回 / 不能合 / 可以合 */
  main: string;
  /** 主结论后的一句（为什么 / 谁在处理 / 和约定一致） */
  sub: string;
  /** 补充说明：「有 N 处和约定不一样（没回开始门问你）」「其中 N 处这一版还没验证」 */
  notes: string[];
  can_merge: boolean;
  /** 有偏离时 true：结论仍是「可以合」，界面用琥珀色和「和约定一致」分开 */
  dev: boolean;
  deviations: DevCount;
  /** 现在要不要人做什么（R3：不能合时告诉人现在要不要做什么） */
  human: { needed: boolean; text: string; act: string | null };
  /** 不能合时挡在前面的那一件（kind：merged/rejected/back/conflict/stale/running/check/review/review_run/dependency/rule/env/pipeline/unjudged） */
  blocker: { kind: string; text: string; who: string } | null;
  /** 顶部条三件事实：检查（验的是哪一版）· 换模型审核 · 和主干冲突没有 */
  facts: {
    checks: { passed: number; total: number; commit: string | null; on_head: boolean; text: string; tone: "ok" | "warn" | "bad" | "idle" };
    review: { text: string; tone: "ok" | "warn" | "bad" | "idle"; state: ReviewSummary["state"] };
    merge: { text: string; tone: "ok" | "bad" | "idle" } | null;
  };
  /** 已合入（R7）：合入前检查 n/n 验的是哪一版、合入时有 N 处和约定不一样、回退入口 */
  merged: { checks_text: string; deviations_text: string; revert: { mr_iid: number | null; commit: string | null } } | null;
  /** 「等你」那一行 / 任务列表一行（X1）：同一份记录的一句话 */
  line: string;
  /** 进不进「等你」的放行门一组 */
  waiting: boolean;
  /** 打回：整单的、某一处的（未撤销），每张偏离卡上的打回状态 */
  rejects: { whole: RejectLite | null; parts: RejectLite[] };
  /** P2：回开始门的提案——待答的（不挡合入；按原约定合入时自动作废）、授权过几次 */
  back: { pending: Array<{ code: string; title: string }>; authorized: number; text: string | null };
}

export interface ReviewSummary {
  state: "done" | "open" | "regressed" | "waived" | "running" | "failed" | "none";
  rounds: number;
  findings: number;
  open: number;
  text: string;
  waive_reason: string | null;
  /** 谁免的：human（没审成、人决定不审，或开始门定了免审）/ agent（智能体判断任务很简单，第 17 版 M7）；没免为 null */
  waived_by?: "human" | "agent" | null;
  /** gix#10016：开工约定里的审法一句话（旧任务没有为 null） */
  plan_text?: string | null;
  /** gix#10016：GIX 拉起过的每一轮（第几轮、审核者、模型、推理强度、谁配的） */
  runs?: string[];
}

/** 审核摘要（验收项 c）：审过几条、是否都有结论；或免了（理由）；后来出现回归时不再写「都有结论」 */
export function reviewSummaryOf(o: {
  rounds: number;
  findings: Array<{ conclusion: string; by_kind?: string }>;
  regressions: Regression[];
  lastRun: { status: string; waive_reason: string | null } | null;
  /** P2：智能体记的「免审 + 理由」（最近一条）；之后真跑了审核就按审核结果 */
  skip?: { reason: string; at: string } | null;
  /** gix#10016：开工约定里的审法（谁配的、审不审）；旧任务没有 */
  plan?: { mode: "skip" | "review"; by: "human" | "project" | "gix"; text: string; confirmed: boolean } | null;
  runs?: string[];
}): ReviewSummary {
  const fs = o.findings.filter((f) => f.by_kind !== "human" && f.conclusion !== "withdrawn");
  const open = fs.filter((f) => f.conclusion === "open").length;
  // gix#10016：轮数以 GIX 拉起并审完的次数为准（没提意见的一轮也算审过；以前只按意见的批次数，审完没意见会显示成「没做」）
  // 审核 RV-eafd8693 第 4 条：传了 runs 时 rounds 只是没挂审核记录的旧批次，两者相加；没传 runs 的旧调用方照旧
  const rounds = o.runs ? o.rounds + o.runs.length : o.rounds;
  const base = { rounds, findings: fs.length, open, waive_reason: null as string | null, plan_text: o.plan?.text ?? null, runs: o.runs ?? [] };
  // gix#10016：开始门定了免审、也没跑过审核 → 写明是开始门上谁免的（人确认的不是智能体判断的）
  // 审核 RV-1731e6dc 第 3 条：之后回开始门改成免审的，以前没审成的那次（failed / aborted）不再显示成「没审成」
  const lastFailed = o.lastRun?.status === "failed" || o.lastRun?.status === "aborted";
  if (o.plan?.mode === "skip" && (!o.lastRun || (lastFailed && o.plan.confirmed)) && (!rounds || lastFailed)) {
    const who = o.plan.by === "human" ? "你在开始门选了免审、自己把关" : o.plan.confirmed ? `你在开始门确认了${o.plan.by === "project" ? "项目默认的" : " GIX 建议的"}免审、自己把关` : `开工约定预填免审（${o.plan.by === "project" ? "项目默认" : "GIX 建议"}，你没确认过）`;
    // 审核 RV-5851628c 第 2 条：审完过几轮、之后一次没审成再改成免审 → 两件事都交代
    const text = rounds ? `换模型审过 ${rounds} 轮；之后一次没审成，${who}` : who;
    return { ...base, state: "waived", waived_by: "human", waive_reason: o.plan.text, text };
  }
  if (o.lastRun?.status === "waived") return { ...base, state: "waived", waived_by: "human", waive_reason: o.lastRun.waive_reason, text: `换模型审核免了${o.lastRun.waive_reason ? `（${o.lastRun.waive_reason}）` : ""}` };
  if (o.skip && !rounds && !o.lastRun) return { ...base, state: "waived", waived_by: "agent", waive_reason: o.skip.reason, text: "智能体判断任务很简单，免了" };
  if (o.lastRun?.status === "running") return { ...base, state: "running", text: "换模型审核在跑" };
  if (!rounds && (o.lastRun?.status === "failed" || o.lastRun?.status === "aborted")) return { ...base, state: "failed", text: "换模型审核没审成" };
  if (!rounds) return { ...base, state: "none", text: "没做换模型审核" };
  if (open) return { ...base, state: "open", text: `换模型审核 ${fs.length} 条，${open} 条没结论` };
  if (o.regressions.length) {
    const r = o.regressions[0]!;
    return { ...base, state: "regressed", text: `换模型审过 ${fs.length} 条，之后 ${r.check}「${r.name}」在这一版回归${o.regressions.length > 1 ? ` 等 ${o.regressions.length} 条` : ""}` };
  }
  return { ...base, state: "done", text: !fs.length ? `换模型审过 ${rounds} 轮，没有阻塞问题` : fs.length === 1 ? "换模型审过 · 1 条意见，有结论" : `换模型审过 · ${fs.length} 条都有结论` };
}

const short = (s: string | null | undefined) => (s ? s.slice(0, 7) : null);

/** 一处偏离这一版有没有验证（R4） */
export function devVerifyOf(card: AttnCard, checks: CheckLite[], head: string | null): DevVerify {
  const refs = (card.verify?.refs ?? []).map((r) => r.trim()).filter((r) => /^check:C\d+$/i.test(r)).map((r) => r.slice(6).toUpperCase());
  const h = short(head);
  if (!card.verify) return { state: "none", text: "没写怎么核实，这一版没有验证记录", checks: [] };
  if (!refs.length) return { state: "none", text: `核实「${card.verify.claim}」没引用检查项，GIX 核对不了这一版${card.verify.commit ? `（智能体说验的是 ${short(card.verify.commit)}）` : ""}`, checks: [] };
  const cs = refs.map((c) => checks.find((x) => x.code === c));
  const missing = refs.filter((_, i) => !cs[i]);
  if (missing.length) return { state: "none", text: `核实引用的 ${missing.join("、")} 不是本任务的检查项`, checks: refs };
  const st = cs.map((c) => c!.head_run?.status ?? "none");
  const claim = `验「${card.verify.claim}」`;
  if (st.every((x) => x === "pass")) return { state: "verified", text: `${claim}：这一版 ${h ?? "—"} 通过（${refs.join("、")}）`, checks: refs };
  if (st.some((x) => x === "fail")) return { state: "failed", text: `${claim}：这一版 ${h ?? "—"} 没通过（${refs.filter((_, i) => st[i] === "fail").join("、")}）`, checks: refs };
  if (st.some((x) => x === "running")) return { state: "running", text: `${claim}：这一版 ${h ?? "—"} 还在跑`, checks: refs };
  return { state: "unverified", text: `${claim}：这一版 ${h ?? "—"} 还没有验证记录（${refs.join("、")}）`, checks: refs };
}

const MISS_ORDER = ["merge", "stale", "unjudged", "pipeline", "check", "rule", "review_finding", "review_run", "dependency", "env"];

function blockerOf(g: GateLite, checks: CheckLite[], agent: string): { kind: string; text: string; who: string } {
  const mc = g.merge_check;
  if (mc?.state === "conflict" || g.missing.some((m) => m.kind === "merge" && m.state === "conflict"))
    return { kind: "conflict", text: `和 ${mc?.target_branch ?? "主干"} 冲突${mc?.files?.length ? ` ${mc.files.length} 个文件` : ""}，${agent}在同步`, who: "agent" };
  const head = short(g.head_sha);
  // 旧规则下的门判（task/gate-legacy.ts 标 stale:true）：不是「在跑」，要智能体按新规则重判
  if (g.stale) return { kind: "legacy", text: "门是按旧规则判的，要重判", who: "agent" };
  if (g.state === "stale") {
    if (g.target_moved && !g.new_commits) return { kind: "stale", text: `${g.target_moved.branch} 在判门后前进了，${agent}同步后重判`, who: "agent" };
    return { kind: "running", text: `这一版 ${head ?? ""} 的检查还在跑`.replace("  ", " "), who: "gix" };
  }
  if (g.state === "unjudged") return { kind: "unjudged", text: `这一版 ${head ?? ""} 还没判门，${agent}判门后这里更新`, who: "agent" };
  const ms = [...g.missing].sort((a, b) => MISS_ORDER.indexOf(a.kind) - MISS_ORDER.indexOf(b.kind));
  const first = ms[0];
  const running = checks.filter((c) => c.when === "pre_merge" && c.head_run?.status === "running");
  if (first?.kind === "pipeline" && /running|pending|created/.test(String(first.state ?? ""))) return { kind: "running", text: `这一版 ${head ?? ""} 的检查还在跑`, who: "gix" };
  const bad = checks.filter((c) => c.when === "pre_merge" && c.state !== "pass");
  if (first?.kind === "check" || (first?.kind === "pipeline" && bad.length)) {
    if (running.length && running.length === bad.length) return { kind: "running", text: `这一版 ${head ?? ""} 的检查还在跑`, who: "gix" };
    // gix#10018（L-51）：检查类缺项归谁补，直接用门判缺项上已经写好的 who（不按检查项状态猜）：
    // 要人勾的（人工检查项缺证据）写「要你看过并勾选」并进「等你」；不再说「智能体在补跑、你现在不用做什么」
    // 人和智能体的缺项混在一起时（不论哪条排在前面）：先说要你勾的，再带一句智能体在补的，照样进「等你」——你那几项现在就能做
    const humanRefs = g.missing.filter((m) => m.kind === "check" && (m.who ?? "agent") === "human").map((m) => m.ref).filter((r): r is string => !!r);
    const agentBad = bad.filter((c) => !humanRefs.includes(c.code));
    const agentText = (list: CheckLite[]) => {
      const names = list.slice(0, 3).map((c) => {
        const why = c.state === "fail" ? "没过" : c.head_run?.reason === "not_in_run" ? "那次运行时还没有这一项" : c.head_run?.reason === "not_run" ? "这次没跑到" : "没结果";
        return `${c.code}「${c.name}」${why}`;
      });
      return `${names.join("、")}${list.length > 3 ? ` 等 ${list.length} 项` : ""}，${agent}${list.some((c) => c.state === "fail") ? "在修" : "在补跑"}`;
    };
    if (first.kind === "check" && humanRefs.length)
      return { kind: "check", text: `要你看过并勾选：${humanRefs.join("、")}${agentBad.length ? `；另外 ${agentText(agentBad)}` : ""}`, who: "human" };
    return { kind: "check", text: agentText(bad), who: "agent" };
  }
  if (!first) return { kind: "unknown", text: g.label ?? "还不能合", who: "agent" };
  const who = first.who ?? "agent";
  const txt: Record<string, string> = {
    pipeline: `流水线没通过：${first.reason ?? ""}`,
    rule: `规则要求的检查没有：${first.reason ?? ""}`,
    review_finding: `换模型审核还有意见没结论，${agent}在处理`,
    review_run: first.state === "running" ? "换模型审核还在跑" : `换模型审核没审成：${first.reason ?? ""}`,
    dependency: `依赖 ${first.ref ?? ""} 还没合入`,
    env: `环境异常：${first.reason ?? ""}`,
    merge: first.reason ?? "能不能干净合入还没核对完",
  };
  return { kind: first.kind, text: txt[first.kind] ?? first.reason ?? first.kind, who };
}

export function releaseStateOf(o: {
  status: string;
  mr: { iid: number; state: string; merged_at?: string | null; merge_commit_sha?: string | null } | null;
  gate: GateLite;
  cards: AttnCard[];
  checks: CheckLite[];
  checksSummary: { passed: number; total: number };
  regressions: Regression[];
  review: ReviewSummary;
  rejects: RejectLite[];
  agent: string | null;
  now: string | null;
  title: string;
  /** P2：回开始门待答的提案 */
  backs?: Array<{ code: string; title: string }>;
}): ReleaseState {
  const agent = o.agent ? `${o.agent} ` : "智能体";
  const head = short(o.gate.head_sha);
  const devCards = o.cards.filter((c) => c.group === "dev");
  const ver = devCards.map((c) => devVerifyOf(c, o.checks, o.gate.head_sha));
  const deviations: DevCount = {
    n: devCards.length,
    unverified: ver.filter((v) => v.state !== "verified").length,
    authorized: o.cards.filter((c) => c.group === "authorized").length,
    decided: o.cards.filter((c) => c.group === "decided").length,
  };
  const devLine = deviations.n ? `有 ${deviations.n} 处和约定不一样（没回开始门问你）` : "";
  const notes = [devLine, deviations.n && deviations.unverified ? `其中 ${deviations.unverified} 处这一版还没验证` : ""].filter(Boolean);
  const live = o.rejects.filter((r) => !r.withdrawn_at);
  const whole = live.find((r) => r.scope === "whole" && r.finding === "open") ?? null;
  const parts = live.filter((r) => r.scope === "part" && r.finding === "open");
  const rejects = { whole, parts };

  // 顶部条事实
  const merged = o.status === "merged" || o.status === "done" || o.gate.state === "merged" || o.mr?.state === "merged";
  const ck = o.checksSummary;
  const onHead = !!o.gate.head_sha && o.gate.judged_head_sha === o.gate.head_sha;
  const verified = short(o.gate.judged_head_sha);
  const anyRunning = o.checks.some((c) => c.when === "pre_merge" && c.head_run?.status === "running") || o.gate.state === "stale";
  const checksFact = !ck.total
    ? { passed: 0, total: 0, commit: head, on_head: onHead, text: "没有合入前检查项", tone: "idle" as const }
    : merged
      ? { passed: verified ? ck.total : ck.passed, total: ck.total, commit: verified, on_head: false, text: `合入前检查 ${verified ? ck.total : ck.passed}/${ck.total}${verified ? `，验的是 ${verified}` : ""}`, tone: "ok" as const }
      : anyRunning
        ? { passed: ck.passed, total: ck.total, commit: head, on_head: false, text: `检查：这一版 ${head ?? "—"} 运行中`, tone: "warn" as const }
        : { passed: ck.passed, total: ck.total, commit: head, on_head: onHead, text: `检查 ${ck.passed}/${ck.total} · ${ck.passed === ck.total && onHead ? "验的是这一版" : "这一版"} ${head ?? "—"}`, tone: ck.passed === ck.total && onHead ? ("ok" as const) : ("bad" as const) };
  const reviewTone = o.review.state === "done" ? "ok" : o.review.state === "open" || o.review.state === "regressed" || o.review.state === "failed" ? "bad" : o.review.state === "waived" ? "warn" : "idle";
  const mc = o.gate.merge_check;
  const mergeFact = merged || !o.mr ? null : mc?.state === "conflict" ? { text: `和 ${mc.target_branch} 冲突${mc.files?.length ? ` ${mc.files.length} 个文件` : ""}`, tone: "bad" as const } : mc?.state === "clean" ? { text: `与 ${mc.target_branch} 无冲突`, tone: "ok" as const } : null;
  const facts = { checks: checksFact, review: { text: o.review.text, tone: reviewTone as "ok" | "warn" | "bad" | "idle", state: o.review.state }, merge: mergeFact };
  const pend = o.backs ?? [];
  const back = {
    pending: pend,
    authorized: deviations.authorized,
    text: pend.length ? `回开始门 ${pend.map((b) => b.code).join("、")} 待你授权（不挡合入；按原约定合入时自动作废）` : null,
  };
  if (back.text) notes.push(back.text);
  const base = { notes, deviations, facts, rejects, dev: deviations.n > 0, merged: null as ReleaseState["merged"], back };
  const noHuman = { needed: false, text: "你现在不用做什么", act: null };

  // R6：没有合入请求
  if (!o.mr && !merged)
    return { ...base, k: "none", main: "还没到合入", sub: o.now ? `现在：${o.now}` : "智能体还没建合入请求", notes: back.text ? [back.text] : [], can_merge: false, dev: false, human: noHuman, blocker: null, line: `还没到合入${o.now ? ` · ${o.now}` : ""}`, waiting: false };
  // R7：已合入
  if (merged) {
    const m = {
      checks_text: checksFact.text,
      deviations_text: deviations.n ? `合入时有 ${deviations.n} 处和约定不一样` : "合入时和约定一致",
      revert: { mr_iid: o.mr?.iid ?? o.gate.mr_iid, commit: o.mr?.merge_commit_sha ?? null },
    };
    return { ...base, merged: m, k: "merged", main: "已合入", sub: `${m.checks_text} · ${m.deviations_text}`, can_merge: false, human: noHuman, blocker: { kind: "merged", text: "已合入", who: "none" }, line: `已合入 · ${m.deviations_text}`, waiting: false };
  }
  // 已整单打回：本轮结束、任务回到执行中
  if (whole) {
    const sub = `本轮结束，任务回到执行中；你的意见：「${whole.text}」`;
    return { ...base, k: "rejected", main: "已整单打回", sub, can_merge: false, human: { needed: false, text: `${agent}按你的意见改，改完重新进放行门；你可以撤销整单打回`, act: "reject_undo" }, blocker: { kind: "rejected", text: sub, who: "agent" }, line: `已整单打回 · 等${agent}按你的意见改`, waiting: false };
  }
  // 打回的那处还没撤出
  if (parts.length) {
    const p = parts[0]!;
    const what = p.anchor?.what ? `「${p.anchor.what}」` : "那处";
    const sub = `等${agent}撤出你打回的${what}${p.consequence ? `（${p.consequence}）` : ""}，撤完重跑检查${parts.length > 1 ? `；共打回 ${parts.length} 处` : ""}`;
    return { ...base, k: "back", main: "不能合", sub, can_merge: false, human: { needed: false, text: "你现在不用做什么；改主意可以撤销打回", act: "reject_undo" }, blocker: { kind: "back", text: sub, who: "agent" }, line: `不能合 · 打回的${what}还没撤出`, waiting: false };
  }
  // 冲突 / 检查在跑 / 必过检查没过或没结果 / 门的其它缺项
  if (o.gate.state !== "pass" || o.gate.stale) {
    const b = blockerOf(o.gate, o.checks, agent);
    const human = b.who === "human" ? { needed: true, text: `要你处理：${b.text}`, act: "gate_human" } : noHuman;
    const sub = `${b.text}${b.who === "human" ? "" : "，你现在不用做什么"}${devLine ? `；另外${devLine}` : ""}`;
    return { ...base, k: "blocked", main: "不能合", sub, can_merge: false, human, blocker: b, line: `不能合 · ${b.text}`, waiting: b.who === "human" };
  }
  const sub = devLine || "和约定一致";
  return {
    ...base, k: "ok", main: "可以合", sub, can_merge: true,
    human: { needed: true, text: deviations.n ? `看 ${deviations.n} 处和约定不一样的地方，决定合入或打回` : "看懂后去合入", act: "merge" },
    blocker: null, line: `可以合 · ${notes.join("，") || "和约定一致"}`, waiting: true,
  };
}
