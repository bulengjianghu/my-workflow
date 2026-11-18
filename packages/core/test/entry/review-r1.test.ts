import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** gix#10011 交叉审核第 1 轮（Codex RV-efa4919b）六条意见的回归 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_review1");
  await seedProject(env);
  for (const [iid, title] of [[1001, "任务甲"], [1002, "任务乙"], [1003, "任务丙"], [1004, "任务丁"]] as const) {
    seedIssue(env, iid, { title });
    await call(env, "task_open", { project: "h5player", task: `#${iid}` }, HUMAN);
  }
});
afterAll(() => env.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "during_work", new: true }, agent("U"))).data.code as string;
const cardStatus = async (code: string) => (await env.db.query("select status from card where code = $1", [code])).rows[0].status as string;

describe("审核第 1 轮", () => {
  it("ba60fbc8 并发把同一线索并进两个任务：只有一个成功，去向一致", async () => {
    const l = await lead("并发并入用的线索一条");
    const [a, b] = await Promise.all([
      raw(env, "lead_merge", { leads: [l], task: "h5player#1001" }, agent("A")),
      raw(env, "lead_merge", { leads: [l], task: "h5player#1002" }, agent("B")),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const links = (await env.db.query("select t.issue_iid from task_lead tl join task t on t.id = tl.task_id join lead x on x.id = tl.lead_id where x.code = $1", [l])).rows;
    expect(links).toHaveLength(1);
    const into = (await env.db.query("select t.issue_iid from lead x join task t on t.id = x.merged_into where x.code = $1", [l])).rows[0].issue_iid;
    expect(into).toBe(links[0].issue_iid);
  });

  it("5580aeff 智能体在对话里按人的原话确认立项卡：建的任务不标智能体自建", async () => {
    const l = await lead("对话里确认立项的线索");
    const card = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "对话确认", leads: [l] }, agent("U"))).data.card;
    const done = await call(env, "card_decide", { card, decision: "confirm", via: "chat", humanQuote: "同意立项" }, agent("U"));
    const t = (await call(env, "task_list", { project: "h5player" }, HUMAN)).data.tasks.find((x: { ref: string }) => x.ref === done.data.task);
    expect(t.self_made).toBeNull();
    expect((await env.db.query("select created_via, created_by from task where id = $1", [done.data.effects.task_id])).rows[0]).toMatchObject({ created_via: "card", created_by: "agent:U" });
  });

  it("0f1a9989 出卡后把攒批候选并进来：带 card 重写还没拍板的卡", async () => {
    const a = await lead("攒批重写用的第一条");
    const b = await lead("攒批重写用的第二条");
    const k1 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "攒批", leads: [a] }, agent("U"))).data.card;
    const k2 = (await call(env, "intake_draft", { ...intakeBase, card: k1, kind: "requirement", title: "攒批", leads: [a, b] }, agent("U"))).data.card;
    expect(k2).not.toBe(k1);
    expect(await cardStatus(k1)).toBe("void");
    expect(await cardStatus(k2)).toBe("pending");
  });

  it("9ea07a47 线索在等人确认的立项卡里不能改；卡被打回后能改", async () => {
    const l = await lead("改结论冲突用的线索");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "改结论", leads: [l] }, agent("U"))).data.card;
    expect(await raw(env, "lead_amend", { lead: l, conclusion: "相反的结论" }, agent("U"))).toMatchObject({ ok: false, code: "lead_not_pending" });
    await call(env, "card_decide", { card: k, decision: "revise", reason: "再想想", via: "cli" }, HUMAN);
    expect((await call(env, "lead_amend", { lead: l, conclusion: "相反的结论" }, agent("U"))).data.conclusion).toBe("相反的结论");
  });

  it("b3a672a7 被打回的卡改成并入已有任务：旧卡作废，没并的线索能另立项", async () => {
    const a = await lead("改走并入的第一条");
    const b = await lead("改走并入的第二条");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "两条", leads: [a, b] }, agent("U"))).data.card;
    await call(env, "card_decide", { card: k, decision: "revise", reason: "第一条并进丙", via: "cli" }, HUMAN);
    const r = await call(env, "intake_draft", { ...intakeBase, card: k, kind: "requirement", title: "并进丙", leads: [a], issue: { mode: "link", main: 1003 } }, agent("U"));
    expect(r.data.merged_into.task).toBe("h5player#1003");
    expect(await cardStatus(k)).toBe("void");
    const k2 = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "第二条另立", leads: [b] }, agent("U"))).data.card;
    expect(k2).toMatch(/^K-\d+$/);
  });

  it("fbc14ae1 link 立项途中 issue 被别处建成任务：转并入，不静默漏并", async () => {
    seedIssue(env, 1010, { title: "竞争中的 issue" });
    const gl = env.deps.ports.gitlab as unknown as { getIssue: (p: string, iid: number) => Promise<unknown> };
    const orig = gl.getIssue.bind(gl);
    let once = true;
    gl.getIssue = async (p: string, iid: number) => {
      if (iid === 1010 && once) {
        once = false;
        await call(env, "task_open", { project: "h5player", task: "#1010" }, HUMAN); // 另一会话抢先建成任务
      }
      return orig(p, iid);
    };
    try {
      const l = await lead("竞争中要并入的线索");
      const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "竞争", leads: [l], issue: { mode: "link", main: 1010 } }, agent("U"));
      expect(r.data.merged_into?.task).toBe("h5player#1010");
      expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("merged");
    } finally {
      gl.getIssue = orig;
    }
  });
});
