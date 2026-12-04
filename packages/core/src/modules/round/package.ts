import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import { stableHash } from "../evidence/hash.ts";
import { latestPlanDoc, planDocView, planHistory } from "../plan/service.ts";
import { ruleHitsFor, taskPaths } from "../rule/service.ts";
import { dependencies, projectById, taskRef, type TaskRow } from "../task/repo.ts";
import { taskStateOf } from "../task/state.ts";
import { asksOf, checkGroups, issueOf, milestonesOf, reviewRounds, startOf } from "../task/view.ts";
import type { RoundRow } from "./service.ts";
import { capabilitySummaries } from "../capability/service.ts";
import { githubWorkGuide, localWorkGuide } from "../../forge/index.ts";

/**
 * 任务包（K1，X5；gix#10021 瘦身）：领取时一次给齐智能体开工要的上下文，每样只给一份、给到够用为止，
 * 省掉的全文在 `more` 里写明怎么取（多数是 task_get detail=full）。
 * - 条文只给开工约定 start_contract 那一份；intent 只留版本、齐备判断和计数；
 * - 检查项基线只给编号和指纹；已通过的检查项只给一行（编号、名字、状态），没过的给全（运行历史只留这一版的）；
 * - 只给最新方案加版本列表；线索只给编号和当前结论一句；任务有开工约定时 issue 原文、整合结论 / 范围不再重复给；
 * - 嵌套对象里的空值字段去掉（顶层键保留，null 表示「没有」）；
 * - 拼完超过 PACKAGE_BUDGET 时按 TRIM_ORDER 依次截短可再取的部分（开工约定、还缺的检查项、没答的发问、没结论的审核意见不截）；
 *   还超才按 LAST_RESORT 截这些的长文字、最后只给索引，保证不超上限。
 * 不规定做法；必须上报什么只给一句提要，规则在技能 gix-claim 第 3 节。
 */

/** 任务包大小上限（UTF-8 字节，JSON 序列化后）：gix#10021 定 16KB，以后要调只改这个数 */
export const PACKAGE_BUDGET = 16 * 1024;

const SEALED_BY_DEFAULT = new Set(["iphone", "android", "local_smoke", "regression"]);

export const MUST_REPORT = [
  "动手前 checks_upsert + plan_submit phase=start（约定已有且成立就不交）；改约定 start_back；问人 chat_wait；节点 milestone；方案 plan_submit；建合入请求后登记、gate_check 让门变绿，不合入。细则：技能 gix-claim 第 3 节",
];

/** 省掉的全文怎么取 */
const MORE = {
  full: "task_get detail=full：issue、约定出处、三句人话、开始档案历次、最新方案、全部节点、汇报、审核意见和发问全文（旧版方案只有版本号和图解地址）",
  checks: "完整判据、run 全部字段、运行历史：task_get detail=full 的 checks.rule / agent；判定：check_status",
  leads: "线索原话：lead_get",
  forge: "本地托管的规矩：技能 gix-claim「本地托管项目」一节",
  items: "start_contract.items 没写 origin 的是 you（你确认过的）",
} as const;

type Json = unknown;

type Contract = NonNullable<Awaited<ReturnType<typeof startOf>>["contract"]>;

/**
 * 开工约定的包内写法：条文全给，每条 { id, part, text, origin?, src, gist?, … }。
 * origin 是 you（你确认过的）时不写；出处压成一行 src「类别 出处 · 为什么：…」。
 * 人看的三句人话（plain）、确认历史只给条数、审法只给配置（一句话在 review_text）。
 */
function compactContract(c: Contract) {
  const { history, plain: _plain, review, items, ...rest } = c as Contract & { history?: unknown[]; plain?: unknown; review?: Record<string, unknown> | null };
  return {
    ...rest,
    items: items.map(({ source, origin, ...it }) => ({
      ...it,
      ...(origin === "you" ? {} : { origin }),
      src: source ? [source.kind, source.ref, (source as { why?: string }).why ? `· 为什么：${(source as { why?: string }).why}` : null].filter(Boolean).join(" ") : null,
    })),
    review: review ? { mode: review.mode, rounds: review.rounds, by: review.by, note: review.note } : null,
    history_count: history?.length ?? 0,
  };
}

