import type { AttnCard } from "./release.ts";
import type { Regression } from "./runs.ts";
import { checkWho, deriveBlockers, humanBlockers, type Blocker } from "./blockers.ts";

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

/**
 * 融合 W1 收尾 G-1：检查项环境异常（执行机预检没过、缺环境变量……）单独一种说法——「C2 环境异常（GIX 那边的事）：<原因第一句>」，
 * 不再混进「这一版没结果 / 在等 GIX 取到结果」。原因取门判缺项里的 reason（没有就只说环境异常）。
 */
export function envErrorReason(missing: GateLite["missing"], c: Pick<CheckLite, "code" | "state">): string | null | undefined {
  const m = missing.find((x) => x.kind === "check" && x.ref === c.code && x.state === "env_error");
  if (!m && c.state !== "env_error") return undefined;
  const r = (m?.reason ?? "").replace(/^\s*(本机\s*runner\s*RUN-[0-9a-f]+[：:]\s*)?/i, "").replace(/^\s*环境异常[（(][^）)]*[）)]?\s*[：:]?\s*|^\s*环境异常\s*[：:]\s*/, "").trim();
  // 准备步骤（预检）没过：命令原文很长，人要看的是它在 stderr 里说的缺什么
  const setup = /^准备步骤(?:退出码\s*\S+|超时[^：:]*|没起来)[：:][\s\S]*?（([\s\S]+)）\s*$/.exec(r);
  const said = setup ? setup[1]!.split("\n").map((x) => x.trim()).find(Boolean) : null;
  const first = said ? `预检没过：${said}` : r.split(/[。；;\n]/)[0]!.trim();
  return first ? first.slice(0, 200) : null;
}
export const envErrorText = (c: Pick<CheckLite, "code">, why: string | null | undefined) => `${c.code} 环境异常（GIX 那边的事）${why ? `：${why}` : ""}`;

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
  /** gix#10019：放行门首屏的一句结论——能不能合、你现在要做什么（顶上只放这一句，检查和偏离不另做标签） */
  headline: string;
  /** gix#10019：「能信吗」——都没问题时压成一行；有问题的（检查没过 / 没验到、审核没收尾、免审）各成一件「要你判断的」 */
  trust: TrustState;
  /** gix#10026：挡门项清单（blockers.ts 只算一次）：挡门那件、要不要你处理、进不进「等你」、首屏、「能信吗」的谁来处理都按它 */
  blockers: Blocker[];
}

export interface TrustIssue {
  kind: "checks" | "review";
  /** 一句人话：哪里有问题 */
  text: string;
  /** 谁在处理 / 你要不要做什么 */
  who: string;
  /** 这一件要人动手（勾选、定重审还是免审） */
  human?: boolean;
}
export interface TrustState {
  /** 没问题的那几样压成一句（「2 项检查 GIX 自己跑过、都过了；换模型审了 4 轮，18 条意见都处理了」）；都有问题时为空串 */
  line: string;
  ok: boolean;
  issues: TrustIssue[];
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
  // 审核 RV-bae1c855 第 2 条：头提交上的旧运行通过、但按现在的判据没判通过（判据改过没重取）→ 不算这一版验过
  // 审核 RV-4ef27485 第 2 条：以门按现在判据、选中流水线算出的有效判定为准；最近一次运行只在没有有效判定时参考
  const st = cs.map((c) => (c!.state === "pass" ? "pass" : c!.state === "fail" ? "fail" : c!.head_run?.status === "pass" ? "stale" : (c!.head_run?.status ?? "none")));
  const claim = `验「${card.verify.claim}」`;
  if (st.every((x) => x === "pass")) return { state: "verified", text: `${claim}：这一版 ${h ?? "—"} 通过（${refs.join("、")}）`, checks: refs };
  if (st.some((x) => x === "fail")) return { state: "failed", text: `${claim}：这一版 ${h ?? "—"} 没通过（${refs.filter((_, i) => st[i] === "fail").join("、")}）`, checks: refs };
  if (st.some((x) => x === "running")) return { state: "running", text: `${claim}：这一版 ${h ?? "—"} 还在跑`, checks: refs };
  return { state: "unverified", text: `${claim}：这一版 ${h ?? "—"} 还没有验证记录（${refs.join("、")}）`, checks: refs };
}

