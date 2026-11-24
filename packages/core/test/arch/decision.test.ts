import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { awaitArchExec } from "../../src/modules/arch/decision.ts";
import { call, raw, HUMAN, agent, seedProject } from "../w1/helpers.ts";

/**
 * 融合 W4 G10 说明书决定卡（契约 X6；55 号 §1）与 X11 记线索、A2 角标：
 * 架构台的决定请求进「等你」的「说明书」组；同一 request_id 只出一张卡；人决定「同意」后执行机落盘（提交说明带卡号）；
 * 不同意 / 议题不执行；执行失败卡上标「落盘失败」、卡不回「等你」；版本不支持报 unsupported_version。
 */

let env: TestEnv;
const ARCH = agent("arch-desk");

const req = (o: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: "arch.decision-request",
  request_id: "gix3:rule_change:5be0c1a9d2e4",
  type: "rule_change",
  project: "gix3",
  repo: "gix3",
  task: "gix3#10031",
  title: "允许「门的判定」读「证据」",
  situation: "这次要让放行门按证据直接算结论。现在的分层规定「核心」只能依赖「领域」和「端口」。",
  files: [{ path: "intent/strata.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n" }],
  effects: { newViolations: 0, resolvedViolations: 2, text: "改后现有代码少 2 处违规，环不变" },
  after: ["own"],
  wrong_cost: "改错了以后要把这两处依赖改回经端口，约半天",
  suggestion: { option: "agree", reason: "证据是只读的" },
  anchors: ["m:core.gate", "m:core.evidence"],
  deeplink: { path: "/p/gix3/t/gix3%2310031", query: "m=core.gate" },
  source: { arch_item: "owned.changed:intent/strata.yaml", at: "model/gix3/intent/strata.yaml" },
  ...o,
});

const waitingArch = async () => {
  const w = await call(env, "waiting_list", {}, HUMAN);
  return w.data.groups.find((g: { id: string }) => g.id === "arch");
};

beforeAll(async () => {
  env = await createTestEnv("arch_decision");
  await seedProject(env, "gix3");
  env.deps.config.archDesk = { url: "http://localhost:5720", projects: { gix3: "gix3" } };
});
afterAll(() => env.cleanup());

