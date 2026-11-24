import { describe, expect, it } from "vitest";
import { lintDeviations } from "../../src/modules/plan/brief.ts";
import { adviceOf, releaseStateOf, reviewSummaryOf, trustStateOf, type GateLite } from "../../src/modules/task/release-state.ts";
import { deviationNudge } from "../../src/modules/task/release.ts";
import type { AttnCard } from "../../src/modules/task/release.ts";

/**
 * gix#10019 放行门首屏五块：一句结论（headline）、能信吗一行（trust）、偏离卡的建议（adviceOf）都由服务端算。
 * 首屏每个事实只说一次：结论句里不再带检查数和提交号；检查 / 审核有问题时细节在「要你判断的」那一件里说。
 */
const card = (o: Partial<AttnCard>): AttnCard => ({
  id: "d1", type: "agent", group: "dev", what: "x", agreed: "a", actual: "b", why: "c", impact: null,
  reach: null, worst: "并错任务", fallback: null, back_cost: null, verify: { claim: "x", refs: ["check:C1"] }, asked: null,
  anchor: null, gix: [], explained: true, ...o,
});
const gate = (o: Partial<GateLite> = {}): GateLite => ({ state: "pass", mr_iid: 1, head_sha: "abc1234ff", judged_head_sha: "abc1234ff", missing: [], ...o });
const done = reviewSummaryOf({ rounds: 0, runs: ["第 1 轮", "第 2 轮"], findings: [{ conclusion: "fixed" }, { conclusion: "fixed" }], regressions: [], lastRun: { status: "done", waive_reason: null } });
const ck = (o = {}) => ({ code: "C1", name: "并入", when: "pre_merge", state: "pass", head_run: { status: "pass", commit: "abc1234ff" }, ...o });
const base = { status: "open", mr: { iid: 1, state: "opened" }, gate: gate(), cards: [card({})], checks: [ck()], checksSummary: { passed: 1, total: 1 }, regressions: [], review: done, rejects: [], agent: "codex", now: "做完", title: "t" };

