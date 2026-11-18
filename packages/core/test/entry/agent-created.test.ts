import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** gix#10011 C4：智能体自建的任务标出来（K-20 q1 = visible，不硬拦），人能留着或不做 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_selfmade");
  await seedProject(env);
  seedIssue(env, 801, { title: "弱网下首帧更快" });
  seedIssue(env, 802, { title: "Safari 音量记忆", labels: ["bug"] });
});
afterAll(() => env.cleanup());

const row = async (ref: string) => (await call(env, "task_list", { project: "h5player" }, HUMAN)).data.tasks.find((t: { ref: string }) => t.ref === ref);

describe("智能体自建", () => {
  it("智能体领 issue 顺手建的任务标智能体自建", async () => {
    const r = await call(env, "task_claim", { task: "h5player#801", sessionId: "w1" }, agent("w1"));
    expect(r.data.created).toBe(true);
    expect(r.next.text).toContain("智能体自建");
    const t = await row("h5player#801");
    expect(t.self_made).toMatchObject({ by: "agent:w1", via: "claim", ack: null });
    const full = (await call(env, "task_get", { task: "h5player#801", detail: "full" }, HUMAN)).data;
    expect(full.self_made).toMatchObject({ via: "claim", ack: null });
    const sum = (await call(env, "task_get", { task: "h5player#801" }, agent("w1"))).data;
    expect(sum.self_made.via).toBe("claim");
  });

  it("人确认建的任务不标", async () => {
    const l = (await call(env, "lead_record", { kind: "requirement", text: "节目单加回看入口", source_type: "conversation" }, HUMAN)).data.code;
    const card = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "节目单回看入口", leads: [l] }, agent("U"))).data.card;
    const done = await call(env, "card_decide", { card, decision: "confirm", via: "cli" }, HUMAN);
    expect((await row(done.data.task)).self_made).toBeNull();
    await call(env, "task_open", { project: "h5player", task: "#802" }, HUMAN);
    expect((await row("h5player#802")).self_made).toBeNull();
  });

  it("人留着或不做", async () => {
    expect(await raw(env, "task_self_made_ack", { task: "h5player#801", decision: "keep" }, agent("w1"))).toMatchObject({ ok: false });
    await call(env, "task_self_made_ack", { task: "h5player#801", decision: "keep" }, HUMAN);
    const t = await row("h5player#801");
    expect(t.self_made.ack).toMatchObject({ by: "human:qingkong" });
    const full = (await call(env, "task_get", { task: "h5player#801", detail: "full" }, HUMAN)).data;
    expect(full.process.timeline.map((x: { kind: string }) => x.kind)).toContain("self_made_ack");

    seedIssue(env, 850, { title: "顺手发现的小问题" });
    await call(env, "task_open", { project: "h5player", task: "#850" }, agent("w2"));
    expect((await row("h5player#850")).self_made).toMatchObject({ via: "open", ack: null });
    expect(await raw(env, "task_self_made_ack", { task: "h5player#850", decision: "drop" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
    await call(env, "task_self_made_ack", { task: "h5player#850", decision: "drop", reason: "太小，录线索攒批" }, HUMAN);
    const st = (await env.db.query("select status, self_made_ack_by from task where issue_iid = 850")).rows[0];
    expect(st).toMatchObject({ status: "dropped", self_made_ack_by: "human:qingkong" });
    expect(await raw(env, "task_self_made_ack", { task: "h5player#802", decision: "keep" }, HUMAN)).toMatchObject({ ok: false, code: "bad_input" });
  });
});
