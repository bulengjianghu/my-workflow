import { describe, expect, it } from "vitest";
import { deriveBlockers, waitingOnOf } from "../../src/modules/task/blockers.ts";
import { releaseStateOf, reviewSummaryOf, type CheckLite, type GateLite, type ReleaseState } from "../../src/modules/task/release-state.ts";
import { boardOf } from "../../src/modules/task/board.ts";

/**
 * gix#10026（L-69 / L-67）：挡门项只算一次。
 * 状态组合表「流水线 × 检查项 × 审核 × 人工」逐行跑，断言两条规矩：
 *   ①「等你」⊆ 放行门首屏：看板把放行门这一行放进「等你」的，首屏一句话一定说要你处理（或可以合、去合入）；
 *   ② 每个挡门项只归一方：清单里每项 who ∈ human / agent / gix，同一 kind + ref 只出现一次；要不要你处理 ⇔ 清单里有归你的。
 */

const HEAD = "abc1234ff";
const gate = (missing: GateLite["missing"], o: Partial<GateLite> = {}): GateLite => ({ state: missing.length ? "fail" : "pass", mr_iid: 1, head_sha: HEAD, judged_head_sha: HEAD, missing, ...o });
const chk = (code: string, name: string, state: string, run = "none"): CheckLite => ({ code, name, when: "pre_merge", state, head_run: { status: run, commit: HEAD } });
const todoOf = (r: ReleaseState) =>
  boardOf(
    { ref: "gix#1", title: "t", status: "open", status_reason: null, updated_at: "2026-11-20T08:00:00Z", release_since: null, has_open_mr: true, release: r,
      start: { pending: null, rewriting: null }, contract: null, backs: [], chat: { waiting: false, text: null, where_text: null, since: null, waited_minutes: null }, self: null, now: null },
    new Date("2026-11-20T09:00:00Z"),
  ).todo.filter((t) => t.group === "release");

type Row = { name: string; missing: GateLite["missing"]; checks: CheckLite[]; review: ReturnType<typeof reviewSummaryOf>; reviewLast: string | null };

const PIPE = {
  none: [],
  running: [{ kind: "pipeline", state: "running", who: "gix" }],
  failed: [{ kind: "pipeline", state: "failed", reason: "单测作业失败", who: "agent" }],
  unknown: [{ kind: "pipeline", state: "unknown", reason: "取不到流水线", who: "gix" }],
} as const;
// 自动检查 C1：过了 / 没过 / 这一版在跑 / 等 GIX 取证 / 环境异常
const AUTO: Record<string, { c: CheckLite; m: GateLite["missing"] }> = {
  pass: { c: chk("C1", "单测", "pass", "pass"), m: [] },
  fail: { c: chk("C1", "单测", "fail", "fail"), m: [{ kind: "check", ref: "C1", state: "fail", who: "agent" }] },
  running: { c: chk("C1", "单测", "missing", "running"), m: [{ kind: "check", ref: "C1", state: "missing", who: "agent" }] },
  gix: { c: chk("C1", "单测", "missing"), m: [{ kind: "check", ref: "C1", state: "missing", who: "gix" }] },
  env: { c: chk("C1", "单测", "env_error"), m: [{ kind: "check", ref: "C1", state: "env_error", reason: "环境异常：缺环境变量 ARCH_DESK", who: "gix" }] },
  // 门判是旧的：门判时缺，这一版已经过了
  stale: { c: chk("C1", "单测", "pass", "pass"), m: [{ kind: "check", ref: "C1", state: "missing", who: "agent" }] },
};
const done = reviewSummaryOf({ rounds: 1, findings: [{ conclusion: "fixed" }], regressions: [], lastRun: { status: "done", waive_reason: null } });
// 审核：审完 / 在跑 / 没审成（归你）/ 门判后你免了 / 后一轮没审成（之前审过）/ 有意见没结论
const REVIEW: Record<string, { s: ReturnType<typeof reviewSummaryOf>; m: GateLite["missing"]; last: string | null }> = {
  done: { s: done, m: [], last: "done" },
  running: { s: reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: { status: "running", waive_reason: null } }), m: [{ kind: "review_run", ref: "RV-1", state: "running", who: "agent" }], last: "running" },
  failed: { s: reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: { status: "failed", waive_reason: null } }), m: [{ kind: "review_run", ref: "RV-1", state: "failed", reason: "超时", who: "human" }], last: "failed" },
  waivedAfter: { s: reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: { status: "waived", waive_reason: "环境坏了不审" } }), m: [{ kind: "review_run", ref: "RV-1", state: "failed", reason: "超时", who: "human" }], last: "waived" },
  failedAfterDone: { s: reviewSummaryOf({ rounds: 1, findings: [{ conclusion: "fixed" }], regressions: [], lastRun: { status: "failed", waive_reason: null } }), m: [{ kind: "review_run", ref: "RV-2", state: "failed", reason: "超时", who: "human" }], last: "failed" },
  open: { s: reviewSummaryOf({ rounds: 1, findings: [{ conclusion: "open" }], regressions: [], lastRun: { status: "done", waive_reason: null } }), m: [{ kind: "review_finding", ref: "F-1", who: "agent" }], last: "done" },
};
// 人工检查 C2：没有这一项 / 勾过了 / 缺证据要你勾 / 你判过没过（归智能体修）/ 已作废（门判还挂着）
const MANUAL: Record<string, { c: CheckLite[]; m: GateLite["missing"] }> = {
  none: { c: [], m: [] },
  pass: { c: [chk("C2", "截图", "pass", "pass")], m: [] },
  missing: { c: [chk("C2", "截图", "missing")], m: [{ kind: "check", ref: "C2", state: "missing", who: "human" }] },
  fail: { c: [chk("C2", "截图", "fail", "fail")], m: [{ kind: "check", ref: "C2", state: "fail", who: "agent" }] },
  voided: { c: [], m: [{ kind: "check", ref: "C2", state: "missing", who: "human" }] },
};