/** 去掉嵌套对象里的 null / undefined / 空对象（空数组保留：「没有检查项」本身是信息） */
export function prune(v: Json): Json {
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) {
      const y = prune(x);
      if (y === null || y === undefined) continue;
      if (y && typeof y === "object" && !Array.isArray(y) && !(y instanceof Date) && Object.keys(y).length === 0) continue;
      out[k] = y;
    }
    return out;
  }
  return v;
}

const oneLine = (s: unknown, n: number): string | null => {
  if (s === null || s === undefined) return null;
  const x = String(s).replace(/\s+/g, " ").trim();
  if (!x) return null;
  const first = /^(.+?[。；！？])/.exec(x)?.[1] ?? x;
  return first.length > n ? `${first.slice(0, n - 1)}…` : first;
};

/** 截到 n 字节以内（UTF-8），截了就注明全文怎么取 */
const cutText = (s: unknown, n: number, how: string): string | null => {
  if (s === null || s === undefined) return null;
  const x = String(s);
  if (Buffer.byteLength(x) <= n) return x;
  let lo = 0, hi = x.length;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (Buffer.byteLength(x.slice(0, m)) <= n) lo = m; else hi = m - 1; }
  return `${x.slice(0, lo)}…（截短，全文见 ${how}）`;
};

export const sizeOf = (v: Json): number => Buffer.byteLength(JSON.stringify(v));

export async function buildTaskPackage(q: Queryable, deps: ServiceDeps, task: TaskRow, round: RoundRow) {
  return fitBudget(await assemblePackage(q, deps, task, round));
}

