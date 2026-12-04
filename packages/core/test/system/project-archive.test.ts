import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";
import { reconcileAll } from "../../src/modules/reconcile/service.ts";
import type { Actor } from "../../src/domain/actor.ts";

/**
 * 项目归档（PA-D1）：只打标记不删数据。列表、默认项目推断、对账跳过归档项目；
 * 读不限、写一律拒绝（入口早拒绝 + runWrite 兜底），恢复后照常。
 */

const OLD = "old-proj";
const GLP = "web/old-proj";
const KEEP = "keep-proj";
const HEAD = sha("c3");
let env: TestEnv;
const gl = () => env.deps.ports.gitlab;

const count = async (sql: string) => Number((await env.db.query(`select count(*)::int as n from ${sql}`)).rows[0].n);
const snapshot = async () => ({ tasks: await count("task"), cards: await count("card"), leads: await count("lead"), rounds: await count("round"), events: await count("event"), mrs: await count("task_mr") });
const projectEvents = async () => (await env.db.query<{ action: string; payload: Record<string, unknown> }>("select action, payload from event where action like 'project.%' order by id")).rows;

beforeAll(async () => {
  env = await createTestEnv("project_archive");
  await seedProject(env, KEEP);
  await seedProject(env, OLD);
  // 归档前给它一条任务、一张待答的发问卡、一个登记过的合入请求、一条线索
  seedIssue(env, 104, { path: GLP });
  const A = agent("s-old");
  await call(env, "task_claim", { task: `${OLD}#104`, sessionId: "s-old" }, A);
  await call(env, "ask_human", { task: `${OLD}#104`, sessionId: "s-old", question: "事件名用哪个？", why_human: "对外接口命名", mode: "proceeding", options: [{ id: "a", label: "timeshift" }], suggestion: { option: "a", reason: "和现有命名一致" } }, A);
  gl().seedMr(GLP, { iid: 307, sha: HEAD });
  gl().seedMrChanges(GLP, 307, ["src/a.ts"]);
  await call(env, "round_report", { task: `${OLD}#104`, sessionId: "s-old", done: "实现", mr_iid: 307, head_sha: HEAD }, A);
  await call(env, "checks_upsert", { task: `${OLD}#104`, checks: [{ name: "人工看事件日志", category: "manual", criteria: { text: "进出各一条" } }] }, A);
  await call(env, "lead_record", { project: OLD, kind: "requirement", text: "倍速菜单加 0.75 倍", source_type: "conversation", new: true }, HUMAN);
});

afterAll(() => env.cleanup());

describe("归档：只打标记", () => {
  it("project_archive：记时间、记谁、记事件和原因；智能体不能调；重复归档什么都不动", async () => {
    const denied = await raw(env, "project_archive", { project: OLD }, agent("s1"));
    expect(denied).toMatchObject({ ok: false, code: "forbidden" });

    const r = await call(env, "project_archive", { project: OLD, reason: "不再用 GitLab，项目迁走了" }, HUMAN);
    expect(r.data).toMatchObject({ key: OLD, archived_by: "human:qingkong" });
    expect(r.data.archived_at).toBeTruthy();
    expect(r.next.text).toContain("历史照常查");

    const again = await call(env, "project_archive", { project: OLD }, HUMAN);
    expect(again.data.archived_at).toBe(r.data.archived_at);
    expect(again.next.text).toContain("本来就是归档状态");
    expect((await projectEvents()).map((e) => e.action)).toEqual(["project.upsert", "project.upsert", "project.archive", "project.archive_reason"]);
    expect((await projectEvents()).at(-1)!.payload).toMatchObject({ key: OLD, reason: "不再用 GitLab，项目迁走了" });
  });

  it("project_list 默认不含归档项目；include_archived 才列，带 archived_at", async () => {
    const d = (await call(env, "project_list", {})).data;
    expect(d.projects.map((p: { key: string }) => p.key)).toEqual([KEEP]);
    expect(d.archived).toBe(0);
    const all = (await call(env, "project_list", { include_archived: true })).data;
    expect(all.projects.map((p: { key: string }) => p.key)).toEqual([KEEP, OLD]);
    expect(all.count).toBe(2);
    expect(all.archived).toBe(1);
    expect(all.projects[0].archived_at).toBeNull();
    expect(all.projects[1].archived_at).toBeTruthy();
  });

  it("没归档的项目 archive：找不到的项目 not_found", async () => {
    const e = await raw(env, "project_archive", { project: "nope" }, HUMAN);
    expect(e).toMatchObject({ ok: false, code: "not_found" });
    if (!e.ok) expect(e.hint).toContain("gix3 project list");
  });
});