/**
 * 偏离卡上的「建议」（gix#10019 s11）：GIX 按智能体有没有解释、这一版验没验过算，不冒充智能体的话。
 * 已合入的不给建议（要撤走「回退怎么做」）。
 */
export function adviceOf(
  card: Pick<AttnCard, "explained" | "group" | "why" | "worst" | "impact" | "structure">,
  v: Pick<DevVerify, "state"> | null,
  merged: boolean,
  o: { archLink?: boolean } = {},
): string | null {
  if (merged) return null;
  if (card.group === "decided") return "知会：不同意就推翻这处";
  if (card.structure?.length) return structureAdvice(card, !!o.archLink);
  if (!card.explained) return "智能体没说为什么，建议追问：为什么改、会不会出事";
  // 审核 RV-bae1c855 第 7 条：旧写法只有「影响」不算写了最坏
  const worst = !!card.worst;
  const st = v?.state ?? "none";
  if (st === "failed") return "这一版验证没过，建议打回这处";
  if (st === "running") return "这一版的验证还在跑，等结果再定";
  if (st !== "verified") return "这一版没有验证记录，建议追问怎么证明没问题";
  return worst ? "这一版验过了；上面的最坏情况能接受就合入，不能接受就打回这处" : "这一版验过了；智能体没写最坏会怎样，拿不准就追问";
}

/**
 * 结构偏离卡的建议（融合 W2，裁决 44「其他发现」）：说清哪个模块偏了约定、去哪儿看图、偏离不拦合入。
 * 模块取没认可的偏离涉及的模块名（最多 3 个）；有深链时指到页头「在架构台里看 ↗」。
 */
function structureAdvice(card: Pick<AttnCard, "explained" | "structure">, archLink: boolean): string {
  const refs = card.structure ?? [];
  const open = refs.filter((r) => r.severity !== "info");
  const see = archLink ? "，点页头「在架构台里看 ↗」能看图" : "";
  // 融合 W3 C-3：约定外——代码里多了约定没写的连线，给专门的说法
  const extra = (open.length ? open : refs).filter((r) => r.code === "sketch.unplanned");
  if (extra.length && extra.length === (open.length ? open : refs).length) {
    const pairs = extra.map((r) => (r.modules.length >= 2 ? `「${r.modules[0]!.name || r.modules[0]!.id}」→「${r.modules[1]!.name || r.modules[1]!.id}」` : null)).filter(Boolean);
    const what = pairs.length ? `（${pairs.slice(0, 3).join("、")}${pairs.length > 3 ? ` 等 ${pairs.length} 条` : ""}）` : "";
    const next = card.explained ? "智能体说明了为什么，能接受就合入，不能接受就打回这处" : "智能体没说为什么，建议追问";
    return `代码里多了约定没写的连线${what}：要么补进约定（回开始门），要么撤掉${see}；这只是提示，不拦合入。${next}`;
  }
  const names = [...new Set((open.length ? open : refs).flatMap((r) => r.modules.map((m) => m.name || m.id)))];
  const who = names.length ? `${names.slice(0, 3).map((n) => `「${n}」`).join("")}${names.length > 3 ? ` 等 ${names.length} 个模块` : ""}` : "这处结构";
  const next = card.explained ? "智能体说明了为什么，能接受就合入，不能接受就打回这处" : "智能体没说为什么，建议追问：要改回约定，还是回开始门改约定";
  return `${who}和约定的草图不一样${see}；这只是提示，不拦合入。${next}`;
}

/**
 * 「能信吗」（gix#10019 s13）：检查都过、审核意见都有结论时压成一行；有问题的各成一件。
 * 审核 RV-bae1c855：已合入也按合入前那次的真实结果（绕过门合入的照实写）；不声称是谁跑的；门里审核 / 检查的缺项（谁来补、原因）优先；回归只算在检查那一件。
 */
