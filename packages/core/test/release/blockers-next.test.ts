import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, seedIssue, seedProject } from "../w1/helpers.ts";
import { sha } from "../w2/seed.ts";

/**
 * gix#10026（审核 RV-9022a70e）：下一步「等谁」和放行门、看板读同一份挡门项清单——
 * 门判后人工项已判过 / 作废、门还没重判：放行门不再叫你勾，下一步也不再说等人。
 */

const GL = "web/media-platform";
const P = "media-platform";
let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("blockers_next");
  await seedProject(env, P);
});
afterAll(() => env.cleanup());

const gl = () => env.deps.ports.gitlab;
const tick = () => void (env.clock.now = new Date(env.clock.now.getTime() + 60000));

async function setup(iid: number, mrIid: number, head: string) {
  const S = `sess-${iid}`;
  seedIssue(env, iid, { title: `issue ${iid}`, path: GL });
  await call(env, "task_claim", { task: `${P}#${iid}`, sessionId: S }, agent(S));
  await call(env, "checks_upsert", { task: `${P}#${iid}`, checks: [{ name: "人工看截图", category: "manual", criteria: { text: "截图对" } }] }, agent(S));
  gl().seedMr(GL, { iid: mrIid, sha: head });
  gl().seedMrChanges(GL, mrIid, ["src/a.ts"]);
  gl().seedPipeline(
    GL,
    { id: iid, sha: head, ref: "feat", status: "success", web_url: "https://gitlab.fake/p/1", created_at: "2026-11-18T00:00:00Z", source: "merge_request_event" },
    [{ id: iid * 100, name: "unit", stage: "test", status: "success", pipeline_id: iid, sha: head, web_url: "", finished_at: null, allow_failure: false }],
  );
  await call(env, "round_report", { task: `${P}#${iid}`, sessionId: S, done: "实现", mr_iid: mrIid, head_sha: head }, agent(S));
  tick();
  return { S, task: `${P}#${iid}` };
}

const view = async (task: string) => (await call(env, "task_get", { project: P, task, detail: "full" })).data;
const nextOf = async (task: string) => (await call(env, "task_get", { project: P, task })).data.next;

describe("下一步和放行门同一份挡门项清单", () => {
  it("门判只缺人工 C1（归你）：放行门、看板、下一步都说等你", async () => {
    const head = sha("b1");
    const { task } = await setup(501, 801, head);
    const g = await call(env, "gate_check", { project: P, mr_iid: 801 });
    expect(g.data.missing).toEqual([expect.objectContaining({ kind: "check", ref: "C1", who: "human" })]);
    const v = await view(task);
    expect(v.release_state.blockers).toEqual([expect.objectContaining({ kind: "check", ref: "C1", who: "human" })]);
    expect(v.release_state.human.needed).toBe(true);
    expect(v.board.todo.filter((x: { group: string }) => x.group === "release")).toHaveLength(1);
    expect(await nextOf(task)).toMatchObject({ waiting_on: "human" });
  });

  it("人勾过 C1：放行门、看板、下一步都不再等你", async () => {
    const head = sha("b2");
    const { task } = await setup(502, 802, head);
    await call(env, "gate_check", { project: P, mr_iid: 802 });
    await call(env, "evidence_fetch", { project: P, task: "#502", source: "manual", check: "C1", outcome: "pass" }, HUMAN);
    const v = await view(task);
    expect(v.release_state.blockers.some((b: { who: string }) => b.who === "human")).toBe(false);
    expect(v.board.todo.filter((x: { group: string; kind: string; act: string }) => x.group === "release" && x.kind === "release" && x.act === "去处理")).toEqual([]);
    // 勾完 GIX 自动重判：门绿了就是等你合入，不再说要你勾 C1
    const n = await nextOf(task);
    expect(v.release_state.k).toBe("ok");
    expect(n.text).toContain("门已通过");
    expect(n.text).not.toContain("C1");
  });

  it("C1 之后作废了（门没重判）：放行门不再叫你勾，下一步也不等人", async () => {
    const head = sha("b3");
    const { S, task } = await setup(503, 803, head);
    await call(env, "gate_check", { project: P, mr_iid: 803 });
    await call(env, "checks_upsert", { task, remove: ["C1"] }, agent(S));
    const v = await view(task);
    expect(v.gate.missing).toEqual([expect.objectContaining({ ref: "C1", who: "human" })]); // 门判还是旧的
    expect(v.release_state.human.needed).toBe(false);
    expect(v.board.todo.filter((x: { group: string }) => x.group === "release")).toEqual([]);
    expect(await nextOf(task)).toMatchObject({ waiting_on: "agent" });
  });
});