describe("归档项目：读不限", () => {
  it("按项目名查任务、卡、线索照常", async () => {
    const t = await call(env, "task_list", { project: OLD, include_closed: true });
    expect(t.data.tasks.map((x: { code: string }) => x.code)).toEqual(["#104"]);
    const one = await call(env, "task_get", { project: OLD, task: "#104", detail: "full" });
    expect(one.data).toMatchObject({ project: OLD, code: "#104" });
    const c = await call(env, "card_list", { project: OLD });
    expect(c.data.cards).toHaveLength(1);
    const l = await call(env, "lead_list", { project: OLD });
    expect(l.data.leads).toHaveLength(1);
  });
});

describe("归档项目：写一律拒绝，什么都不落库", () => {
  it("领取、开任务、汇报、录线索、拍板、门判、重新登记", async () => {
    const before = await snapshot();
    const A = agent("s-old");
    seedIssue(env, 105, { path: GLP });
    const cases: Array<[string, unknown, Actor]> = [
      ["task_claim", { task: `${OLD}#104`, sessionId: "s-old" }, A],
      ["task_claim", { task: `${OLD}#105`, sessionId: "s-new" }, agent("s-new")],
      ["task_open", { project: OLD, task: "#105" }, A],
      ["round_report", { task: `${OLD}#104`, sessionId: "s-old", done: "x" }, A],
      ["lead_record", { project: OLD, kind: "requirement", text: "新线索", source_type: "conversation", new: true }, HUMAN],
      ["card_decide", { project: OLD, card: "K-1", decision: "confirm", answers: { q: "a" }, via: "ui" }, HUMAN],
      ["gate_check", { project: OLD, mr_iid: 307 }, HUMAN],
      ["project_register", { key: OLD, gitlab_path: "web/elsewhere" }, HUMAN],
      ["mr_open", { project: OLD, task: `${OLD}#104`, source_branch: "x" }, A],
    ];
    for (const [tool, input, who] of cases) {
      const e = await raw(env, tool, input, who);
      expect(e, `${tool} 应被拒`).toMatchObject({ ok: false, code: "project_archived", class: "unsupported" });
      if (!e.ok) expect(e.hint, tool).toContain(`gix3 project unarchive ${OLD}`);
    }
    expect(await snapshot()).toEqual(before);
    // 门判在写 pending 之前就拒绝了：托管端上什么都没写
    expect(gl().calls.filter((c) => c.method === "setCommitStatus")).toHaveLength(0);
    expect(gl().statusesOf(GLP, HEAD)).toHaveLength(0);
    expect(gl().issueNotesOf(GLP, 105)).toHaveLength(0);
  });

  it("入口没判归档的写（如手工取证）：到 runWrite 才被兜底拦住，同样什么都不落库", async () => {
    const before = await snapshot();
    // evidence_fetch 的入口不判归档：证据照常校验，直到写事务收尾时兜底拒绝
    const e = await raw(env, "evidence_fetch", { project: OLD, task: "#104", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    expect(e).toMatchObject({ ok: false, code: "project_archived", class: "unsupported" });
    if (!e.ok) expect(e.message).toContain("这次写");
    expect(await snapshot()).toEqual(before);
    expect(await count("evidence")).toBe(0);
  });

  it("先动托管端 / 本机仓库、后记账的入口：在建 issue、动仓库之前就拒绝", async () => {
    const before = await snapshot();
    // 不出卡直接建任务的立项：以前会先在托管端建 issue、到写事务末尾才被兜底拒绝，留下没有任务的 issue
    gl().calls.length = 0;
    const draft = await raw(env, "intake_draft", { project: OLD, ...intakeBase, kind: "requirement", title: "归档后立项", leads: ["L-1"], decided_reason: "人已明说就做" }, HUMAN);
    expect(draft).toMatchObject({ ok: false, code: "project_archived", class: "unsupported" });
    expect(gl().calls.filter((c) => c.method === "createIssue")).toHaveLength(0);
    // 本机合入：先改 git 再记账，必须在动仓库之前拒绝（这里不需要真的合入请求，拿到项目就判）
    await call(env, "project_register", { key: "arch-local", gitlab_path: "web/arch-local", forge: "local", local_repo_path: "/nonexistent/arch-local" }, HUMAN);
    await call(env, "project_archive", { project: "arch-local" }, HUMAN);
    const merge = await raw(env, "mr_merge", { project: "arch-local", mr_iid: 1 }, HUMAN);
    expect(merge).toMatchObject({ ok: false, code: "project_archived", class: "unsupported" });
    if (!merge.ok) expect(merge.hint).toContain("gix3 project unarchive arch-local");
  });
});

describe("归档时在途的立项卡：人确认时不去托管端建 issue", () => {
  it("出卡 → 归档 → 确认：拒绝，issue 没建、线索和卡原样还在；恢复后确认照常建", async () => {
    const P = "pend-proj";
    await seedProject(env, P);
    const l = await call(env, "lead_record", { project: P, kind: "requirement", text: "归档前立的项", source_type: "conversation", new: true }, HUMAN);
    const d = await call(env, "intake_draft", { project: P, ...intakeBase, kind: "requirement", title: "归档前立的项", leads: [l.data.code] }, HUMAN);
    const card = d.data.card as string;
    await call(env, "project_archive", { project: P }, HUMAN);
    const before = await snapshot();
    gl().calls.length = 0;
    const e = await raw(env, "card_decide", { project: P, card, decision: "confirm", answers: {}, via: "ui" }, HUMAN);
    expect(e).toMatchObject({ ok: false, code: "project_archived", class: "unsupported" });
    expect(gl().calls.filter((c) => c.method === "createIssue")).toHaveLength(0);
    expect(await snapshot()).toEqual(before);
    expect((await call(env, "card_list", { project: P })).data.cards).toHaveLength(1);
    expect((await call(env, "lead_list", { project: P })).data.leads).toHaveLength(1);
    // 恢复后同一张卡能确认，issue 这时才建
    await call(env, "project_unarchive", { project: P }, HUMAN);
    const full = (await call(env, "card_get", { project: P, card }, HUMAN)).data;
    const answers = Object.fromEntries(((full.questions ?? []) as Array<{ id: string; options: Array<{ id: string }> }>).map((q) => [q.id, q.options[0]!.id]));
    const ok = await raw(env, "card_decide", { project: P, card, decision: "confirm", answers, via: "ui" }, HUMAN);
    expect(ok.ok).toBe(true);
    expect(gl().calls.filter((c) => c.method === "createIssue")).toHaveLength(1);
    expect((await call(env, "task_list", { project: P })).data.tasks).toHaveLength(1);
    // 收尾再归档：后面的用例假设没归档的只有 KEEP
    await call(env, "project_archive", { project: P }, HUMAN);
  });
});

describe("归档项目：从流程里移出", () => {
  it("不给项目名时的默认推断只数没归档的", async () => {
    // 现在 KEEP 是唯一没归档的：不给 project 也用得上
    const r = await raw(env, "task_list", {}, HUMAN);
    expect(r.ok).toBe(true);
    // 再登记一个没归档的就不止一个了
    await seedProject(env, "third-proj");
    const two = await raw(env, "task_list", {}, HUMAN);
    expect(two).toMatchObject({ ok: false, code: "bad_input" });
    // 把它也归档，又只剩 KEEP
    await call(env, "project_archive", { project: "third-proj" }, HUMAN);
    expect((await raw(env, "task_list", {}, HUMAN)).ok).toBe(true);
  });

  it("定时对账跳过归档项目（不去问它的合入请求）", async () => {
    gl().calls.length = 0;
    const out = await reconcileAll(env.deps, {});
    expect(out.map((p) => p.project)).toEqual([KEEP]);
    expect(gl().calls.some((c) => c.args[0] === GLP)).toBe(false);
    // 指名要它对账：查不到（已归档），不报错也不动它
    expect(await reconcileAll(env.deps, {}, { project: OLD })).toEqual([]);
  });

  it("「等你」里不再有归档项目的卡和任务：不带 project 时跳过它；指名要也只回空的", async () => {
    const all = (await call(env, "waiting_list", {}, HUMAN)).data as { total: number; groups: Array<{ items: Array<{ project: string; card?: string; task?: string }> }> };
    const items = all.groups.flatMap((g) => g.items);
    expect(items.some((x) => x.project === OLD)).toBe(false);
    expect(items.some((x) => x.card === "K-1")).toBe(false);
    // 卡本身还在，按项目名查得到（读不限）
    expect((await call(env, "card_list", { project: OLD })).data.cards).toHaveLength(1);
    const one = await call(env, "waiting_list", { project: OLD }, HUMAN);
    expect(one.data.total).toBe(0);
    expect(one.next.text).toContain("已归档");
  });
});

describe("恢复归档", () => {
  it("project_unarchive：标记清掉，回到列表；原来在的任务、卡、线索原样还在，又能领了", async () => {
    const r = await call(env, "project_unarchive", { project: OLD }, HUMAN);
    expect(r.data.archived_at).toBeNull();
    expect(r.data.archived_by).toBeNull();
    expect((await call(env, "project_list", {})).data.projects.map((p: { key: string }) => p.key)).toEqual([KEEP, OLD]);
    expect((await call(env, "task_list", { project: OLD })).data.tasks).toHaveLength(1);
    expect((await call(env, "card_list", { project: OLD })).data.cards).toHaveLength(1);
    const again = await call(env, "task_claim", { task: `${OLD}#104`, sessionId: "s-old" }, agent("s-old"));
    expect(again.data.created).toBe(false);
    expect((await projectEvents()).at(-1)!.action).toBe("project.unarchive");
    // 没归档的项目 unarchive：什么都不动、不记事件
    const noop = await call(env, "project_unarchive", { project: KEEP }, HUMAN);
    expect(noop.next.text).toContain("没有归档");
    expect((await projectEvents()).at(-1)!.action).toBe("project.unarchive");
  });
});