export function trustStateOf(o: {
  merged: boolean;
  checks: CheckLite[];
  checksFact: { passed: number; total: number; tone: string };
  review: ReviewSummary;
  agent: string;
  missing?: GateLite["missing"];
  regressions?: Regression[];
  /** gix#10026：挡门项清单；给了就按它判谁来处理（不给按门判缺项，旧调用方照旧） */
  blockers?: Blocker[];
}): TrustState {
  const ok: string[] = [];
  const issues: TrustIssue[] = [];
  const f = o.checksFact;
  const miss = o.missing ?? [];
  const regs = o.regressions ?? [];
  const pre = o.checks.filter((c) => c.when === "pre_merge");
  const bs = o.blockers;
  // gix#10026：谁来处理只读挡门项清单（没给清单的旧调用方按门判缺项）
  const whoOf = (c: CheckLite) => (bs ? checkWho(bs, c.code) : (miss.find((m) => m.kind === "check" && m.ref === c.code)?.who ?? null));
  const isHuman = (c: CheckLite) => c.state !== "fail" && whoOf(c) === "human";
  // 审核 RV-4ef27485 第 5 条：回归并进这一项的说法里，不另说一遍
  const envOf = (c: CheckLite) => envErrorReason(miss, c);
  const name = (c: CheckLite) =>
    envOf(c) !== undefined ? envErrorText(c, envOf(c)) : `${c.code}「${c.name}」${regs.some((r) => r.check === c.code) ? "回归了（之前的版本过了，这一版没过）" : c.state === "fail" ? "没过" : isHuman(c) ? "要你看过并勾选" : c.head_run?.reason === "not_in_run" ? "那次运行时还没有这一项" : "这一版没结果"}`;
  if (!f.total) issues.push({ kind: "checks", text: "没有合入前检查项：这次改动 GIX 没有可核对的证据", who: "要不要补检查由你定，可以追问" });
  else if (f.passed === f.total && (o.merged || f.tone === "ok") && !regs.length) ok.push(`${o.merged ? "合入前 " : ""}${f.total} 项检查都过了`);
  else if (!o.merged && f.tone === "warn") {
    // gix#10018（审核 RV-88366b5a）：自动检查还在跑时，要你勾的人工项照样列出来，和看板「等你」说的一致
    const hs = pre.filter((c) => c.state !== "pass" && isHuman(c)).map((c) => c.code);
    // 运行提示和门判归属分开说：归 GIX 等取证的（不是这次在跑的）也列出来
    const gs0 = pre.filter((c) => c.state !== "pass" && c.head_run?.status !== "running" && !isHuman(c) && whoOf(c) === "gix");
    const gs = gs0.filter((c) => envOf(c) === undefined).map((c) => c.code);
    const es = gs0.filter((c) => envOf(c) !== undefined).map((c) => envErrorText(c, envOf(c)));
    const tail = [gs.length ? `${gs.join("、")} 在等 GIX 取到结果` : "", ...es, hs.length ? `${hs.join("、")} 要你看过并勾选` : ""].filter(Boolean);
    issues.push(tail.length
      ? { kind: "checks", text: `这一版的检查还在跑；${tail.join("；")}`, who: `GIX 在跑自动的；${tail.join("；")}${hs.length ? "" : "，你现在不用做什么"}`, ...(hs.length ? { human: true } : {}) }
      : { kind: "checks", text: "这一版的检查还在跑", who: "GIX 在跑，你现在不用做什么" });
  }
  else {
    const bad = pre.filter((c) => c.state !== "pass");
    const fail = bad.some((c) => c.state === "fail") || regs.length > 0;
    const humans = bad.filter(isHuman);
    const humanOnly = bad.length > 0 && humans.length === bad.length;
    const text = o.merged
      ? `合入时检查只过了 ${f.passed}/${f.total}${bad.length ? `：${bad.slice(0, 3).map(name).join("、")}` : ""}（没等合入门通过就合了）`
      : bad.length ? `${bad.slice(0, 3).map(name).join("、")}${bad.length > 3 ? ` 等 ${bad.length} 项` : ""}` : `检查 ${f.passed}/${f.total} 过了，还有没验到这一版的`;
    // 审核 RV-4ef27485 第 3 条：自动检查没过和要人勾选的并存时，分别交代
    // gix#10018（审核 RV-f54c65cd）：门判归 GIX 的（取不到证据、等 CI）照抄门判，写在等 GIX，不说成智能体在修 / 补跑，和看板一致
    const gixOf = (c: CheckLite) => !isHuman(c) && whoOf(c) === "gix";
    const gixs = bad.filter(gixOf);
    const mine = bad.filter((c) => !isHuman(c) && !gixOf(c));
    const codes = (xs: CheckLite[]) => xs.map((c) => c.code).join("、");
    // G-1：归 GIX 的里面，环境异常的单独说（GIX 那边的事 + 原因），其余照旧「在等 GIX 取到结果」
    const gixWait = (xs: CheckLite[]) => {
      const env = xs.filter((c) => envOf(c) !== undefined), wait = xs.filter((c) => envOf(c) === undefined);
      return [wait.length ? `${codes(wait)} 在等 GIX 取到结果` : "", ...env.map((c) => envErrorText(c, envOf(c)))].filter(Boolean).join("；");
    };
    const who = o.merged
      ? "已经合入了；不放心就追问，要撤回用顶上的「回退怎么做」"
      : humanOnly ? "要你看过并勾选"
      : gixs.length
        ? `${[mine.length ? `${o.agent}${mine.some((c) => c.state === "fail") ? "在修" : "在补跑"} ${codes(mine)}` : "", gixWait(gixs), humans.length ? `${codes(humans)} 要你看过并勾选` : ""].filter(Boolean).join("；")}${humans.length ? "" : "，你现在不用做什么"}`
      : humans.length ? `${o.agent}在修没过的；${humans.map((c) => c.code).join("、")} 要你看过并勾选`
      : `${o.agent}${fail ? "在修" : "在补跑"}，你现在不用做什么`;
    issues.push({ kind: "checks", text, who, human: !o.merged && humans.length > 0 });
  }
  const r = o.review;
  // gix#10026（L-67 ①）：门判后审核已免 / 已审完的，清单里是「待重判」归智能体，不再按门判那条喊你
  const rvB = bs?.find((x) => x.kind === "review_run" || x.kind === "review_finding");
  const rvMiss = o.merged
    ? undefined
    : bs
      ? rvB && { kind: rvB.kind, state: rvB.state, who: rvB.who, reason: miss.find((m) => m.kind === rvB.kind && (m.ref ?? null) === rvB.ref)?.reason ?? null }
      : miss.find((m) => m.kind === "review_run" || m.kind === "review_finding");
  const doneText = r.findings ? `换模型审了 ${r.rounds} 轮，${r.findings} 条意见都处理了` : `换模型审了 ${r.rounds} 轮，没有阻塞问题`;
  if (rvMiss && (r.state === "done" || r.state === "regressed")) {
    // 门里还挡着审核（比如后一轮没审成）：以门的缺项为准，先前审完的轮次照样记一句
    const failed = rvMiss.kind === "review_run" && rvMiss.state !== "running";
    issues.push({
      kind: "review",
      text: rvMiss.kind === "review_finding" ? "换模型审核还有意见没结论" : failed ? `换模型审核没审成${rvMiss.reason ? `：${rvMiss.reason}` : ""}（之前审过 ${r.rounds} 轮）` : "换模型审核还在跑",
      who: rvMiss.who === "human" ? "要你定：修好环境重审，或决定这次不审" : `${o.agent}在处理，你现在不用做什么`,
      human: rvMiss.who === "human",
    });
  } else if (r.state === "done" || r.state === "regressed") ok.push(doneText); // 回归算在检查那一件，审核这边不重复
  else if (r.state === "waived") issues.push({ kind: "review", text: `这次没做换模型审核：${r.text}`, who: "免审的事你知道就行；不放心可以追问或打回" });
  else if (r.state === "none") issues.push({ kind: "review", text: "这次没做换模型审核", who: "不放心可以追问或打回" });
  else if (r.state === "running") issues.push({ kind: "review", text: "换模型审核还在跑", who: "你现在不用做什么" });
  else if (r.state === "failed") issues.push({ kind: "review", text: "换模型审核没审成", who: "要你定：修好环境重审，或决定这次不审", human: !o.merged });
  else issues.push({ kind: "review", text: r.text, who: `${o.agent}在处理，你现在不用做什么` });
  return { line: ok.join("；"), ok: !issues.length, issues };
}

