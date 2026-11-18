import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/** gix#10011 C5：线索并入进行中的任务（L-28） */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_merge");
  await seedProject(env);
  seedIssue(env, 901, { title: "时移事件对外通知" });
  seedIssue(env, 902, { title: "倍速菜单" });
  seedIssue(env, 903, { title: "已放弃的事" });
  await call(env, "task_claim", { task: "h5player#901", sessionId: "worker" }, agent("worker"));
  await call(env, "task_open", { project: "h5player", task: "#902" }, HUMAN);
  await call(env, "task_open", { project: "h5player", task: "#903" }, HUMAN);
});
afterAll(() => env.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "during_work", new: true }, agent("other"))).data.code as string;

describe("并入在做的任务", () => {
  it("并入在做的任务：状态、范围、时间线、通知", async () => {
    const before = (await call(env, "updates", { sessionId: "worker" }, agent("worker"))).data.cursor;
    const l = await lead("退出时移也要发一条事件。另外顺便说说别的");
    const r = await call(env, "lead_merge", { leads: [l], task: "h5player#901" }, agent("other"));
    expect(r.data.added).toEqual([`退出时移也要发一条事件。（并入 ${l}）`]);
    expect(r.data.active_round).toMatchObject({ actor: "agent:worker" });
    const g = (await call(env, "lead_get", { lead: l }, HUMAN)).data;
    expect(g.status).toBe("merged");
    expect(g.status_label).toBe("已并入 h5player#901");
    const full = (await call(env, "task_get", { task: "h5player#901", detail: "full" }, HUMAN)).data;
    expect(full.archive.scope.do).toContain(`退出时移也要发一条事件。（并入 ${l}）`);
    expect(full.archive.leads.map((x: { code: string }) => x.code)).toContain(l);
    expect(full.process.timeline.find((x: { kind: string }) => x.kind === "scope_append").text).toContain(l);
    const up = (await call(env, "updates", { sessionId: "worker", since: before }, agent("worker"))).data.events;
    const ev = up.find((e: { action: string }) => e.action === "task.scope_append");
    expect(ev.text).toContain(l);
    // 任务包里看得到
    const pkg = (await call(env, "task_claim", { task: "h5player#901", sessionId: "worker" }, agent("worker"))).data.package;
    expect(pkg.leads.map((x: { code: string }) => x.code)).toContain(l);
    expect(pkg.task.scope.do).toContain(`退出时移也要发一条事件。（并入 ${l}）`);
  });

  it("intake_draft 指向已有任务按并入处理", async () => {
    const l = await lead("倍速菜单加 0.75 倍");
    const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "倍速 0.75", leads: [l], scope: { do: ["倍速菜单加 0.75 倍"], not: [] }, issue: { mode: "link", main: 902 } }, agent("other"));
    expect(r.data.merged_into).toEqual({ task: "h5player#902", added: ["倍速菜单加 0.75 倍"] });
    expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("merged");
    const t = (await env.db.query("select scope from task where issue_iid = 902")).rows[0];
    expect(t.scope.do).toContain("倍速菜单加 0.75 倍");
  });

  it("已关闭的任务不能并入", async () => {
    await call(env, "task_set_status", { task: "h5player#903", status: "dropped", reason: "不做了" }, HUMAN);
    const l = await lead("已放弃的事再补一点");
    expect(await raw(env, "lead_merge", { leads: [l], task: "h5player#903" }, agent("other"))).toMatchObject({ ok: false, code: "task_closed" });
    expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status).toBe("pending");
    // 在待定立项卡里的线索也不能并
    const l2 = await lead("倍速菜单加 1.25 倍按钮文案");
    await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "倍速 1.25", leads: [l2] }, agent("other"));
    expect(await raw(env, "lead_merge", { leads: [l2], task: "h5player#901" }, agent("other"))).toMatchObject({ ok: false, code: "lead_not_pending" });
  });
});