async function assemblePackage(q: Queryable, deps: ServiceDeps, task: TaskRow, round: RoundRow) {
  const p = await projectById(q, task.project_id);
  const ref = taskRef(p.key, task);
  const leads = await q.query("select l.code, l.kind, l.conclusion, l.text from task_lead tl join lead l on l.id = tl.lead_id where tl.task_id = $1 order by l.no", [task.id]);
  const plan = await latestPlanDoc(q, task.id);
  const start = await startOf(q, task.id);
  const groups = await checkGroups(q, deps, task);
  const hits = await ruleHitsFor(q, task.project_id, await taskPaths(q, task.id));
  const prev = await q.query("select n, actor, end_kind, report, claimed_at, ended_at from round where task_id = $1 and n < $2 order by n desc limit 1", [task.id, round.n]);
  const review = await reviewRounds(q, task.id);
  const asks = await asksOf(q, task.id);
  const mrs = (await q.query("select mr_iid, source_branch, head_sha, state from task_mr where task_id = $1 order by mr_iid", [task.id])).rows;
  const milestones = await milestonesOf(q, task.id);
  const last = prev.rows[0];
  // 还缺的：名字见 checks 里同编号那条，这里只给状态、原因和怎么补
  const missing = groups.all.filter((c) => c.when === "pre_merge" && c.state !== "pass").map((c) => ({ code: c.code, state: c.state, reason: c.reason, hint: c.hint }));
  // 同样的提示只写一次，后面的写「同 Cx」
  missing.forEach((m, i) => {
    const j = missing.findIndex((x) => x.hint && x.hint === m.hint);
    if (j >= 0 && j < i) m.hint = `同 ${missing[j]!.code}`;
    const k = missing.findIndex((x) => x.reason && x.reason === m.reason);
    if (k >= 0 && k < i) m.reason = `同 ${missing[k]!.code}`;
  });
  const missingCodes = new Set(missing.map((m) => m.code));
  const issue = await issueOf(deps, p, task);
  const contract = start.contract;
  // 有开工约定时，issue 原文（立项生成的多半就是整合结论 + 范围 + 线索）和整合结论 / 范围都和约定讲同一件事：只给标题和链接
  const hasContract = !!contract;
  const planView = plan ? planDocView(deps.config, p.key, task, plan, true) : null;

  const pkg = {
    segment: { n: round.n, actor: round.actor, claimed_at: round.claimed_at, expires_at: round.expires_at, renew_every_minutes: deps.config.renewMinutes },
    task: {
      ref, project: p.key, issue_iid: task.issue_iid, title: task.title, kind: task.kind, status: task.status, ...(await taskStateOf(q, task)),
      ...(hasContract ? {} : { summary: task.summary, scope: task.scope }),
      priority: task.priority, severity: task.severity,
    },
    issue: {
      iid: issue.iid, url: issue.url, title: issue.title, labels: issue.labels, state: issue.state, fetched: issue.fetched,
      ...(hasContract ? {} : { description: cutText(issue.description, 6000, "more.full"), assignees: issue.assignees }),
    },
    /** 线索：编号 + 当前结论一句（没有结论取原话一句） */
    leads: leads.rows.map((l) => ({ code: l.code as string, kind: l.kind as string, line: oneLine(l.conclusion ?? l.text, 80) })),
    /** 开始门：最新开始档案的版本与齐备判断（条文见 start_contract.items；没有开始档案为 null） */
    intent: start.intent
      ? { version: start.intent.version, readiness: start.intent.readiness, reason: start.intent.reason, line: (start.intent as { line?: string }).line, at: start.intent.at, by: start.intent.by, inferred: start.intent.inferred, unlocated: start.intent.unlocated, agent: start.intent.agent }
      : null,
    /** 检查项基线：编号 + 指纹（判据等全文见 more.checks）；对照差异在 checks_diff */
    checks_baseline: start.checks_baseline
      ? { version: start.checks_baseline.version, checks: start.checks_baseline.checks.map((c) => ({ code: (c as { code: string }).code, fp: stableHash(c).slice(0, 12) })) }
      : null,
    checks_diff: start.checks_diff,
    /** P1 开工约定（唯一一份条文）：status confirmed / unreviewed / pending / revoked；按它做，动到它要回开始门 */
    start_contract: contract ? compactContract(contract) : null,
    /** 最新方案档案（正文、影响范围、结果一句话、图解地址；偏离和动了哪里只给标题） */
    plan: planView
      ? {
          version: planView.version, summary: planView.summary, outcome: plan!.outcome, body: plan!.body, impact_paths: planView.impact_paths,
          explain_url: planView.explain_url, no_explain: planView.no_explain,
          explain_ok: plan!.explain_lint ? (plan!.explain_lint as { ok: boolean }).ok : null,
          deviations: plan!.deviations.map((d) => d.what),
          ask_codes: plan!.ask_codes, created_by: planView.created_by, created_at: planView.created_at,
        }
      : null,
    /** 方案版本列表（全文见 more.full） */
    plan_history: (await planHistory(q, task.id)).map((d) => ({ version: d.version, summary: oneLine(d.summary, 80), created_at: d.created_at })),
    /** 已通过的只给一行；没过的给全（运行历史只留这一版的 head_run） */
    checks: groups.all.map((c) =>
      c.state === "pass"
        ? { code: c.code, name: c.name, state: c.state }
        : {
            ...c, category_label: undefined, runs: undefined,
            // 执行命令只留 commands（准备步骤、前提等见 more.checks）；还缺的原因和提示在 missing 里，不重复
            // 执行命令留 commands 和副作用标注（改检查项时要带全 run，全文见 more.checks）
            criteria: { ...(c.criteria as Record<string, unknown>), run: ((r) => (r ? { commands: r.commands, side_effects: r.side_effects } : undefined))((c.criteria as { run?: { commands?: unknown; side_effects?: unknown } }).run) },
            ...(missingCodes.has(c.code) ? { reason: undefined, hint: undefined } : {}),
            // 默认值不写：证据级别按类别、没要求先红、没复用、这一版还没跑、没有证据
            // 证据级别只在和类别默认不一样时写（真机 / 本机冒烟 / 回归默认 sealed，其余 independent）
            required_level: c.required_level === (SEALED_BY_DEFAULT.has(c.category) ? "sealed" : "independent") ? undefined : c.required_level,
            needs_red_first: c.needs_red_first || undefined, reused: c.reused || undefined,
            head_run: c.head_run.status === "none" && !c.head_run.reason ? undefined : c.head_run,
            evidence_ids: c.evidence_ids.length ? c.evidence_ids : undefined, runs_count: c.runs.length || undefined,
            source: c.source === "rule" ? "rule" : undefined,
          },
    ),
    missing,
    rules: hits.map((h) => ({ rule_id: h.rule.id, paths: h.rule.paths, must_have: h.rule.must_have, run_when: h.rule.run_when, reason: h.rule.reason, matched: h.matched })),
    open_review_findings: review.findings.filter((f) => f.conclusion === "open").map((f) => ({ id: f.id, text: f.text, by_kind: f.by_kind, by: f.by, created_at: f.created_at })),
    asks: asks.map((a) => ({ code: a.code, question: a.question, mode: a.mode, status: a.status, answer: a.answer })),
    /** 最近 3 个节点（全部见 more.full） */
    milestones: milestones.slice(-3),
    milestones_count: milestones.length,
    mrs,
    dependencies: await dependencies(q, task.id),
    last_segment: last ? { n: last.n, actor: last.actor, end_kind: last.end_kind, abnormal: last.end_kind !== "report", report: last.report, ended_at: last.ended_at } : null,
    /** K2 能力目录摘要（CI / Remote / 本机冒烟 / 人工）；全文用 capabilities 工具取 */
    capabilities: await capabilitySummaries(q, task.project_id, p.key),
    /**
     * 托管端：本地托管（LF-D5）/ GitHub 托管（GH-D4）项目附分支 / worktree / 建合入请求 / 合入的约定；GitLab 项目只有 kind。
     * rules 文本不进包（省预算，规则写在 gix-claim 技能里）。
     */
    forge: ((g) => (g ? { ...g, rules: undefined } : { kind: "gitlab" as const }))(
      githubWorkGuide(p, task, (mrs.find((m) => m.state === "opened") ?? mrs[mrs.length - 1])?.source_branch ?? null) ?? localWorkGuide(p, task, (mrs.find((m) => m.state === "opened") ?? mrs[mrs.length - 1])?.source_branch ?? null),
    ),
    must_report: MUST_REPORT,
    /** 省掉的全文怎么取 */
    more: { ...MORE } as Record<string, string>,
    /** 超过上限时截短了哪些（没截为空） */
    trimmed: [] as string[],
  };
  // 顶层键保留（null = 没有），嵌套对象去空值
  const out = Object.fromEntries(Object.entries(pkg).map(([k, v]) => [k, v === null ? null : prune(v)])) as typeof pkg;
  return out;
}

