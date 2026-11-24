import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lintBrief } from "../../src/modules/plan/brief.ts";
import { releaseStateOf, reviewSummaryOf, type GateLite } from "../../src/modules/task/release-state.ts";
import { boardOf } from "../../src/modules/task/board.ts";
import type { AttnCard } from "../../src/modules/task/release.ts";
import { createTestEnv, minimalExplainHtml, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * 放行门第 17 版（落地文档 P3）：
 * - 放行状态只在服务端算，顺序 已合入 → 已整单打回 → 打回的那处没撤出 → 冲突 / 在跑 / 必过检查没过 → 可以合；偏离只提示；
 * - 偏离字段写到能决定，brief_lint 缺项只提示；
 * - 打回某一处 / 整单打回、后果、撤销；打回的那处撤出前挡门；
 * - 运行固化：每次运行开始时的验收集合不被后来的改动改写，缺项按原因写。
 */

const card = (o: Partial<AttnCard>): AttnCard => ({
  id: "d1", type: "agent", group: "dev", what: "立项卡指向已有任务时也并入", agreed: "不改立项流程", actual: "指向已有任务时并入", why: "不改会假成功", impact: null,
  reach: "被并入的任务", worst: "并错任务", fallback: "没有", back_cost: "约 30 分钟", verify: { claim: "选已有任务 → 并入", refs: ["check:C1"] }, asked: null,
  anchor: "m", gix: [], explained: true, ...o,
});
const gate = (o: Partial<GateLite> = {}): GateLite => ({ state: "pass", mr_iid: 1, head_sha: "abc1234ff", judged_head_sha: "abc1234ff", missing: [], ...o });
const review = reviewSummaryOf({ rounds: 2, findings: [{ conclusion: "fixed" }, { conclusion: "out_of_scope" }], regressions: [], lastRun: { status: "done", waive_reason: null } });
const base = {
  status: "open", mr: { iid: 1, state: "opened" }, gate: gate(), cards: [card({})],
  checks: [{ code: "C1", name: "并入", when: "pre_merge", state: "pass", head_run: { status: "pass", commit: "abc1234ff" } }],
  checksSummary: { passed: 1, total: 1 }, regressions: [], review, rejects: [], agent: "codex", now: "做完", title: "t",
};

describe("放行状态 releaseStateOf（纯函数）", () => {
  it("有一处没回来问的偏离：结论仍是可以合，带补充说明；这一版验过就不算没验证", () => {
    const s = releaseStateOf(base);
    expect(s).toMatchObject({ k: "ok", main: "可以合", can_merge: true, dev: true, sub: "有 1 处和约定不一样（没回开始门问你）", deviations: { n: 1, unverified: 0 } });
    expect(s.notes).toEqual(["有 1 处和约定不一样（没回开始门问你）"]);
    expect(s.line).toBe("可以合 · 有 1 处和约定不一样（没回开始门问你）");
    const u = releaseStateOf({ ...base, checks: [{ ...base.checks[0]!, state: "missing", head_run: { status: "none", commit: "abc1234ff" } }] });
    expect(u.notes).toEqual(["有 1 处和约定不一样（没回开始门问你）", "其中 1 处这一版还没验证"]);
    // 授权过的、智能体自己定的不算「和约定不一样」
    const a = releaseStateOf({ ...base, cards: [card({ group: "authorized", asked: "K-3" }), card({ id: "d2", group: "decided" })] });
    expect(a).toMatchObject({ k: "ok", dev: false, sub: "和约定一致", deviations: { n: 0, authorized: 1, decided: 1 } });
  });

  it("顺序：没有合入请求 → 已合入 → 已整单打回 → 打回的那处没撤出 → 冲突 → 检查在跑 → 必过检查没过", () => {
    expect(releaseStateOf({ ...base, mr: null })).toMatchObject({ k: "none", main: "还没到合入", notes: [] });
    const merged = releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged", merge_commit_sha: "m1" }, rejects: [rej("whole")] });
    expect(merged).toMatchObject({ k: "merged", main: "已合入", merged: { checks_text: "合入前检查 1/1，验的是 abc1234", deviations_text: "合入时有 1 处和约定不一样", revert: { mr_iid: 1, commit: "m1" } } });
    expect(releaseStateOf({ ...base, rejects: [rej("whole"), rej("part")] })).toMatchObject({ k: "rejected", main: "已整单打回", can_merge: false });
    const back = releaseStateOf({ ...base, rejects: [rej("part")], gate: gate({ state: "fail", missing: [{ kind: "review_finding", who: "agent" }] }) });
    expect(back).toMatchObject({ k: "back", main: "不能合" });
    expect(back.sub).toContain("撤出你打回的「立项卡指向已有任务时也并入」（约 30 分钟）");
    // 撤销了的打回不算
    expect(releaseStateOf({ ...base, rejects: [{ ...rej("part"), withdrawn_at: "x" }] }).k).toBe("ok");
    const conflict = releaseStateOf({ ...base, gate: gate({ state: "fail", merge_check: { state: "conflict", target_branch: "main", files: ["a"] }, missing: [{ kind: "merge", state: "conflict" }, { kind: "check", ref: "C1" }] }) });
    expect(conflict).toMatchObject({ k: "blocked", blocker: { kind: "conflict" }, human: { needed: false } });
    expect(conflict.sub).toBe("和 main 冲突 1 个文件，codex 在同步，你现在不用做什么；另外有 1 处和约定不一样（没回开始门问你）");
    expect(releaseStateOf({ ...base, gate: gate({ state: "stale", head_sha: "def5678aa", new_commits: true }) }).blocker).toMatchObject({ kind: "running" });
    const fail = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C1" }] }), checks: [{ ...base.checks[0]!, state: "missing", head_run: { status: "none", commit: "x", reason: "not_in_run" } }] });
    expect(fail.blocker).toMatchObject({ kind: "check", text: "C1「并入」那次运行时还没有这一项，codex 在补跑" });
    // 门要人处理的缺项：告诉人现在要做什么
    const human = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "review_run", state: "failed", reason: "审核者挂了", who: "human" }] }) });
    expect(human.human).toMatchObject({ needed: true });
    expect(human.waiting).toBe(true);
  });

  it("gix#10018：检查类缺项按门判缺项上的 who 说人话——要人勾的写「要你看过并勾选」并进「等你」，智能体能补的照旧", () => {
    const miss = (who: string) => gate({ state: "fail", missing: [{ kind: "check", ref: "C6", state: "missing", reason: "缺证据", who }, { kind: "check", ref: "C7", state: "missing", reason: "缺证据", who }] });
    const checks = ["C6", "C7"].map((code) => ({ code, name: `人工看 ${code}`, when: "pre_merge", state: "missing", head_run: { status: "none", commit: "x", reason: "not_run" } }));
    // 人工检查项缺证据（who=human）：写「要你看过并勾选：C6、C7」，进「等你」，不说「你现在不用做什么」
    const manual = releaseStateOf({ ...base, gate: miss("human"), checks: [...checks, ...base.checks] });
    expect(manual.blocker).toMatchObject({ kind: "check", who: "human", text: "要你看过并勾选：C6、C7" });
    expect(manual.human).toMatchObject({ needed: true });
    expect(manual.waiting).toBe(true);
    expect(manual.sub).not.toContain("你现在不用做什么");
    expect(manual.sub).not.toContain("智能体在补跑");
    // 智能体能补的（who=agent）照旧写「智能体在补跑」，不进「等你」
    const auto = releaseStateOf({ ...base, gate: miss("agent"), checks: [...checks, ...base.checks] });
    expect(auto.blocker).toMatchObject({ kind: "check", who: "agent", text: expect.stringContaining("在补跑") });
    expect(auto.human.needed).toBe(false);
    expect(auto.waiting).toBe(false);
    // 混着缺（智能体的排在前面也一样）：先说要你勾的，再带一句智能体在补的，照样进「等你」
    const mixed = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C6", state: "missing", reason: "缺证据", who: "agent" }, { kind: "check", ref: "C7", state: "missing", reason: "缺证据", who: "human" }] }), checks: [...checks, ...base.checks] });
    expect(mixed.blocker).toMatchObject({ kind: "check", who: "human" });
    expect(mixed.blocker!.text).toMatch(/^要你看过并勾选：C7；另外 C6「人工看 C6」这次没跑到，.*在补跑$/);
    expect(mixed.waiting).toBe(true);
    // 流水线挡在前面（没过 / 在跑），同时有要人勾的：照样喊人、进「等你」，人工项不说成智能体在补跑
    const c1 = { code: "C1", name: "截图对照", when: "pre_merge", state: "missing", head_run: { status: "none", commit: "x", reason: "not_run" } };
    const c2 = { code: "C2", name: "单测", when: "pre_merge", state: "fail", head_run: { status: "fail", commit: "x" } };
    const humanC1 = { kind: "check", ref: "C1", state: "missing", reason: "缺证据", who: "human" };
    const failed = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "lint 没过", who: "agent" }, humanC1] }), checks: [c1] });
    expect(failed.blocker).toMatchObject({ kind: "pipeline", who: "human" });
    expect(failed.blocker!.text).toBe("流水线没通过：lint 没过；另外要你看过并勾选：C1");
    expect(failed.waiting).toBe(true);
    expect(failed.sub).not.toContain("你现在不用做什么");
    const running = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "running", who: "gix" }, humanC1] }), checks: [c1] });
    expect(running.blocker!.text).toContain("另外要你看过并勾选：C1");
    expect(running.waiting).toBe(true);
    const both = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "单测没过", who: "agent" }, { kind: "check", ref: "C2", state: "fail", who: "agent" }, humanC1] }), checks: [c1, c2] });
    expect(both.blocker!.text).toMatch(/^流水线没通过：单测没过；C2「单测」没过，.*在修；另外要你看过并勾选：C1$/);
    expect(both.waiting).toBe(true);
    // 流水线本身要人定（who=human）：按流水线原样说，不改说检查项
    const pipeHuman = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "blocked", reason: "要你手动放行", who: "human" }, { kind: "check", ref: "C2", state: "fail", who: "agent" }] }), checks: [c2] });
    expect(pipeHuman.blocker).toMatchObject({ kind: "pipeline", who: "human", text: "流水线没通过：要你手动放行" });
    // 流水线要人定 + 人工检查也缺：两件都说
    const pipeHumanC1 = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "blocked", reason: "手动作业 deploy 没点", who: "human" }, humanC1] }), checks: [c1] });
    expect(pipeHumanC1.blocker!.text).toBe("流水线没通过：手动作业 deploy 没点；另外要你看过并勾选：C1");
    // 看板「等你」里那一件也两件都说
    const todo = boardOf({ ref: "gix#1", title: "t", status: "open", status_reason: null, updated_at: "2026-11-20T08:00:00Z", release_since: null, has_open_mr: true, release: pipeHumanC1,
      start: { pending: null, rewriting: null }, contract: null, backs: [], chat: { waiting: false, text: null, where_text: null, since: null, waited_minutes: null }, self: null, now: null }, new Date("2026-11-20T09:00:00Z")).todo;
    expect(todo).toHaveLength(1);
    expect(todo[0]!.sub).toContain("手动作业 deploy 没点");
    expect(todo[0]!.sub).toContain("要你看过并勾选：C1");
    // 门判还是旧头提交上的（C1 缺证据），这一版 C1 已经过了：不再叫你勾
    const stale = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "lint 没过", who: "agent" }, humanC1] }), checks: [{ ...c1, state: "pass" }] });
    expect(stale.blocker!.text).not.toContain("要你看过并勾选");
    expect(stale.waiting).toBe(false);
    const wait0 = (r: ReturnType<typeof releaseStateOf>) => boardOf({ ref: "gix#1", title: "t", status: "open", status_reason: null, updated_at: "2026-11-20T08:00:00Z", release_since: null, has_open_mr: true, release: r,
      start: { pending: null, rewriting: null }, contract: null, backs: [], chat: { waiting: false, text: null, where_text: null, since: null, waited_minutes: null }, self: null, now: null }, new Date("2026-11-20T09:00:00Z")).todo;
    // 旧门判缺 C1，C1 后来作废了（不在这一版的检查项里）：不叫你勾
    const voided = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [humanC1] }), checks: base.checks.filter((c) => c.code !== "C1") });
    expect(voided.waiting).toBe(false);
    expect(wait0(voided)).toEqual([]);
    // C1 是门判唯一缺项，后来同一头提交上勾过了、还没重判：不按旧缺项喊人
    const ticked = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [humanC1] }), checks: [{ ...c1, state: "pass" }] });
    expect(ticked.blocker).toMatchObject({ kind: "unjudged", who: "agent" });
    expect(wait0(ticked)).toEqual([]);
    // 流水线作业名里碰巧有「要你看过并勾选」：按检查项编号去重，C1 照样喊
    const named = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "作业「要你看过并勾选发布清单」失败", who: "agent" }, humanC1] }), checks: [c1] });
    expect(named.blocker!.text).toBe("流水线没通过：作业「要你看过并勾选发布清单」失败；另外要你看过并勾选：C1");
    expect(wait0(named)).toHaveLength(1);
    // 失效的检查缺项不挡在前面：C1 勾过 / 作废了，同时交叉审核没审成要人定——「等你」里留着审核那件
    const rvFailed = { kind: "review_run", ref: "RV-1", state: "failed", reason: "最近一次交叉审核没审成：超时", who: "human" };
    for (const checks of [[{ ...c1, state: "pass" }], []]) {
      const r = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [humanC1, rvFailed] }), checks });
      expect(r.blocker).toMatchObject({ kind: "review_run", who: "human" });
      expect(wait0(r)).toHaveLength(1);
    }
    // 看板和放行门「能信吗」同一条规矩：照抄门判的 who；人判过没过的（门判 who=agent）归智能体修，不叫你勾
    const failedManual = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C1", state: "fail", reason: "人判没过", who: "agent" }] }), checks: [{ ...c1, state: "fail" }] });
    expect(failedManual.blocker).toMatchObject({ who: "agent" });
    expect(failedManual.blocker!.text).not.toContain("要你看过并勾选");
    expect(wait0(failedManual)).toEqual([]);
    const manualC1 = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [humanC1] }), checks: [c1], checksSummary: { passed: 0, total: 1 } });
    expect(manualC1.blocker!.text).toBe("要你看过并勾选：C1");
    expect(manualC1.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ who: "要你看过并勾选", human: true });
    // 看板只按门判缺项补「要你勾」的检查项，不另外补审核这类事（那边以放行门为准）：C2 没过 + 审核没审成，挡门那件是 C2、只说智能体在修
    const cFail = { code: "C2", name: "单测", when: "pre_merge", state: "fail", head_run: { status: "fail", commit: "x" } };
    const waived = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C2", state: "fail", who: "agent" }, rvFailed] }), checks: [cFail], review: { ...review, state: "waived", text: "换模型审核免了" } });
    expect(waived.blocker!.text).not.toContain("审核没审成");
    expect(wait0(waived)).toEqual([]);
    // 流水线在跑、C1 自动检查在跑、C2 缺人工证据：看板「等你」和「能信吗」的检查那一件都列 C2
    const c1run = { code: "C1", name: "单测", when: "pre_merge", state: "missing", head_run: { status: "running", commit: "abc1234ff" } };
    const c2man = { code: "C2", name: "截图", when: "pre_merge", state: "missing", head_run: { status: "none", commit: "abc1234ff" } };
    const runningC2 = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "running", who: "gix" }, { kind: "check", ref: "C1", state: "missing", who: "agent" }, { kind: "check", ref: "C2", state: "missing", who: "human" }] }), checks: [c1run, c2man], checksSummary: { passed: 0, total: 2 } });
    expect(runningC2.blocker!.text).toContain("要你看过并勾选：C2");
    expect(wait0(runningC2)).toHaveLength(1);
    expect(runningC2.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ human: true, who: expect.stringContaining("C2 要你看过并勾选") });
    // 流水线取不到、C2 是等 CI 的单测（门判归 GIX）、C1 缺人工证据：C2 写在等 GIX，C1 照样进「等你」
    const c2ci = { code: "C2", name: "CI 单测", when: "pre_merge", state: "missing", head_run: { status: "none", commit: "abc1234ff" } };
    const gixC2 = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "unknown", reason: "取不到流水线", who: "gix" }, { kind: "check", ref: "C2", state: "missing", who: "gix" }, humanC1] }), checks: [c1, c2ci], checksSummary: { passed: 0, total: 2 } });
    // 放行门「能信吗」的检查那一件也照抄门判：C2 在等 GIX、C1 要你勾
    expect(gixC2.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ who: "C2 在等 GIX 取到结果；C1 要你看过并勾选", human: true });
    // 再加一个这一版正在跑的本地检查 C3：检查卡把运行提示和归属分开说，C2、C1 都在
    const c3run = { code: "C3", name: "本地单测", when: "pre_merge", state: "missing", head_run: { status: "running", commit: "abc1234ff" } };
    const withRun = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "unknown", reason: "取不到流水线", who: "gix" }, { kind: "check", ref: "C2", state: "missing", who: "gix" }, humanC1, { kind: "check", ref: "C3", state: "missing", who: "agent" }] }), checks: [c1, c2ci, c3run], checksSummary: { passed: 0, total: 3 } });
    expect(wait0(withRun)).toHaveLength(1);
    expect(withRun.blocker!.text).toContain("C2「CI 单测」没结果，在等 GIX 取到结果");
    expect(withRun.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ who: "GIX 在跑自动的；C2 在等 GIX 取到结果；C1 要你看过并勾选", human: true });
    // 流水线 lint 失败（归智能体）+ 唯一检查 C2 归 GIX：挡门那件按流水线说，首屏先说流水线没过
    const lintGix = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "lint 作业失败", who: "agent" }, { kind: "check", ref: "C2", state: "env_error", who: "gix" }] }), checks: [c2ci], checksSummary: { passed: 0, total: 1 } });
    // 融合 W1 收尾 G-1：C2 是环境异常（不是缺证据），单独说「环境异常（GIX 那边的事）」，不再说「没结果，在等 GIX 取到结果」
    expect(lintGix.blocker).toMatchObject({ kind: "pipeline", who: "agent", text: "流水线没通过：lint 作业失败；C2 环境异常（GIX 那边的事）" });
    expect(lintGix.headline).toContain("流水线没通过：lint 作业失败");
    // 流水线 lint 失败 + 唯一没过的本地检查正在跑：首屏照样先说 lint 失败，不只说检查在跑
    const lintRun = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "lint 作业失败", who: "agent" }, { kind: "check", ref: "C3", state: "missing", who: "agent" }] }), checks: [c3run], checksSummary: { passed: 0, total: 1 } });
    expect(lintRun.blocker).toMatchObject({ kind: "pipeline", who: "agent" });
    expect(lintRun.blocker!.text).toMatch(/^流水线没通过：lint 作业失败；这一版 .* 的检查还在跑$/);
    expect(lintRun.headline).toContain("lint 作业失败");
    // 再加 C1 缺人工证据：C3 在三处都说「GIX 在跑」，不说成智能体在补跑；lint 失败原因和 C1 待勾选都在
    const lintRunC1 = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "pipeline", state: "failed", reason: "lint 作业失败", who: "agent" }, { kind: "check", ref: "C3", state: "missing", who: "agent" }, humanC1] }), checks: [c3run, c1], checksSummary: { passed: 0, total: 2 } });
    expect(lintRunC1.blocker!.text).toBe("流水线没通过：lint 作业失败；C3「本地单测」 GIX 在跑；另外要你看过并勾选：C1");
    expect(lintRunC1.blocker!.text).not.toContain("在补跑");
    expect(wait0(lintRunC1)[0]!.sub).toContain("C3「本地单测」 GIX 在跑");
    expect(lintRunC1.trust.issues.find((x) => x.kind === "checks")!.who).toContain("GIX 在跑");
    // 只有 C2（归 GIX）挡门：首屏说在等 GIX，不说智能体在处理
    const gixOnly = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C2", state: "missing", who: "gix" }] }), checks: [c2ci], checksSummary: { passed: 0, total: 1 } });
    expect(gixOnly.blocker).toMatchObject({ who: "gix", text: "C2「CI 单测」没结果，在等 GIX 取到结果" });
    expect(gixOnly.headline).toContain("检查在等 GIX 取到结果");
    expect(gixOnly.trust.issues.find((x) => x.kind === "checks")).toMatchObject({ who: "C2 在等 GIX 取到结果，你现在不用做什么" });
    expect(gixC2.blocker!.text).toBe("流水线没通过：取不到流水线；C2「CI 单测」没结果，在等 GIX 取到结果；另外要你看过并勾选：C1");
    expect(gixC2.blocker!.text).not.toContain("在补跑");
    expect(wait0(gixC2)).toHaveLength(1);
    // 换了头提交还没重判：旧流水线上要人点的手动作业不补进「等你」
    const moved = releaseStateOf({ ...base, gate: gate({ state: "stale", judged_head_sha: "old0000", head_sha: "new1111", missing: [{ kind: "pipeline", ref: "#11", state: "manual", reason: "手动作业 deploy 没点", who: "human" }] }), checks: [] });
    expect(moved.waiting).toBe(false);
    expect(wait0(moved)).toEqual([]);
  });

  it("审核摘要：都有结论 / 没结论 / 回归后不再写都有结论 / 免了", () => {
    expect(review.text).toBe("换模型审过 · 2 条都有结论");
    const reg = reviewSummaryOf({ rounds: 2, findings: [{ conclusion: "fixed" }], regressions: [{ check: "C7", name: "并发立项", passed_commit: "a", passed_at: null, head: "b", fail_evidence: null, fail_run: null, fixed: null }], lastRun: null });
    expect(reg.state).toBe("regressed");
    expect(reg.text).not.toContain("都有结论");
    expect(reg.text).toContain("C7「并发立项」在这一版回归");
    expect(reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: { status: "waived", waive_reason: "只改文档" } }).text).toBe("换模型审核免了（只改文档）");
  });
});

