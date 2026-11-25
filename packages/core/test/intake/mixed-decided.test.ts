import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, seedProject } from "../w1/helpers.ts";

/** gix#10018（L-45）：一批线索里只要有一条没决定做，照样出立项卡（已决定的在卡上标出来）；全部已决定才不出卡直接建，
 *  草稿带的说明图存为这任务的任务图解（开工约定页能看到），不再悄悄丢掉 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("intake_mixed");
  await seedProject(env);
});
afterAll(() => env.cleanup());

const lead = (text: string, decided = false) =>
  call(env, "lead_record", { kind: "requirement", text, source_type: "conversation", new: true, ...(decided ? { decided: true, decided_quote: "就做" } : {}) }, agent("U")).then((r) => r.data.code as string);

const intent = {
  readiness: "ready", reason: "线索说得清楚",
  statements: [
    { part: "now", text: "现在没有这功能", source: { kind: "lead", ref: "L-1" } },
    { part: "goal", text: "有这功能", source: { kind: "lead", ref: "L-1" } },
    { part: "done", text: "C1：界面上看得到", source: { kind: "inferred" } },
  ],
};

describe("混批立项：已决定 × 没决定", () => {
  it("一条已决定、一条没决定：照样出立项卡；卡上 authorize.leads 里已决定那条标 decided", async () => {
    const a = await lead("已决定的那条", true);
    const b = await lead("没决定的那条");
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "混批", leads: [a, b], intent }, agent("U"))).data;
    expect(d.card).toMatch(/^K-\d+$/);
    expect(d.skipped_reason).toBeNull();
    expect(d.task).toBeNull();
    const row = (await env.db.query("select payload->'authorize'->'leads' as leads from card where code = $1", [d.card])).rows[0] as { leads: Array<{ code: string; decided: boolean }> };
    const marks = row.leads.map((l) => [l.code, l.decided]);
    expect(marks).toContainEqual([a, true]);
    expect(marks).toContainEqual([b, false]);
  });

  it("混批卡上「不做 / 先放着」只管没决定的线索：已决定做的留在待立项", async () => {
    for (const [decision, closed] of [["reject", "rejected"], ["shelve", "parked"]] as const) {
      const a = await lead(`已决定的那条 ${decision}`, true);
      const b = await lead(`没决定的那条 ${decision}`);
      const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `混批 ${decision}`, leads: [a, b], intent }, agent("U"))).data;
      await call(env, "card_decide", { card: d.card, decision, reason: "这期不做", via: "cli" }, HUMAN);
      const st = Object.fromEntries((await env.db.query("select code, status from lead where code = any($1)", [[a, b]])).rows.map((r: { code: string; status: string }) => [r.code, r.status]));
      expect(st, decision).toEqual({ [a]: "pending", [b]: closed });
    }
  });

  it("没有决定过的单条：照旧出卡", async () => {
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "单条没决定", leads: [await lead("普通线索")] }, agent("U"))).data;
    expect(d.card).toMatch(/^K-\d+$/);
  });

  it("全部已决定：不出卡直接建任务，带的说明图存为这任务的任务图解（开工约定页看得到）；explain_note 为空", async () => {
    const a = await lead("已决定 A", true);
    const b = await lead("已决定 B", true);
    const html = "<html><body><h1>任务说明图</h1><p>骨架</p></body></html>";
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "全决定带图", leads: [a, b], intent, explain_html: html }, agent("U"))).data;
    expect(d.card).toBeNull();
    expect(d.task).toMatch(/^h5player#\d+$/);
    expect(d.skipped_reason).toContain("已决定做");
    expect(d.start_version).toBe(1);
    expect(d.explain_note).toBeNull();
    // 图存进了第一版开始档案，开工约定页从它读 explain_url
    const t = (await call(env, "task_get", { task: d.task }, HUMAN)).data;
    expect(t.start_contract.explain_url).toBe(`${env.deps.config.publicUrl.replace(/\/$/, "")}/explain/h5player/${d.task.replace("h5player#", "")}/v1`);
    const row = (await env.db.query("select explain_path, explain_sha256 from plan_doc where task_id = (select id from task where code = $1) and version = 1", [d.task.replace("h5player#", "#")])).rows[0] as { explain_path: string; explain_sha256: string };
    expect(readFileSync(row.explain_path, "utf8")).toBe(html);
    expect(row.explain_sha256).toHaveLength(64);
  });

  it("全部已决定、不带图：照旧直接建，explain_note 为空；已有 issue 的 link 路径同样把图存进任务", async () => {
    const d0 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "全决定没图", leads: [await lead("已决定 C", true)], intent }, agent("U"))).data;
    expect(d0.card).toBeNull();
    expect(d0.explain_note).toBeNull();
    // link：线索其实已有 issue → 不出卡，图跟着任务走
    const l = await lead("有 issue 的线索", true);
    await env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 901, title: "已有 issue", labels: [] });
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "link 带图", leads: [l], intent, explain_html: "<html><body>link 图</body></html>", issue: { mode: "link", main: 901 } }, agent("U"))).data;
    expect(d.card).toBeNull();
    expect(d.task).toMatch(/^h5player#901$/);
    expect(d.explain_note).toBeNull();
    const t = (await call(env, "task_get", { task: d.task }, HUMAN)).data;
    expect(t.start_contract.explain_url).toContain("/v1");
  });

  it("并入已有任务（没建新任务）时带图：图没处放，explain_note 明说", async () => {
    // 先建一个任务占住 issue 902，再把线索立项指向它 → merged_into，没建新任务
    const l0 = await lead("占位", true);
    await env.deps.ports.gitlab.seedIssue("web/h5player", { iid: 902, title: "占位 issue", labels: [] });
    await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "占位", leads: [l0], issue: { mode: "link", main: 902 } }, agent("U"));
    const l1 = await lead("后来的", true);
    const d = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "并人", leads: [l1], explain_html: "<html><body>并人图</body></html>", issue: { mode: "link", main: 902 } }, agent("U"))).data;
    expect(d.merged_into).toMatchObject({ task: "h5player#902" });
    expect(d.explain_note).toContain("没存进任务");
  });
});