/** 门判可能比这一版旧：检查类缺项只留这一版还在、合入前、还没过的（作废的、已过的不算） */
const liveCheck = (checks: CheckLite[], ref: string | null | undefined) => {
  const c = ref ? checks.find((x) => x.code === ref) : undefined;
  return c && c.when === "pre_merge" && c.state !== "pass" ? c : null;
};
const liveMissing = (g: GateLite, checks: CheckLite[]) => g.missing.filter((m) => m.kind !== "check" || !m.ref || !!liveCheck(checks, m.ref));
/** 清单里要你勾的检查项（gix#10018 的规矩挪进 blockers.ts：门判写 who=human、这一版还在、合入前、还没结果；已判没过的归智能体修） */
const humanCheckRefs = (bs: Blocker[]) => bs.filter((b) => b.kind === "check" && b.who === "human" && b.ref).map((b) => b.ref!);

/** 门判缺项一句人话（挡门那件和「另外要你…」共用） */
function missText(m: GateLite["missing"][number], agent: string): string {
  const txt: Record<string, string> = {
    pipeline: `流水线没通过：${m.reason ?? ""}`,
    rule: `规则要求的检查没有：${m.reason ?? ""}`,
    review_finding: `换模型审核还有意见没结论，${agent}在处理`,
    review_run: m.state === "running" ? "换模型审核还在跑" : `换模型审核没审成：${m.reason ?? ""}`,
    dependency: `依赖 ${m.ref ?? ""} 还没合入`,
    env: `环境异常：${m.reason ?? ""}`,
    merge: m.reason ?? "能不能干净合入还没核对完",
  };
  return txt[m.kind] ?? m.reason ?? m.kind;
}