function rej(scope: "whole" | "part") {
  return { id: scope, scope, anchor: scope === "part" ? { kind: "deviation", ref: "d1", what: "立项卡指向已有任务时也并入" } : null, text: "先别做", reason: "other", consequence: scope === "part" ? "约 30 分钟" : null, at: "t", by: "human:x", finding: "open", withdrawn_at: null };
}

describe("偏离字段 brief_lint：缺项只提示", () => {
  it("缺会波及谁 / 最坏 / 兜底 / 打回代价 / 核实 → deviation 提示；写全了不提示；结果句不再按字数提示", () => {
    const thin = lintBrief({ outcome: "记线索前先查重".repeat(30), deviations: [{ what: "a", agreed: "b", actual: "c", why: "d", class: "substantive" }] });
    expect(thin.problems.map((p) => p.kind)).toEqual(["deviation"]);
    expect(thin.problems[0]!.text).toContain("会波及谁");
    expect(thin.problems[0]!.text).toContain("打回代价");
    expect(thin.problems[0]!.text).toContain("核实");
    const full = lintBrief({ outcome: "记线索前先查重", deviations: [{ what: "a", agreed: "b", actual: "c", why: "d", reach: "r", worst: "w", fallback: "f", back_cost: "bc", verify: { claim: "x", refs: ["check:C1"] }, class: "substantive" }] });
    expect(full.problems).toEqual([]);
  });
});