describe("一句结论 headline：能不能合、你现在要做什么", () => {
  it("可以合：数要你判断的几件；没有就写看懂后去合入；不带检查数和提交号", () => {
    const s = releaseStateOf(base);
    expect(s.headline).toBe("可以合 · 看下面 1 件要你判断的，再决定合入或打回");
    expect(s.headline).not.toMatch(/abc1234|1\/1/);
    expect(releaseStateOf({ ...base, cards: [] }).headline).toBe("可以合 · 和开始时定的一致，检查和审核都没问题，看懂后去合入");
    // 智能体自己定的也算一件（可推翻）
    expect(releaseStateOf({ ...base, cards: [card({ group: "decided" })] }).headline).toContain("1 件要你判断的");
  });
  it("已合入：你不用做什么（不再写「合入前检查 2/2，验的是 0295678 · 合入时有 1 处……」）；sub 和列表那一行不变", () => {
    const m = releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged" } });
    expect(m.headline).toBe("已合入 · 你不用做什么");
    expect(m.sub).toBe("合入前检查 1/1，验的是 abc1234 · 合入时有 1 处和约定不一样");
  });
  it("挡门的是检查：顶上只说谁在处理，细节在「要你判断的」那一件", () => {
    const f = releaseStateOf({ ...base, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C1" }] }), checks: [ck({ state: "fail", head_run: { status: "fail", commit: "abc1234ff" } })], checksSummary: { passed: 0, total: 1 } });
    expect(f.headline).toBe("不能合 · 检查还没全过，codex 在处理，你现在不用做什么");
    expect(f.headline).not.toContain("C1");
    expect(f.trust.issues).toEqual([{ kind: "checks", text: "C1「并入」没过", who: "codex 在修，你现在不用做什么", human: false }]);
    // 冲突等不是能信吗的事：结论句照写原因
    const c = releaseStateOf({ ...base, gate: gate({ state: "fail", merge_check: { state: "conflict", target_branch: "main", files: ["a"] }, missing: [{ kind: "merge", state: "conflict" }] }) });
    expect(c.headline).toBe("不能合 · 和 main 冲突 1 个文件，codex 在同步，你现在不用做什么");
  });
});

describe("能信吗 trust：全绿压成一行，有问题的各成一件", () => {
  it("全绿：一行，不写提交号", () => {
    const t = releaseStateOf(base).trust;
    expect(t).toEqual({ line: "1 项检查都过了；换模型审了 2 轮，2 条意见都处理了", ok: true, issues: [] });
    expect(releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged" } }).trust.line).toContain("合入前 1 项检查都过了");
  });
  it("没检查项、检查在跑、免审、没审、审核意见没结论：各成一件", () => {
    const fact = (o = {}) => ({ passed: 1, total: 1, tone: "ok", ...o });
    expect(trustStateOf({ merged: false, checks: [], checksFact: fact({ total: 0, passed: 0, tone: "idle" }), review: done, agent: "codex" }).issues[0]).toMatchObject({ kind: "checks", text: expect.stringContaining("没有合入前检查项") });
    expect(trustStateOf({ merged: false, checks: [], checksFact: fact({ tone: "warn" }), review: done, agent: "codex" }).issues[0]!.text).toBe("这一版的检查还在跑");
    const waived = reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: null, plan: { mode: "skip", by: "human", text: "免审", confirmed: true } });
    const w = trustStateOf({ merged: false, checks: [ck()], checksFact: fact(), review: waived, agent: "codex" });
    expect(w).toMatchObject({ ok: false, line: "1 项检查都过了" });
    expect(w.issues[0]).toMatchObject({ kind: "review", text: "这次没做换模型审核：你在开始门选了免审、自己把关" });
    const open = reviewSummaryOf({ rounds: 1, findings: [{ conclusion: "open" }], regressions: [], lastRun: { status: "done", waive_reason: null } });
    expect(trustStateOf({ merged: false, checks: [ck()], checksFact: fact(), review: open, agent: "codex" }).issues[0]).toMatchObject({ kind: "review", text: "换模型审核 1 条，1 条没结论" });
    const none = reviewSummaryOf({ rounds: 0, findings: [], regressions: [], lastRun: null });
    expect(trustStateOf({ merged: false, checks: [ck()], checksFact: fact(), review: none, agent: "codex" }).issues[0]!.text).toBe("这次没做换模型审核");
  });
});

describe("偏离卡的建议 adviceOf", () => {
  it("没解释 → 建议追问；验过 → 最坏能接受就合；没验 / 验没过 / 在跑；自己定的 → 可推翻；已合入不给", () => {
    expect(adviceOf(card({ explained: false, why: null }), { state: "none" }, false)).toBe("智能体没说为什么，建议追问：为什么改、会不会出事");
    expect(adviceOf(card({}), { state: "verified" }, false)).toContain("最坏情况能接受就合入");
    expect(adviceOf(card({ worst: null }), { state: "verified" }, false)).toContain("没写最坏会怎样");
    expect(adviceOf(card({}), { state: "unverified" }, false)).toBe("这一版没有验证记录，建议追问怎么证明没问题");
    expect(adviceOf(card({}), { state: "failed" }, false)).toBe("这一版验证没过，建议打回这处");
    expect(adviceOf(card({}), { state: "running" }, false)).toContain("还在跑");
    expect(adviceOf(card({ group: "decided" }), null, false)).toBe("知会：不同意就推翻这处");
    expect(adviceOf(card({ explained: false }), null, true)).toBeNull();
  });
});

describe("结构偏离卡的建议（融合 W2）", () => {
  const ref = (severity: "error" | "warning" | "info", mods: Array<[string, string]>) => ({
    code: "sketch.missing-relation", severity, message: "x", modules: mods.map(([id, name]) => ({ id, name })), relation: null, accepted: severity === "info" ? "认可" : null, evidence_id: null, check: "C1",
  });
  it("说清哪个模块偏了约定、有深链时指到页头、写明不拦合入；没解释的建议追问改回还是改约定", () => {
    const c = card({ explained: false, why: null, structure: [ref("warning", [["core.gate", "门的判定"], ["core.evidence", "证据"]]), ref("info", [["core.ui", "界面"]])] });
    const a = adviceOf(c, { state: "none" }, false, { archLink: true })!;
    expect(a).toBe("「门的判定」「证据」和约定的草图不一样，点页头「在架构台里看 ↗」能看图；这只是提示，不拦合入。智能体没说为什么，建议追问：要改回约定，还是回开始门改约定");
    // 没深链：不提页头；验证状态不左右结构卡的建议（偏离不拦合入）
    expect(adviceOf(c, { state: "failed" }, false)).not.toMatch(/架构台/);
    expect(adviceOf(card({ structure: [ref("error", [["a", "A"], ["b", "B"], ["c", "C"], ["d", "D"]])] }), { state: "none" }, false, { archLink: true })).toMatch(/^「A」「B」「C」 等 4 个模块和约定的草图不一样.*智能体说明了为什么，能接受就合入/);
    // 已合入、自己定的：照旧
    expect(adviceOf(c, null, true)).toBeNull();
    expect(adviceOf({ ...c, group: "decided" }, null, false)).toBe("知会：不同意就推翻这处");
  });
});

describe("审核 RV-bae1c855 第 1 轮意见", () => {
  const fact = (o = {}) => ({ passed: 1, total: 1, tone: "ok", ...o });
  it("第 2 条：判据改过、头提交上只有旧判据的通过 → 不算这一版验过，建议追问", () => {
    const s = releaseStateOf({ ...base, checks: [ck({ state: "missing", head_run: { status: "pass", commit: "abc1234ff" } })], checksSummary: { passed: 0, total: 1 }, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C1", who: "agent" }] }) });
    expect(s.deviations.unverified).toBe(1);
  });
  it("第 3 条：绕过合入门合入、检查没过 → 能信吗照实写，不说都过了", () => {
    const m = releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged" }, gate: gate({ state: "merged", judged_head_sha: null }), checks: [ck({ state: "fail", head_run: { status: "fail", commit: "x" } })], checksSummary: { passed: 0, total: 1 } });
    expect(m.trust.line).not.toContain("检查都过了");
    expect(m.trust.issues[0]).toMatchObject({ kind: "checks", text: expect.stringContaining("合入时检查只过了 0/1") });
  });
  it("第 4 条：前一轮审完、后一轮没审成要人定 → 以门的缺项为准成一件，不说审核没问题", () => {
    const s = releaseStateOf({ ...base, cards: [], gate: gate({ state: "fail", missing: [{ kind: "review_run", state: "failed", reason: "审核者起不来", who: "human" }] }) });
    expect(s.headline).toContain("要你处理");
    expect(s.trust.issues).toEqual([expect.objectContaining({ kind: "review", text: "换模型审核没审成：审核者起不来（之前审过 2 轮）", who: "要你定：修好环境重审，或决定这次不审" })]);
    expect(s.trust.line).not.toContain("换模型审了");
  });
  it("第 5 条：只差人工勾选 → 结论和那一件都写「要你看过并勾选」", () => {
    const s = releaseStateOf({ ...base, cards: [], checks: [ck({ code: "C2", name: "截图对照", state: "missing", head_run: null })], checksSummary: { passed: 0, total: 1 }, gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C2", who: "human" }] }) });
    expect(s.blocker).toMatchObject({ who: "human" });
    expect(s.headline).toBe("不能合 · 有检查要你看过并勾选，要你处理（见下面）");
    expect(s.trust.issues[0]).toMatchObject({ who: "要你看过并勾选" });
  });
  it("第 7 条：只写旧的「影响」不算写了最坏：建议追问；两个提醒都说", () => {
    expect(adviceOf(card({ worst: null, impact: "验证更全" }), { state: "verified" }, false)).toContain("没写最坏会怎样");
    expect(deviationNudge({ outcome: "x", deviations: [{ what: "x", agreed: "a", actual: "b", why: "c", impact: "验证更全", back_cost: "1 小时", verify: { claim: "x", refs: ["check:C1"] }, class: "substantive" }] }, [])).toContain("只写影响 impact 不算");
    expect(lintDeviations([{ what: "x", agreed: "a", actual: "b", why: "c", impact: "验证更全", back_cost: "1 小时", verify: { claim: "x", refs: ["check:C1"] }, class: "substantive" }]).map((p) => p.text).join("")).toContain("最坏怎样（worst；只写影响 impact 不算");
  });
  it("第 8 条：回归只算检查那一件，审核这边照常算审完", () => {
    const reg = { check: "C1", name: "并入", head: "b".repeat(40), passed_commit: "a".repeat(40), fixed: null } as never;
    const regressed = reviewSummaryOf({ rounds: 0, runs: ["第 1 轮"], findings: [{ conclusion: "fixed" }], regressions: [reg], lastRun: { status: "done", waive_reason: null } });
    const t = trustStateOf({ merged: false, checks: [ck({ state: "fail" })], checksFact: fact({ passed: 0, tone: "bad" }), review: regressed, agent: "codex ", regressions: [reg] });
    expect(t.issues.map((x) => x.kind)).toEqual(["checks"]);
    expect(t.line).toContain("换模型审了 1 轮");
  });
  it("第 10 条：旧的「先按建议做」待答发问也算一件，顶上不说看懂后去合入", () => {
    const s = releaseStateOf({ ...base, cards: [card({ id: "a1", type: "ask", group: "ask" })] });
    expect(s.headline).toBe("可以合 · 看下面 1 件要你判断的，再决定合入或打回");
  });
});

describe("审核 RV-4ef27485 第 2 轮意见", () => {
  it("第 1 条：更早头提交的门绿不算合入版本全过（绕过门合入后一个头提交）", () => {
    const m = releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged" }, gate: gate({ state: "merged", head_sha: "bbbbbbb11", judged_head_sha: "aaaaaaa11" }), checks: [ck({ state: "fail", head_run: { status: "fail", commit: "bbbbbbb11" } })], checksSummary: { passed: 0, total: 1 } });
    expect(m.trust.line).not.toContain("检查都过了");
    expect(m.trust.issues[0]!.text).toContain("合入时检查只过了 0/1");
    // 同一个头提交上的门绿照旧算
    const ok = releaseStateOf({ ...base, status: "merged", mr: { iid: 1, state: "merged" }, gate: gate({ state: "merged" }) });
    expect(ok.trust.line).toContain("合入前 1 项检查都过了");
  });
  it("第 2 条：有效判定通过、最近一次（未被门选中的）运行失败 → 仍算这一版验过", () => {
    const s = releaseStateOf({ ...base, checks: [ck({ state: "pass", head_run: { status: "fail", commit: "abc1234ff" } })] });
    expect(s.deviations.unverified).toBe(0);
  });
  it("第 3 条：自动检查没过和人工待勾选并存 → 同一件里分别交代，顶上说要你处理", () => {
    const s = releaseStateOf({ ...base, cards: [],
      checks: [ck({ state: "fail", head_run: { status: "fail", commit: "abc1234ff" } }), ck({ code: "C2", name: "截图对照", state: "missing", head_run: null })], checksSummary: { passed: 0, total: 2 },
      gate: gate({ state: "fail", missing: [{ kind: "check", ref: "C1", who: "agent" }, { kind: "check", ref: "C2", who: "human" }] }) });
    expect(s.trust.issues[0]).toMatchObject({ text: "C1「并入」没过、C2「截图对照」要你看过并勾选", who: "codex 在修没过的；C2 要你看过并勾选", human: true });
    expect(s.headline).toContain("要你处理");
  });
  it("第 5 条：回归并进那一项的说法，只说一次", () => {
    const reg = { check: "C1", name: "并入", head: "b".repeat(40), passed_commit: "a".repeat(40), fixed: null } as never;
    const t = trustStateOf({ merged: false, checks: [ck({ state: "fail" })], checksFact: { passed: 0, total: 1, tone: "bad" }, review: done, agent: "codex ", regressions: [reg] });
    expect(t.issues[0]!.text).toBe("C1「并入」回归了（之前的版本过了，这一版没过）");
  });
});