describe("G10 说明书决定卡", () => {
  let card = "";
  it("决定请求 → 出「说明书」卡（不挂任务）、回执照 X6 §6.4；进「等你」的「说明书」组", async () => {
    const r = await call(env, "arch_decision_request", req(), ARCH);
    expect(r.data).toMatchObject({ schemaVersion: 1, kind: "arch.decision-receipt", request_id: "gix3:rule_change:5be0c1a9d2e4", state: "waiting", duplicate: false });
    card = r.data.card;
    expect(card).toMatch(/^K-\d+$/);
    expect(r.data.url).toBe(`http://127.0.0.1:7331/ui/#/waiting/ar-${card}`);
    const g = await waitingArch();
    expect(g).toMatchObject({ label: "说明书", count: 1 });
    expect(g.items[0]).toMatchObject({ id: `ar-${card}`, kind: "arch", group: "arch", pill: "说明书 · 规矩改动审批", act: "去决定", task: null, arch: "gix3" });
    expect(g.items[0].sub).toContain("由 gix3#10031 引起 · 1 个人拥有的文件");
    // 组的次序：放行门 → 开始门 → 说明书 → 智能体自建 → 对话里
    const w = await call(env, "waiting_list", {}, HUMAN);
    expect(w.data.groups.map((x: { id: string }) => x.id)).toEqual(["release", "start", "arch", "self", "chat"]);
    expect(w.data.text).toContain("说明书 1");
    // 卡面：方向题格式（情境 → 选项的做法 / 会怎样 / 代价 / 怎么验 → 选错代价 → 建议不预选）
    const c = await call(env, "card_get", { card }, HUMAN);
    expect(c.data).toMatchObject({ type: "arch", type_label: "说明书", task: null, status: "pending" });
    const q = c.data.questions[0];
    expect(q.situation).toContain("分层规定");
    expect(q.options.map((o: { id: string }) => o.id)).toEqual(["agree", "disagree"]);
    for (const o of q.options) for (const k of ["label", "effect", "cons", "verify"]) expect(o[k]).toBeTruthy();
    expect(q.wrong_cost).toContain("约半天");
    expect(q.suggestion).toEqual({ option: "agree", reason: "证据是只读的" });
    expect(c.data.arch).toMatchObject({ type: "rule_change", type_label: "规矩改动审批", after: ["own"], task: "gix3#10031", project: "gix3" });
    expect(c.data.arch.files[0]).toMatchObject({ path: "intent/strata.yaml", change: "modified" });
    expect(c.data.arch.deeplink).toBe("http://localhost:5720/#/p/gix3/t/gix3%2310031?m=core.gate");
  });

  it("同一 request_id 再来：不新建，返回原来那张卡、duplicate: true", async () => {
    const r = await call(env, "arch_decision_request", req({ title: "改了标题也算同一个请求" }), ARCH);
    expect(r.data).toMatchObject({ card, duplicate: true, state: "waiting" });
    expect((await waitingArch()).count).toBe(1);
    // 并发两份同一个新键：只出一张卡
    const k = req({ request_id: "gix3:confirm_owned:concurrent0001", type: "confirm_owned", effects: undefined });
    const both = await Promise.all([call(env, "arch_decision_request", k, ARCH), call(env, "arch_decision_request", k, ARCH)]);
    expect(both[0].data.card).toBe(both[1].data.card);
    expect(both.map((x) => x.data.duplicate).sort()).toEqual([false, true]);
  });

  it("不支持的版本、类型不对、缺必填：报错并写明要什么", async () => {
    const v = await raw(env, "arch_decision_request", req({ request_id: "x:v2", schemaVersion: 2 }), ARCH);
    expect(v).toMatchObject({ ok: false, code: "unsupported_version" });
    expect((v as { message: string }).message).toContain("GIX 支持 1");
    expect(await raw(env, "arch_decision_request", req({ request_id: "x:t", type: "nope" }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "arch_decision_request", req({ request_id: "x:f", files: [] }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "arch_decision_request", req({ request_id: "x:e", effects: undefined }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "arch_decision_request", req({ request_id: "x:p", files: [{ path: "../etc/passwd", change: "modified" }] }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "arch_decision_request", req({ request_id: "x:r", repo: "nobody" }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    const issue = { request_id: "x:i", type: "arch_issue", after: [], files: undefined, effects: undefined };
    expect(await raw(env, "arch_decision_request", req({ ...issue, options: [{ id: "A", label: "a", effect: "e", cons: "c", verify: "v" }] }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    expect(await raw(env, "arch_decision_request", req({ ...issue, after: ["own"], options: [] }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    // 失败的请求没有留下卡
    expect((await waitingArch()).count).toBe(2);
  });

  it("人选「同意」：执行机在架构台仓库执行 after 里的命令、提交说明带 GIX-Card；GET 查到决定与落盘", async () => {
    const d = await call(env, "card_decide", { card, decision: "confirm", answers: { q: "agree" }, via: "ui", text: "同意，把门的判定挪到核心层" }, HUMAN);
    expect(d.next.text).toContain(`GIX-Card: ${card}`);
    await awaitArchExec();
    const ap = env.deps.ports.arch.applied;
    expect(ap).toHaveLength(1);
    expect(ap[0]).toMatchObject({ archProject: "gix3", after: ["own"], files: [{ path: "intent/strata.yaml", change: "modified" }] });
    expect(ap[0]!.message.split("\n")[0]).toBe("说明书：确认归属 · 允许「门的判定」读「证据」");
    expect(ap[0]!.message).toContain(`\nGIX-Card: ${card}\n`);
    expect(ap[0]!.message).toContain("GIX-Task: gix3#10031");
    const g = await call(env, "arch_decision_get", { request_id: "gix3:rule_change:5be0c1a9d2e4" }, ARCH);
    expect(g.data).toMatchObject({
      kind: "arch.decision-receipt", card, state: "decided", duplicate: false, exec_status: "done",
      decision: { option: "agree", label: "同意", words: "同意，把门的判定挪到核心层", by: "human:qingkong" },
      exec: { repo: "fake-arch-desk", branch: "fusion/main", commit: "f".repeat(40), exit: 0, mr: null, error: null },
    });
    expect(g.data.exec.commands).toEqual(["npm run arch -- own --project gix3"]);
    // 卡离开「等你」
    expect((await waitingArch()).items.map((x: { card: string }) => x.card)).not.toContain(card);
    expect((await call(env, "card_get", { card }, HUMAN)).data.arch.exec).toMatchObject({ ok: true, commit: "f".repeat(40) });
  });

  it("人选「不同意」：不执行命令，exec 为 null；议题（arch_issue）选哪个方向都不执行", async () => {
    const before = env.deps.ports.arch.applied.length;
    const r = await call(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:000000000002", type: "confirm_owned", effects: undefined }), ARCH);
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "disagree" }, via: "ui" }, HUMAN);
    const issue = await call(
      env, "arch_decision_request",
      req({
        request_id: "gix3:arch_issue:000000000003", type: "arch_issue", files: undefined, effects: undefined, after: undefined, suggestion: undefined,
        options: [
          { id: "A", label: "门直接读证据", effect: "核心多一条依赖", cons: "分层变宽", verify: "arch gate 没有新增违规" },
          { id: "B", label: "先不改，维持现状", effect: "门照旧经端口", cons: "多一层转发", verify: "看图：门 → 端口 → 证据" },
        ],
      }),
      ARCH,
    );
    const c = await call(env, "card_get", { card: issue.data.card }, HUMAN);
    expect(c.data.questions[0]).toMatchObject({ text: "允许「门的判定」读「证据」", wrong_cost: expect.any(String) });
    expect(c.data.questions[0].suggestion).toBeUndefined();
    // 智能体经对话代录要附人的原话
    expect(await raw(env, "card_decide", { card: issue.data.card, decision: "confirm", answers: { q: "A" }, via: "chat" }, agent("s1"))).toMatchObject({ ok: false, code: "need_human_quote" });
    await call(env, "card_decide", { card: issue.data.card, decision: "confirm", answers: { q: "A" }, via: "chat", humanQuote: "选 A" }, agent("s1"));
    await awaitArchExec();
    expect(env.deps.ports.arch.applied.length).toBe(before);
    const g1 = await call(env, "arch_decision_get", { request_id: "gix3:confirm_owned:000000000002" }, ARCH);
    expect(g1.data).toMatchObject({ state: "decided", exec: null, exec_status: "none", decision: { option: "disagree" } });
    const g2 = await call(env, "arch_decision_get", { request_id: "gix3:arch_issue:000000000003" }, ARCH);
    expect(g2.data).toMatchObject({ exec: null, exec_status: "none", decision: { option: "A", words: "选 A" } });
    // 只能选选项，不能驳回 / 先放着
    const r3 = await call(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:000000000004", type: "confirm_owned", effects: undefined }), ARCH);
    expect(await raw(env, "card_decide", { card: r3.data.card, decision: "reject", reason: "不要" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
  });

  it("执行失败：卡上标「落盘失败」、exec 带错误；卡还是已决定，但回「说明书」组等人点「再执行一次」（65 号 C-3）", async () => {
    env.deps.ports.arch.applyResult = (rq) => ({ commands: [`npm run arch -- own --project ${rq.archProject}`], steps: [], repo: "fake-arch-desk", branch: "fusion/main", commit: null, exit: null, files: [], error: { code: "outside", message: "卡外还有未确认的改动：rules.yaml" } });
    const r = await call(env, "arch_decision_request", req({ request_id: "gix3:rule_change:000000000005", after: ["own", "baseline"] }), ARCH);
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    expect(env.deps.ports.arch.applied.at(-1)!.after).toEqual(["own", "baseline"]);
    const g = await call(env, "arch_decision_get", { request_id: "gix3:rule_change:000000000005" }, ARCH);
    expect(g.data).toMatchObject({ state: "decided", exec_status: "failed", exec: { commit: null, error: { code: "outside" } } });
    const c = await call(env, "card_get", { card: r.data.card }, HUMAN);
    expect(c.data.status).toBe("confirmed");
    expect(c.data.arch.exec.failed).toBe("落盘失败：卡外还有未确认的改动：rules.yaml");
    expect(c.data.arch.exec).toMatchObject({ ok: false, code: "outside", retryable: true });
    const it0 = (await waitingArch()).items.find((x: { card: string }) => x.card === r.data.card);
    expect(it0).toMatchObject({ id: `ar-${r.data.card}`, kind: "arch", pill: "说明书 · 落盘失败", act: "再执行一次" });
    expect(it0.sub).toContain("卡外还有未确认的改动");
    const ev = await env.db.query("select payload from event where action = 'arch.decision_exec' order by id desc limit 1");
    expect(ev.rows[0].payload).toMatchObject({ card: r.data.card, ok: false });
  });

  it("57 号 C-1：after 含 review 要带 modules；只复核可以不带文件；同意后执行机带 modules 跑，提交说明写「描述复核」", async () => {
    expect(await raw(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:rv0", type: "confirm_owned", effects: undefined, files: undefined, after: ["review"] }), ARCH)).toMatchObject({ ok: false, code: "bad_input" });
    const r = await call(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:rv1", type: "confirm_owned", effects: undefined, files: undefined, after: ["review"], modules: ["core.gate", "core.cache"] }), ARCH);
    const c = await call(env, "card_get", { card: r.data.card }, HUMAN);
    expect(c.data.arch).toMatchObject({ after: ["review"], modules: ["core.gate", "core.cache"], files: [] });
    expect(c.data.questions[0].options[0].effect).toContain("把这些模块的描述记成已复核");
    // 联调 64 G-5：只复核的卡，问题问模块描述，不说「人拥有的文件」
    expect(c.data.questions[0].text).toBe("这些模块的描述改动，复核通过吗？");
    env.deps.ports.arch.applyResult = (rq) => ({ commands: [`npm run arch -- review --project ${rq.archProject}`], steps: [], repo: "fake-arch-desk", branch: "fusion/main", commit: "b".repeat(40), exit: 0, files: [], error: null });
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    const ap = env.deps.ports.arch.applied.at(-1)!;
    expect(ap).toMatchObject({ after: ["review"], modules: ["core.gate", "core.cache"], files: [] });
    expect(ap.message.split("\n")[0]).toBe("说明书：描述复核 · 允许「门的判定」读「证据」");
    expect(ap.message).toContain(`GIX-Card: ${r.data.card}`);
  });

  it("57 号 C-2：确认归属的文件没附 diff → 出卡时执行机在描述仓库里算 diff 存进卡；落盘时把那份交给执行机核对；算不出写原因", async () => {
    const before = env.deps.ports.arch.diffed.length;
    const r = await call(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:df1", type: "confirm_owned", effects: undefined, files: [{ path: "intent/strata.yaml", change: "modified" }, { path: "rules.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n" }] }), ARCH);
    expect(env.deps.ports.arch.diffed.slice(before)).toEqual([{ archProject: "gix3", files: [{ path: "intent/strata.yaml", change: "modified" }] }]);
    const c = await call(env, "card_get", { card: r.data.card }, HUMAN);
    expect(c.data.arch.files[0]).toMatchObject({ path: "intent/strata.yaml", diff: null, runner_diff: expect.stringContaining("+++ b/intent/strata.yaml"), runner_diff_error: null });
    expect(c.data.arch.files[1]).toMatchObject({ path: "rules.yaml", diff: "@@ -1 +1 @@\n-a\n+b\n" });
    expect(c.data.arch.files[1].runner_diff).toBeUndefined();
    env.deps.ports.arch.applyResult = () => ({ commands: [], steps: [], repo: "x", branch: "fusion/main", commit: null, exit: 0, files: [], error: null });
    await call(env, "card_decide", { card: r.data.card, decision: "confirm", answers: { q: "agree" }, via: "ui" }, HUMAN);
    await awaitArchExec();
    const ap = env.deps.ports.arch.applied.at(-1)!;
    expect(ap.files[0]).toEqual({ path: "intent/strata.yaml", change: "modified", shown_diff: c.data.arch.files[0].runner_diff });
    expect(ap.files[1]).toEqual({ path: "rules.yaml", change: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n" });
    // 算不出（没有 ARCH_DESK 等）：卡照出，写原因
    env.deps.ports.arch.diffResult = (rq) => ({ files: rq.files.map((f) => ({ path: f.path, diff: null, error: "执行机环境没有 ARCH_DESK" })), error: "执行机环境没有 ARCH_DESK" });
    const r2 = await call(env, "arch_decision_request", req({ request_id: "gix3:confirm_owned:df2", type: "confirm_owned", effects: undefined, files: [{ path: "intent/strata.yaml", change: "modified", diff: "" }] }), ARCH);
    const c2 = await call(env, "card_get", { card: r2.data.card }, HUMAN);
    expect(c2.data.arch.files[0]).toMatchObject({ runner_diff: null, runner_diff_error: "执行机环境没有 ARCH_DESK" });
    await call(env, "card_decide", { card: r2.data.card, decision: "confirm", answers: { q: "disagree" }, via: "ui" }, HUMAN);
  });

  it("查不存在的请求：not_found", async () => {
    expect(await raw(env, "arch_decision_get", { request_id: "nope" }, ARCH)).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("X11 架构台记线索 / A2 角标", () => {
  const lead = (o: Record<string, unknown> = {}) => ({
    schemaVersion: 1, kind: "arch.lead", request_id: "gix3:design:player-v2@3", type: "design", project: "gix3",
    title: "播放器拆成两层", text: "按设计 player-v2 第 3 版拆任务", source: { archProject: "gix3", ref: "abc123", anchors: ["m:core.gate"], design: "player-v2@3" }, ...o,
  });
  it("录成线索（来源 arch、不自动立项）；同一 request_id 只记一次；查得到去向", async () => {
    const r = await call(env, "arch_lead_record", lead(), ARCH);
    expect(r.data).toMatchObject({ schemaVersion: 1, kind: "arch.lead-receipt", request_id: "gix3:design:player-v2@3", duplicate: false });
    expect(r.data.lead).toMatch(/^L-\d+$/);
    // 联调 64 G-4：立项前指线索页上的这一条（「等你」里看不到线索）
    expect(r.data.url).toBe(`http://127.0.0.1:7331/ui/#/tasks/leads/${r.data.lead}`);
    const l = await call(env, "lead_get", { project: "gix3", lead: r.data.lead }, HUMAN);
    expect(l.data.lead ?? l.data).toMatchObject({ kind: "requirement", source_type: "arch", source_ref: "arch:gix3/design/player-v2@3@abc123", status: "pending", recorder: "agent:arch-desk" });
    const again = await call(env, "arch_lead_record", lead({ text: "又发一次" }), ARCH);
    expect(again.data).toMatchObject({ lead: r.data.lead, duplicate: true });
    const fix = await call(env, "arch_lead_record", lead({ request_id: "gix3:fix:check-1", type: "fix", source: { archProject: "gix3", check: "owned.changed:rules.yaml" } }), ARCH);
    expect((await env.db.query("select kind, source_ref from lead where code = $1", [fix.data.lead])).rows[0]).toEqual({ kind: "defect", source_ref: "arch:gix3/check/owned.changed:rules.yaml" });
    const s = await call(env, "arch_lead_get", { request_id: "gix3:design:player-v2@3" }, ARCH);
    expect(s.data).toMatchObject({ kind: "arch.lead-state", lead: r.data.lead, state: "pending" });
    expect(s.data.task).toBeUndefined();
    expect(s.data.url).toBe(`http://127.0.0.1:7331/ui/#/tasks/leads/${r.data.lead}`);
    // 57 号 C-3：立项后 url 给任务页
    const { seedIssue } = await import("../w1/helpers.ts");
    seedIssue(env, 77, { title: "播放器拆两层", path: "web/gix3" });
    await call(env, "task_open", { project: "gix3", task: "#77" });
    await env.db.query("update lead set status = 'merged', merged_into = (select t.id from task t join project p on p.id = t.project_id where p.key = 'gix3' and t.issue_iid = 77) where code = $1", [r.data.lead]);
    const s2 = await call(env, "arch_lead_get", { request_id: "gix3:design:player-v2@3" }, ARCH);
    expect(s2.data).toMatchObject({ state: "merged", task: "gix3#77" });
    expect(s2.data.url).toBe(s2.data.task_url);
    expect(s2.data.url).toContain("/ui/#/tasks/gix3-77");
    await env.db.query("update lead set status = 'pending', merged_into = null where code = $1", [r.data.lead]);
    expect(await raw(env, "arch_lead_record", lead({ request_id: "v9", schemaVersion: 9 }), ARCH)).toMatchObject({ ok: false, code: "unsupported_version" });
    expect(await raw(env, "arch_lead_get", { request_id: "nope" }, ARCH)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("角标 = 说明书组的卡 + 架构台记的、还没关的线索和任务", async () => {
    const p = await call(env, "arch_pending", { archProject: "gix3" }, ARCH);
    const cards = (await waitingArch()).count;
    expect(p.data).toMatchObject({ schemaVersion: 1, kind: "arch.pending", archProject: "gix3", breakdown: { cards, leads: 2, tasks: 0 }, url: "http://127.0.0.1:7331/ui/#/waiting?arch=gix3" });
    expect(p.data.count).toBe(cards + 2);
    expect((await call(env, "arch_pending", { archProject: "other" }, ARCH)).data.count).toBe(0);
  });
});