describe("放行门端到端：偏离只提示、打回某一处 / 整单打回、撤销、运行固化", () => {
  let env: TestEnv;
  const GL = "web/h5player";
  const head = "c".repeat(40);
  const S = "s91";
  const A = agent(S);
  const gl = () => env.deps.ports.gitlab;
  const tick = () => (env.clock.now = new Date(env.clock.now.getTime() + 60000));
  const judge = async () => {
    tick();
    return call(env, "gate_check", { project: "h5player", mr_iid: 910, auto_fetch: false });
  };
  const view = async () => (await call(env, "task_get", { task: "#91", detail: "full" }, HUMAN)).data;

  beforeAll(async () => {
    env = await createTestEnv("release_v17");
    await seedProject(env);
    seedIssue(env, 91, { title: "线索并入" });
    await call(env, "task_open", { task: "#91" });
    await call(env, "task_claim", { task: "#91", sessionId: S }, A);
    await call(env, "plan_submit", { task: "#91", phase: "start", intent: { statements: [{ part: "now", text: "立项会假成功", source: { kind: "issue", ref: "#91" } }, { part: "goal", text: "把线索到任务这条路上的断点补上", source: { kind: "issue", ref: "#91" } }, { part: "out", text: "不改立项流程", source: { kind: "issue", ref: "#91" } }], readiness: "ready", reason: "x" } }, A);
    await call(env, "checks_upsert", { task: "#91", checks: [{ name: "并入后范围更新", category: "manual", criteria: { text: "选已有任务后范围更新" } }] }, A);
    const html = minimalExplainHtml({ summary: "x" }).replace('<div class="wrap">', '<div class="wrap"><div data-anchor="merge-into">并入</div>');
    const p = await call(env, "plan_submit", {
      task: "#91", body: "正文", impact_paths: ["src/**"], outcome: "立项卡指向已有任务时线索会并进去",
      deviations: [{ what: "立项卡指向已有任务时也会并入", agreed: "不改立项流程", actual: "指向已有任务时线索并进那个任务", why: "不改仍报假成功",
        reach: "被选中的在做任务", worst: "并错任务", fallback: "没有自动兜底，只能移出", back_cost: "打回这处约 30 分钟，其余改动不受影响",
        verify: { claim: "选已有任务 → 线索并入 → 范围更新", commit: head.slice(0, 7), refs: ["check:C1"] }, anchor: "merge-into", covers: ["intent:out"] }],
      explain_html: html,
    }, A);
    expect(p.data.brief_lint).toEqual({ ok: true, problems: [] });
    gl().seedMr(GL, { iid: 910, sha: head, source_branch: "feat/91" });
    gl().seedMrChanges(GL, 910, ["src/a.ts"]);
    gl().seedPipeline(GL, { id: 9101, sha: head, ref: "feat/91", status: "success", web_url: "https://gitlab.fake/p/9101", created_at: "2026-11-18T00:00:00Z", source: "push" }, [
      { id: 910100, name: "unit", stage: "test", status: "success", pipeline_id: 9101, sha: head, web_url: "", finished_at: null },
    ]);
    await call(env, "round_report", { task: "#91", sessionId: S, done: "实现", mr_iid: 910, head_sha: head }, A);
  });
  afterAll(() => env.cleanup());

  it("门判时固化这次运行的验收集合；C1 这一版没结果 → 那次运行时就有这一项 → 「这次没跑到」", async () => {
    expect((await judge()).data.result).toBe("fail");
    const v = await view();
    expect(v.run_scopes).toEqual([expect.objectContaining({ commit: head, run: "流水线 #9101", via: "gate", checks: [expect.objectContaining({ code: "C1", how: "人工勾选" })] })]);
    const c1 = v.checks.agent.find((c: { code: string }) => c.code === "C1");
    expect(c1.head_run).toMatchObject({ status: "none", reason: "not_run", reason_text: "这次没跑到" });
    expect(v.release_state).toMatchObject({ k: "blocked", main: "不能合", blocker: { kind: "check" } });
    // gix#10018（L-51）：C1 是人工检查项（缺证据 who=human）——看板按缺项上的 who 说「要你看过并勾选」，不再说「智能体在补跑」
    expect(v.release_state.sub).toContain("要你看过并勾选：C1");
    expect(v.release_state.notes).toEqual(["有 1 处和约定不一样（没回开始门问你）", "其中 1 处这一版还没验证"]);
    // 已经发生的运行不能改写
    const up = await env.db.query("update check_run_scope set checks = '[]'::jsonb").catch((e: Error) => e);
    expect(String(up)).toContain("只插不改");
  });

  it("人工取证后门绿：可以合 · 有 1 处和约定不一样；偏离那处这一版验过", async () => {
    await call(env, "evidence_fetch", { project: "h5player", task: "#91", source: "manual", check: "C1", outcome: "pass", quote: "看过了", commit: head }, HUMAN);
    expect((await judge()).data.result).toBe("pass");
    const v = await view();
    expect(v.release_state).toMatchObject({ k: "ok", main: "可以合", can_merge: true, dev: true, sub: "有 1 处和约定不一样（没回开始门问你）", deviations: { n: 1, unverified: 0 } });
    const d1 = v.brief.attention.cards.find((c: { id: string }) => c.id === "d1");
    expect(d1).toMatchObject({ group: "dev", reach: "被选中的在做任务", back_cost: "打回这处约 30 分钟，其余改动不受影响", verified: { state: "verified" }, back: null });
    expect(v.start_contract).toMatchObject({ status: "unreviewed", from: "contract", goal_line: "把线索到任务这条路上的断点补上" });
    expect(v.start_contract.items.every((x: { origin: string }) => x.origin === "agent")).toBe(true);
    // 列表一行与放行门读同一份
    expect(v.release_state.line).toBe("可以合 · 有 1 处和约定不一样（没回开始门问你）");
  });

  it("打回那一处：写清后果，门变红；视图「不能合 · 等撤出」；撤销后门恢复、可以合", async () => {
    const r = await call(env, "review_reject", { task: "#91", text: "这处先别做", anchor: { kind: "deviation", ref: "d1" } }, HUMAN);
    expect(r.data).toMatchObject({ scope: "part", anchor: { ref: "d1", what: "立项卡指向已有任务时也会并入" }, consequence: "打回这处约 30 分钟，其余改动不受影响", regate: { result: "fail" } });
    let v = await view();
    expect(v.release_state).toMatchObject({ k: "back", main: "不能合", can_merge: false });
    expect(v.release_state.sub).toContain("撤出你打回的「立项卡指向已有任务时也会并入」");
    expect(v.brief.attention.cards[0].back).toMatchObject({ id: r.data.id, state: "open" });
    expect(v.state).toBe("in_review");
    const u = await call(env, "review_reject_undo", { task: "#91" }, HUMAN);
    expect(u.data).toMatchObject({ scope: "part", regate: { result: "pass" } });
    v = await view();
    expect(v.release_state.k).toBe("ok");
    expect(v.feedback.rejects[0]).toMatchObject({ scope: "part", withdrawn: { by: "human:qingkong" }, finding: { conclusion: "withdrawn" } });
    expect(v.process.timeline.filter((x: { kind: string }) => x.kind === "reject" || x.kind === "reject_withdraw").map((x: { kind: string }) => x.kind)).toEqual(["reject", "reject_withdraw"]);
    // 撤销过的不能再撤销；智能体不能撤销
    expect((await raw(env, "review_reject_undo", { task: "#91" }, HUMAN))).toMatchObject({ ok: false, code: "not_found" });
    expect((await raw(env, "review_reject_undo", { task: "#91" }, A)).ok).toBe(false);
  });

  it("锚点要对得上：没有的偏离卡号报 bad_input", async () => {
    expect(await raw(env, "review_reject", { task: "#91", text: "x", anchor: { kind: "deviation", ref: "d9" } }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("整单打回：本轮结束、任务回到执行中（不再算审阅中）；撤销后回到可以合", async () => {
    const r = await call(env, "review_reject", { task: "#91", reason: "direction", text: "立项卡这块单独立项" }, HUMAN);
    expect(r.data).toMatchObject({ scope: "whole", consequence: expect.stringContaining("本轮结束，任务回到执行中") });
    let v = await view();
    expect(v.release_state).toMatchObject({ k: "rejected", main: "已整单打回", human: { act: "reject_undo" } });
    expect(v.release_state.sub).toContain("「立项卡这块单独立项」");
    expect(v.state).toBe("open");
    await call(env, "review_reject_undo", { task: "#91", reject: r.data.id.slice(0, 8) }, HUMAN);
    v = await view();
    expect(v.release_state.k).toBe("ok");
    expect(v.state).toBe("in_review");
  });

  it("运行固化不被改写：之后新增的检查项在新运行里，旧运行仍是当时的范围；这一版缺新项写「那次运行时还没有这一项」", async () => {
    await call(env, "checks_upsert", { task: "#91", checks: [{ name: "旧线索补扫", category: "manual", criteria: { text: "补扫旧线索" } }] }, A);
    expect((await judge()).data.result).toBe("fail");
    const v = await view();
    expect(v.run_scopes).toHaveLength(2); // 流水线 #9101（门判）+ 人工取证那次
    expect(v.run_scopes[0].checks.map((c: { code: string }) => c.code)).toEqual(["C1"]);
    expect(v.run_scopes[0].later).toEqual([{ code: "C2", text: "那次运行时还没有这一项" }]);
    const c2 = v.checks.agent.find((c: { code: string }) => c.code === "C2");
    expect(c2.head_run).toMatchObject({ status: "none", reason: "not_in_run", reason_text: "那次运行时还没有这一项" });
    expect(v.release_state.blocker.text).toContain("要你看过并勾选：C2");
  });
});