type Pkg = Awaited<ReturnType<typeof assemblePackage>>;

/**
 * 超过上限时按顺序截短可再取的部分；开工约定、还缺的检查项、没答的发问、没结论的审核意见不动。
 * 截完仍超（极端大的约定）就原样返回并在 trimmed 里写明，宁可超也不丢约定。
 */
const TRIM_ORDER: Array<[string, (p: Pkg) => void]> = [
  ["plan.body≤3KB", (p) => { if (p.plan?.body) p.plan.body = cutText(p.plan.body, 3000, "more.full")!; }],
  ["last_segment.report 只留 done/remaining", (p) => {
    const r = p.last_segment?.report as Record<string, unknown> | undefined;
    if (r && p.last_segment) p.last_segment.report = prune({ done: cutText(r.done, 600, "more.full"), remaining: cutText(r.remaining, 400, "more.full") }) as Record<string, unknown>;
  }],
  ["milestones.note≤150B", (p) => { p.milestones = p.milestones.map((m) => ({ ...m, note: cutText(m.note, 150, "more.full") })) as typeof p.milestones; }],
  ["issue.description≤1.5KB", (p) => { const i = p.issue as { description?: string | null }; if (i.description) i.description = cutText(i.description, 1500, "more.full"); }],
  ["plan.body≤1.2KB", (p) => { if (p.plan?.body) p.plan.body = cutText(p.plan.body, 1200, "more.full")!; }],
  ["plan_history 只留号", (p) => { p.plan_history = p.plan_history.map((h) => ({ version: h.version })) as typeof p.plan_history; }],
  ["asks 已答只留号", (p) => { p.asks = p.asks.map((a) => (a.status === "pending" ? a : { code: a.code, status: a.status })) as typeof p.asks; }],
  ["start_contract.items.src 只留类别", (p) => {
    const c = p.start_contract as { items?: Array<{ src?: string | null }> } | null;
    for (const it of c?.items ?? []) if (it.src) it.src = it.src.split(" ")[0]!;
  }],
  ["milestones 只留 1 个", (p) => { p.milestones = p.milestones.slice(-1); }],
  ["last_segment.report 只留 remaining", (p) => {
    const r = p.last_segment?.report as Record<string, unknown> | undefined;
    if (r && p.last_segment) p.last_segment.report = prune({ remaining: r.remaining }) as Record<string, unknown>;
  }],
  ["plan.body≤400B", (p) => { if (p.plan?.body) p.plan.body = cutText(p.plan.body, 400, "more.full")!; }],
  ["checks.criteria.cases 只给条数", (p) => {
    for (const c of p.checks as Array<{ criteria?: { cases?: unknown[]; cases_count?: number } }>)
      if (c.criteria?.cases?.length) { c.criteria.cases_count = c.criteria.cases.length; delete c.criteria.cases; }
  }],
  ["checks.criteria.text≤90B", (p) => {
    for (const c of p.checks as Array<{ criteria?: { text?: string } }>) if (c.criteria?.text) c.criteria.text = cutText(c.criteria.text, 90, "more.checks")!;
  }],
];