const MISS_ORDER = ["merge", "stale", "unjudged", "pipeline", "check", "rule", "review_finding", "review_run", "dependency", "env"];

/** humanRefs：这句里已经说了要你勾的检查项编号（gix#10018：追加待办按编号去重，不按显示文字） */
type PrimaryBlocker = { kind: string; text: string; who: string; humanRefs?: string[] };
function blockerOf(g: GateLite, checks: CheckLite[], agent: string, bs: Blocker[]): PrimaryBlocker {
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
  // 门判比这一版旧时，已作废 / 已过的检查缺项先剔掉，再挑挡在最前面的（不让失效的缺项挡住后面真要人定的，比如审核没审成）
  // gix#10026（L-67 ①）：门判后审核已免 / 已审完的那条（清单里是待重判）不再挡在前面
  const rejudge = bs.filter((b) => b.kind === "rejudge");
  const ms = liveMissing(g, checks)
    .filter((m) => !(m.kind === "review_run" && rejudge.some((b) => b.ref === (m.ref ?? null))))
    .sort((a, b) => MISS_ORDER.indexOf(a.kind) - MISS_ORDER.indexOf(b.kind));
  const first = ms[0];
  const running = checks.filter((c) => c.when === "pre_merge" && c.head_run?.status === "running");
  if (first?.kind === "pipeline" && /running|pending|created/.test(String(first.state ?? ""))) return { kind: "running", text: `这一版 ${head ?? ""} 的检查还在跑`, who: "gix" };
  const bad = checks.filter((c) => c.when === "pre_merge" && c.state !== "pass");
  // 流水线本身要人定（who=human）时不按检查项说，走下面按缺项原样说
  if (first?.kind === "check" || (first?.kind === "pipeline" && bad.length && (first.who ?? "agent") !== "human")) {
    if (running.length && running.length === bad.length)
      // gix#10018（审核 RV-3b000651）：流水线没过排在前面时，先说流水线没过（照抄它的谁来补），再说检查还在跑
      return first.kind === "pipeline"
        ? { kind: "pipeline", text: `流水线没通过：${first.reason ?? ""}；这一版 ${head ?? ""} 的检查还在跑`, who: first.who ?? "agent" }
        : { kind: "running", text: `这一版 ${head ?? ""} 的检查还在跑`, who: "gix" };
    // gix#10018（L-51）：检查类缺项归谁补，直接用门判缺项上已经写好的 who（不按检查项状态猜）：
    // 要人勾的（人工检查项缺证据）写「要你看过并勾选」并进「等你」；不再说「智能体在补跑、你现在不用做什么」
    // 人和智能体的缺项混在一起时（不论哪条排在前面）：先说要你勾的，再带一句智能体在补的，照样进「等你」——你那几项现在就能做
    const humanRefs = humanCheckRefs(bs);
    const agentBad = bad.filter((c) => !humanRefs.includes(c.code));
    // 照抄门判的 who 分组说：门判归 GIX 的（取不到证据、等 CI）写在等 GIX，不说成智能体在补跑
    const gixOf = (c: CheckLite) => checkWho(bs, c.code) === "gix";
    const names = (list: CheckLite[]) => `${list.slice(0, 3).map((c) => {
      const env = envErrorReason(g.missing, c);
      if (env !== undefined) return envErrorText(c, env);
      const why = c.state === "fail" ? "没过" : c.head_run?.reason === "not_in_run" ? "那次运行时还没有这一项" : c.head_run?.reason === "not_run" ? "这次没跑到" : "没结果";
      return `${c.code}「${c.name}」${why}`;
    }).join("、")}${list.length > 3 ? ` 等 ${list.length} 项` : ""}`;
    // 逐项分：这一版正在跑的（GIX 在跑）、门判归 GIX 等取证的、智能体要修 / 补跑的——和放行门检查卡同一套说法
    const isRun = (c: CheckLite) => c.head_run?.status === "running";
    const agentText = (list: CheckLite[]) => {
      const run = list.filter(isRun), gix = list.filter((c) => !isRun(c) && gixOf(c)), mine = list.filter((c) => !isRun(c) && !gixOf(c));
      return [
        mine.length ? `${names(mine)}，${agent}${mine.some((c) => c.state === "fail") ? "在修" : "在补跑"}` : "",
        // G-1：环境异常的不说「在等 GIX 取到结果」，照 names() 里的「环境异常（GIX 那边的事）：原因」
        gix.filter((c) => envErrorReason(g.missing, c) === undefined).length ? `${names(gix.filter((c) => envErrorReason(g.missing, c) === undefined))}，在等 GIX 取到结果` : "",
        gix.filter((c) => envErrorReason(g.missing, c) !== undefined).length ? names(gix.filter((c) => envErrorReason(g.missing, c) !== undefined)) : "",
        run.length ? `${run.map((c) => `${c.code}「${c.name}」`).join("、")} GIX 在跑` : "",
      ].filter(Boolean).join("；");
    };
    const whoOf = (list: CheckLite[]) => (list.every((c) => isRun(c) || gixOf(c)) ? "gix" : "agent");
    if (first.kind === "check" && humanRefs.length)
      return { kind: "check", text: `要你看过并勾选：${humanRefs.join("、")}${agentBad.length ? `；另外 ${agentText(agentBad)}` : ""}`, who: "human", humanRefs };
    // 流水线排在前面：先说流水线没过的原因，再带智能体能补的检查；只剩要人勾的就按流水线说（要你勾的由 releaseStateOf 另外补一句，不说成智能体在补跑）
    // 流水线排在前面时挡门那件按流水线算（种类、谁来补都照抄流水线缺项），检查原因跟在后面；首屏据此先说流水线没过
    if (agentBad.length)
      return first.kind === "pipeline"
        ? { kind: "pipeline", text: `流水线没通过：${first.reason ?? ""}；${agentText(agentBad)}`, who: first.who ?? "agent" }
        : { kind: "check", text: agentText(agentBad), who: whoOf(agentBad) };
    // 门判里的检查缺项这一版都已有结果（门判是旧的、还没重判）：不按旧缺项喊人
    if (first.kind === "check") return { kind: "unjudged", text: `这一版 ${head ?? ""} 的检查都有结果了，${agent}重新判门后这里更新`, who: "agent" };
  }
  if (!first && rejudge.length) return { kind: "rejudge", text: `换模型审核${rejudge[0]!.state === "waived" ? "已免" : "已审完"}，${agent}重新判门后这里更新`, who: "agent" };
  if (!first && g.missing.length) return { kind: "unjudged", text: `这一版 ${head ?? ""} 的检查都有结果了，${agent}重新判门后这里更新`, who: "agent" };
  if (!first) return { kind: "unknown", text: g.label ?? "还不能合", who: "agent" };
  // 归谁照清单（清单照抄门判，同一条只归一方）
  const fb = bs.find((b) => b.kind === first.kind && b.ref === (first.ref ?? null));
  return { kind: first.kind, text: missText(first, agent), who: fb?.who ?? first.who ?? "agent" };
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
  /** gix#10026：最近一次交叉审核的实时状态（running / done / failed / aborted / waived）；门判后免审、审完按它算 */
  reviewLast?: string | null;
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
  // gix#10026：挡门项只在这里算一次，下面各处都读它
  const blockers = merged ? [] : deriveBlockers({ gate: o.gate, checks: o.checks, review: { last: o.reviewLast ?? (o.review.state === "waived" ? "waived" : null) } });
  const ck = o.checksSummary;
  const onHead = !!o.gate.head_sha && o.gate.judged_head_sha === o.gate.head_sha;
  // 审核 RV-4ef27485 第 1 条：已合入时只认合入那个头提交上的门绿；更早头提交的门绿不算（绕过门合入的照实写）
  const verified = merged && o.gate.head_sha && o.gate.judged_head_sha && o.gate.judged_head_sha !== o.gate.head_sha ? null : short(o.gate.judged_head_sha);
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
  const trust = trustStateOf({ merged, checks: o.checks, checksFact, review: o.review, agent, missing: o.gate.missing, regressions: o.regressions, blockers });
  const base = { notes, deviations, facts, rejects, dev: deviations.n > 0, merged: null as ReleaseState["merged"], back, trust, blockers };
  // gix#10019：要你判断的件数 = 和约定不一样的 + 智能体自己定的 + 能信吗里有问题的 + 待你授权的回开始门提案
  // 审核 RV-bae1c855 第 10 条：旧的「先按建议做」待答发问也是一件（和判断区同一份）
  const judgeN = deviations.n + deviations.decided + o.cards.filter((c) => c.group === "ask").length + trust.issues.length + pend.length;
  const noHuman = { needed: false, text: "你现在不用做什么", act: null };

  // R6：没有合入请求
  if (!o.mr && !merged)
    return { ...base, headline: `还没到合入 · ${o.now ? `现在：${o.now}` : "智能体还没建合入请求"}`, k: "none", main: "还没到合入", sub: o.now ? `现在：${o.now}` : "智能体还没建合入请求", notes: back.text ? [back.text] : [], can_merge: false, dev: false, human: noHuman, blocker: null, line: `还没到合入${o.now ? ` · ${o.now}` : ""}`, waiting: false };
  // R7：已合入
  if (merged) {
    const m = {
      checks_text: checksFact.text,
      deviations_text: deviations.n ? `合入时有 ${deviations.n} 处和约定不一样` : "合入时和约定一致",
      revert: { mr_iid: o.mr?.iid ?? o.gate.mr_iid, commit: o.mr?.merge_commit_sha ?? null },
    };
    return { ...base, headline: "已合入 · 你不用做什么", merged: m, k: "merged", main: "已合入", sub: `${m.checks_text} · ${m.deviations_text}`, can_merge: false, human: noHuman, blocker: { kind: "merged", text: "已合入", who: "none" }, line: `已合入 · ${m.deviations_text}`, waiting: false };
  }
  // 已整单打回：本轮结束、任务回到执行中
  if (whole) {
    const sub = `本轮结束，任务回到执行中；你的意见：「${whole.text}」`;
    return { ...base, headline: `已整单打回 · ${agent}按你的意见改，你现在不用做什么`, k: "rejected", main: "已整单打回", sub, can_merge: false, human: { needed: false, text: `${agent}按你的意见改，改完重新进放行门；你可以撤销整单打回`, act: "reject_undo" }, blocker: { kind: "rejected", text: sub, who: "agent" }, line: `已整单打回 · 等${agent}按你的意见改`, waiting: false };
  }
  // 打回的那处还没撤出
  if (parts.length) {
    const p = parts[0]!;
    const what = p.anchor?.what ? `「${p.anchor.what}」` : "那处";
    const sub = `等${agent}撤出你打回的${what}${p.consequence ? `（${p.consequence}）` : ""}，撤完重跑检查${parts.length > 1 ? `；共打回 ${parts.length} 处` : ""}`;
    return { ...base, headline: `不能合 · ${sub}，你现在不用做什么`, k: "back", main: "不能合", sub, can_merge: false, human: { needed: false, text: "你现在不用做什么；改主意可以撤销打回", act: "reject_undo" }, blocker: { kind: "back", text: sub, who: "agent" }, line: `不能合 · 打回的${what}还没撤出`, waiting: false };
  }
  // 冲突 / 检查在跑 / 必过检查没过或没结果 / 门的其它缺项
  if (o.gate.state !== "pass" || o.gate.stale) {
    const b0 = blockerOf(o.gate, o.checks, agent, blockers);
    // gix#10018（审核 RV-b2cb251c）：挡在前面的是别的（流水线等）、同时还有要你勾的检查项——补一句并进「等你」，不说「你现在不用做什么」
    // gix#10026：推广到清单里所有要你动手的（不只检查项）：挡在前面那件没说到的，各补一句
    const hr = humanCheckRefs(blockers).filter((r) => !(b0.humanRefs ?? []).includes(r));
    const said = (b: Blocker) => b.kind === b0.kind && b0.who === "human";
    const otherHuman = humanBlockers(blockers).filter((b) => b.kind !== "check" && !said(b));
    const extra = [...(hr.length ? [`要你看过并勾选：${hr.join("、")}`] : []), ...otherHuman.map((b) => (b.kind === "review_run" ? "换模型审核没审成，要你定：修好环境重审，或决定这次不审" : `${b.ref ?? b.kind}：${b.action}`))];
    const { humanRefs: _hr, ...b1 } = b0;
    const b = extra.length ? { ...b1, text: `${b0.text}；另外${extra.join("；")}`, who: "human" } : b1;
    const human = b.who === "human" ? { needed: true, text: `要你处理：${b.text}`, act: "gate_human" } : noHuman;
    const sub = `${b.text}${b.who === "human" ? "" : "，你现在不用做什么"}${devLine ? `；另外${devLine}` : ""}`;
    // gix#10019：挡门的是检查 / 审核时，细节在「要你判断的」那一件里说，顶上只说谁在处理、你要不要做什么（同一件事只说一次）
    // G-1：挡门的检查是环境异常时，一句话直接说（GIX 那边的事 + 原因），不说「在等 GIX 取到结果」
    const envBlock = b.kind === "check" && b.who === "gix" ? o.checks.filter((c) => c.when === "pre_merge" && c.state !== "pass").map((c) => ({ c, why: envErrorReason(o.gate.missing, c) })).find((x) => x.why !== undefined) : undefined;
    const TRUST: Record<string, string> = { check: b.who === "human" ? "有检查要你看过并勾选" : envBlock ? envErrorText(envBlock.c, envBlock.why) : b.who === "gix" ? "检查在等 GIX 取到结果" : `检查还没全过，${agent}在处理`, running: "这一版的检查还在跑", review_finding: `审核意见还没处理完，${agent}在处理`, review_run: b.who === "human" ? "换模型审核没审成" : "换模型审核还在跑" };
    const needHuman = b.who === "human" || trust.issues.some((x) => x.human);
    const headline = `不能合 · ${TRUST[b.kind] ?? b.text}${needHuman ? "，要你处理（见下面）" : "，你现在不用做什么"}`;
    return { ...base, headline, k: "blocked", main: "不能合", sub, can_merge: false, human, blocker: b, line: `不能合 · ${b.text}`, waiting: b.who === "human" };
  }
  const sub = devLine || "和约定一致";
  return {
    ...base, k: "ok", main: "可以合", sub, can_merge: true,
    headline: judgeN ? `可以合 · 看下面 ${judgeN} 件要你判断的，再决定合入或打回` : "可以合 · 和开始时定的一致，检查和审核都没问题，看懂后去合入",
    human: { needed: true, text: deviations.n ? `看 ${deviations.n} 处和约定不一样的地方，决定合入或打回` : "看懂后去合入", act: "merge" },
    blocker: null, line: `可以合 · ${notes.join("，") || "和约定一致"}`, waiting: true,
  };
}