const rows: Row[] = [];
for (const [p, pm] of Object.entries(PIPE))
  for (const [a, av] of Object.entries(AUTO))
    for (const [r, rv] of Object.entries(REVIEW))
      for (const [h, hv] of Object.entries(MANUAL))
        rows.push({ name: `流水线 ${p} × 检查 ${a} × 审核 ${r} × 人工 ${h}`, missing: [...pm, ...av.m, ...rv.m, ...hv.m] as GateLite["missing"], checks: [av.c, ...hv.c], review: rv.s, reviewLast: rv.last });

const stateOf = (row: Row) =>
  releaseStateOf({
    status: "open", mr: { iid: 1, state: "opened" }, gate: gate(row.missing), cards: [], checks: row.checks,
    checksSummary: { passed: row.checks.filter((c) => c.state === "pass").length, total: row.checks.length },
    regressions: [], review: row.review, rejects: [], agent: "codex", now: null, title: "t", reviewLast: row.reviewLast,
  });

describe("挡门项推导 deriveBlockers：状态组合表（流水线 × 检查项 × 审核 × 人工）", () => {
  it("组合表不少于 500 行", () => expect(rows.length).toBeGreaterThanOrEqual(500));

  it("等你 ⊆ 放行门首屏", () => {
    const bad: string[] = [];
    for (const row of rows) {
      const s = stateOf(row);
      for (const t of todoOf(s)) {
        const ok = s.k === "ok" ? s.headline.startsWith("可以合") : s.headline.includes("要你处理");
        if (!ok) bad.push(`${row.name}：等你「${t.sub}」，首屏「${s.headline}」`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("每个挡门项只归一方", () => {
    const bad: string[] = [];
    for (const row of rows) {
      const s = stateOf(row);
      const keys = s.blockers.map((b) => `${b.kind}:${b.ref}`);
      if (new Set(keys).size !== keys.length) bad.push(`${row.name}：同一项出现两次 ${keys.join(" ")}`);
      for (const b of s.blockers) if (!["human", "agent", "gix"].includes(b.who)) bad.push(`${row.name}：${b.kind}:${b.ref} 归属 ${b.who}`);
      // 要不要你处理、进不进「等你」都按清单：有归你的 ⇔ 要你处理（门不绿时）
      if (s.k === "blocked" && s.human.needed !== s.blockers.some((b) => b.who === "human")) bad.push(`${row.name}：human.needed=${s.human.needed}，清单 ${keys.join(" ")}`);
      // 「能信吗」里要你动手的那一件，在清单里也归你
      for (const x of s.trust.issues) if (x.human && s.k === "blocked" && !s.blockers.some((b) => b.who === "human")) bad.push(`${row.name}：能信吗「${x.text}」要你动手，清单里没有归你的`);
    }
    expect(bad).toEqual([]);
  });

  it("L-67 ① 免审后还没重判门", () => {
    const s = stateOf({ name: "", missing: REVIEW.waivedAfter!.m, checks: [AUTO.pass!.c], review: REVIEW.waivedAfter!.s, reviewLast: "waived" });
    expect(s.blockers).toEqual([expect.objectContaining({ kind: "rejudge", ref: "RV-1", who: "agent" })]);
    expect(todoOf(s)).toEqual([]);
    expect(s.human.needed).toBe(false);
    expect(s.headline).not.toContain("要你处理");
    expect(s.blocker!.text).not.toContain("审核没审成");
    expect(s.trust.issues.filter((x) => x.human)).toEqual([]);
  });

  it("L-67 ② 检查在跑时人工项要你勾", () => {
    const s = stateOf({ name: "", missing: [...PIPE.running, ...AUTO.running!.m, ...MANUAL.missing!.m] as GateLite["missing"], checks: [AUTO.running!.c, ...MANUAL.missing!.c], review: done, reviewLast: "done" });
    expect(todoOf(s)).toHaveLength(1);
    expect(s.headline).toContain("要你处理");
    expect(s.blocker!.text).toContain("要你看过并勾选：C2");
    expect(s.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ human: true, who: expect.stringContaining("C2 要你看过并勾选") });
    expect(s.blockers.filter((b) => b.who === "human")).toEqual([expect.objectContaining({ kind: "check", ref: "C2" })]);
  });
});

describe("挡门项推导：单项规矩", () => {
  it("门判旧了按实时状态：已过 / 作废的不挡；全不挡时待重判", () => {
    const bs = deriveBlockers({ gate: gate([{ kind: "check", ref: "C1", state: "missing", who: "agent" }, { kind: "check", ref: "C9", state: "missing", who: "human" }]), checks: [chk("C1", "单测", "pass", "pass")] });
    expect(bs).toEqual([expect.objectContaining({ kind: "unjudged", who: "agent" })]);
  });
  it("已判没过的人工项归智能体修；在跑的归 GIX", () => {
    const bs = deriveBlockers({ gate: gate([{ kind: "check", ref: "C2", state: "fail", who: "human" }, { kind: "check", ref: "C1", state: "missing", who: "agent" }]), checks: [chk("C2", "截图", "fail", "fail"), chk("C1", "单测", "missing", "running")] });
    expect(bs.map((b) => [b.ref, b.who])).toEqual([["C2", "agent"], ["C1", "gix"]]);
  });
  it("拿不到检查项实时状态时照抄门判；下一步等谁按清单", () => {
    const bs = deriveBlockers({ gate: gate([{ kind: "check", ref: "C2", state: "missing", who: "human" }, { kind: "review_run", ref: "RV-1", state: "failed", who: "human" }]), checks: null, review: { last: "waived" } });
    expect(bs.map((b) => [b.kind, b.who])).toEqual([["check", "human"], ["rejudge", "agent"]]);
    expect(waitingOnOf(bs)).toBe("agent");
    expect(waitingOnOf(bs.filter((b) => b.kind === "check"))).toBe("human");
    expect(waitingOnOf([{ kind: "env", ref: null, who: "gix", state: "env_error", headSha: HEAD, action: "" }])).toBe("evidence");
  });
  it("冲突、旧规则门判、目标分支前进、没判门", () => {
    expect(deriveBlockers({ gate: gate([], { state: "fail", merge_check: { state: "conflict", target_branch: "main" } }), checks: [] })[0]).toMatchObject({ kind: "conflict", who: "agent" });
    expect(deriveBlockers({ gate: gate([], { state: "fail", stale: true }), checks: [] })).toEqual([expect.objectContaining({ kind: "legacy" })]);
    expect(deriveBlockers({ gate: gate([], { state: "stale", target_moved: { branch: "main", from: "a", to: "b" } }), checks: [] })).toEqual([expect.objectContaining({ kind: "stale", who: "agent" })]);
    expect(deriveBlockers({ gate: gate([], { state: "stale", new_commits: true }), checks: [] })).toEqual([expect.objectContaining({ kind: "running", who: "gix" })]);
    expect(deriveBlockers({ gate: gate([], { state: "unjudged" }), checks: [] })).toEqual([expect.objectContaining({ kind: "unjudged" })]);
    expect(deriveBlockers({ gate: gate([]), checks: [] })).toEqual([]);
  });
});