/**
 * 前面都截完还超（约定特别长、审核意见 / 发问 / 缺项原因特别长）：先把这些长文字截短（编号、状态不动），
 * 还超就只给索引（编号 + 状态 + 一句），保证任务包永远 ≤ PACKAGE_BUDGET；全文都能从 more.full 取。
 */
const LAST_RESORT: Array<[string, (p: Pkg) => void]> = [
  ["长文字截短（审核意见 / 发问 / 缺项原因 300B）", (p) => {
    for (const f of p.open_review_findings as Array<{ text: string }>) f.text = cutText(f.text, 300, "more.full")!;
    for (const a of p.asks as Array<Record<string, unknown>>) {
      if (a.question) a.question = cutText(a.question, 300, "more.full");
      const ans = a.answer as Record<string, unknown> | undefined;
      if (ans) for (const k of ["text", "quote"]) if (ans[k]) ans[k] = cutText(ans[k], 300, "more.full");
    }
    for (const m of p.missing as Array<Record<string, unknown>>) for (const k of ["reason", "hint"]) if (m[k]) m[k] = cutText(m[k], 200, "more.checks");
  }],
  ["约定条文截到 150B", (p) => {
    const c = p.start_contract as { items?: Array<{ text: string; src?: string }> } | null;
    for (const it of c?.items ?? []) { it.text = cutText(it.text, 150, "more.full")!; delete it.src; }
  }],
  ["只给索引", (p) => {
    const q = p as unknown as Record<string, unknown>;
    const c = p.start_contract as { items?: Array<{ id: string; part: string; text: string }> } | null;
    if (c?.items) (c as Record<string, unknown>).items = (c.items as Array<{ id: string; part: string; text: string; origin?: string }>).map((it) => ({ id: it.id, part: it.part, ...(it.origin ? { origin: it.origin } : {}), text: cutText(it.text, 45, "more.full") }));
    q.open_review_findings = (p.open_review_findings as Array<{ id: string; text: string }>).map((f) => ({ id: f.id, text: cutText(f.text, 60, "more.full") }));
    q.asks = (p.asks as Array<{ code: string; status: string; question?: string }>).map((a) => ({ code: a.code, status: a.status, question: cutText(a.question, 60, "more.full") }));
    q.missing = (p.missing as Array<{ code: string; state: string }>).map((m) => ({ code: m.code, state: m.state }));
    q.checks = (p.checks as Array<{ code: string; name: string; state: string }>).map((c2) => ({ code: c2.code, name: cutText(c2.name, 60, "more.checks"), state: c2.state }));
    if (p.plan) q.plan = { version: p.plan.version, summary: cutText(p.plan.summary, 200, "more.full") };
    q.last_segment = p.last_segment ? { n: p.last_segment.n, end_kind: p.last_segment.end_kind, abnormal: p.last_segment.abnormal } : null;
    q.milestones = [];
    q.issue = { iid: p.issue.iid, url: p.issue.url, title: p.issue.title };
    q.leads = (p.leads as Array<{ code: string }>).map((l) => ({ code: l.code }));
  }],
];

/** 只给索引还超（条目特别多）：各列表从尾部减半，留下前面的，`cut_lists` 写每个列表一共多少条、全文去哪取 */
const LISTS: Array<[string, (p: Pkg) => unknown[] | undefined, (p: Pkg, v: unknown[]) => void]> = [
  ["open_review_findings", (p) => p.open_review_findings, (p, v) => void ((p as unknown as Record<string, unknown>).open_review_findings = v)],
  ["asks", (p) => p.asks, (p, v) => void ((p as unknown as Record<string, unknown>).asks = v)],
  ["checks", (p) => p.checks, (p, v) => void ((p as unknown as Record<string, unknown>).checks = v)],
  ["missing", (p) => p.missing, (p, v) => void ((p as unknown as Record<string, unknown>).missing = v)],
  ["plan_history", (p) => p.plan_history, (p, v) => void ((p as unknown as Record<string, unknown>).plan_history = v)],
  ["start_contract.items", (p) => (p.start_contract as { items?: unknown[] } | null)?.items, (p, v) => void ((p.start_contract as Record<string, unknown>).items = v)],
];

function fitBudget(p: Pkg): Pkg {
  for (const [what, cut] of [...TRIM_ORDER, ...LAST_RESORT]) {
    const before = sizeOf(p);
    if (before <= PACKAGE_BUDGET) break;
    cut(p);
    if (sizeOf(p) < before) p.trimmed.push(what);
  }
  const totals: Record<string, number> = {};
  while (sizeOf(p) > PACKAGE_BUDGET) {
    // 挑当前最大的列表减半
    let best: (typeof LISTS)[number] | null = null, bestSize = 0;
    for (const l of LISTS) { const v = l[1](p); if (v && v.length > 1 && sizeOf(v) > bestSize) { best = l; bestSize = sizeOf(v); } }
    if (!best) break;
    const v = best[1](p)!;
    totals[best[0]] ??= v.length;
    best[2](p, v.slice(0, Math.ceil(v.length / 2)));
  }
  if (Object.keys(totals).length) {
    (p as unknown as Record<string, unknown>).cut_lists = Object.fromEntries(Object.entries(totals).map(([k, n]) => [k, `共 ${n} 条，这里只列前面的；全文见 more.full`]));
    p.trimmed.push("列表只留前面的");
  }
  // 兜底：极端情况下仍超（单个列表只剩 1 条也很大），去掉非必需的块
  for (const k of ["milestones", "capabilities", "rules", "dependencies", "mrs", "checks_diff", "must_report"] as const) {
    if (sizeOf(p) <= PACKAGE_BUDGET) break;
    (p as unknown as Record<string, unknown>)[k] = null;
    p.trimmed.push(`${k} 不给`);
  }
  return p;
}
