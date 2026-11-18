import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import type { Envelope } from "../../src/tools/result.ts";
import { agent, call, HUMAN, intakeBase, raw, seedProject } from "../w1/helpers.ts";

/** gix#10011 交叉审核第 4 轮（Codex RV-9357e3cc）：新建 issue 被抢建时落实已批准的任务结构、空线索立项、判重与 lead_mark_duplicate 不互等 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_review4");
  await seedProject(env);
});
afterAll(() => env.cleanup());

const lead = async (text: string) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "during_work", new: true }, agent("U"))).data.code as string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gl = () => env.deps.ports.gitlab as any;
const intent = { statements: [{ part: "goal", text: "做完的样子", source: { kind: "lead", ref: "L-1" } }], readiness: "ready", reason: "测试" };
/** 建 issue 之后、立项建任务之前，让智能体 X 抢先 task_open 同一 issue */
async function withRival<T>(fn: () => Promise<T>): Promise<T> {
  const orig = gl().createIssue.bind(gl());
  gl().createIssue = async (...a: unknown[]) => {
    const iss = await orig(...a);
    await call(env, "task_open", { project: "h5player", task: `#${iss.iid}` }, agent("X"));
    return iss;
  };
  try {
    return await fn();
  } finally {
    gl().createIssue = orig;
  }
}
const taskOf = async (ref: string) => (await env.db.query("select * from task where issue_iid = $1", [Number(ref.split("#")[1])])).rows[0];

describe("审核第 4 轮", () => {
  it("4ea502f0 确认立项卡时被抢建：排除范围、轻重缓急、开始档案都落上，按人确认归类（不进等你），建任务者身份保留", async () => {
    const l = await lead("抢建落实结构");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "defect", title: "落实结构", leads: [l], scope: { do: ["要做的"], not: ["不做的"] }, priority: { level: "low", reason: "不急" }, intent }, agent("U"))).data.card;
    const d = await withRival(() => call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN));
    const t = await taskOf(d.data.task);
    expect(t.scope).toMatchObject({ do: expect.arrayContaining(["要做的"]), not: ["不做的"] });
    expect([t.priority, t.priority_reason, t.created_by]).toEqual(["low", "不急", "agent:X"]);
    expect(t.self_made_ack_by).toBe(`card:${k}`);
    // 第 5 轮 3ef8094b：任务类型按卡（抢建时 task_open 判成需求），按人确认归类、不标智能体自建
    expect([t.kind, t.created_via]).toEqual(["defect", "card"]);
    const row = (await call(env, "task_list", { project: "h5player" }, HUMAN)).data.tasks.find((x: { ref: string }) => x.ref === d.data.task);
    expect(row.self_made).toBeNull();
    expect(d.data.effects.start_version).toBe(1);
  });

  it("d258a712 没有线索的立项（人明说就做 / 立项卡）被抢建：照样成功，不重复建 issue", async () => {
    const creates = () => (gl().calls as Array<{ op?: string; method?: string; name?: string }> | undefined)?.filter((c) => [c.op, c.method, c.name].includes("createIssue")).length ?? null;
    const before = creates();
    const r = await withRival(() => call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "无线索直接立项", leads: [], decided_reason: "就做", scope: { do: ["无线索要做的"], not: [] } }, agent("U")));
    expect(r.data.task).toMatch(/^h5player#\d+$/);
    expect(r.data.merged_into.task).toBe(r.data.task);
    expect((await taskOf(r.data.task)).scope.do).toContain("无线索要做的");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "无线索立项卡", leads: [] }, agent("U"))).data.card;
    const d = await withRival(() => call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN));
    expect((await env.db.query("select status from card where code = $1", [k])).rows[0].status).toBe("confirmed");
    expect(d.data.task).toMatch(/^h5player#\d+$/);
    expect(before).not.toBeNull();
    expect(creates()).toBe(before! + 2);
  });

  it("b686290b（第 5 轮）link 不带线索：初查已有任务和取 issue 时被抢建两条路一样被拒，不改别人任务的依赖", async () => {
    const { seedIssue } = await import("../w1/helpers.ts");
    seedIssue(env, 1401, { title: "已有任务" });
    seedIssue(env, 1402, { title: "依赖任务" });
    seedIssue(env, 1403, { title: "取 issue 时被抢建" });
    await call(env, "task_open", { project: "h5player", task: "#1401" }, HUMAN);
    await call(env, "task_open", { project: "h5player", task: "#1402" }, HUMAN);
    const base = { ...intakeBase, kind: "requirement", title: "无线索 link", leads: [], depends_on: ["#1402"] };
    const a = await raw(env, "intake_draft", { ...base, issue: { mode: "link", main: 1401 } }, agent("U"));
    expect(a).toMatchObject({ ok: false, code: "bad_input" });
    const orig = gl().getIssue.bind(gl());
    let hooked = false;
    gl().getIssue = async (p: string, iid: number) => {
      if (iid === 1403 && !hooked) {
        hooked = true;
        await call(env, "task_open", { project: "h5player", task: "#1403" }, agent("X"));
      }
      return orig(p, iid);
    };
    try {
      const b = await raw(env, "intake_draft", { ...base, issue: { mode: "link", main: 1403 } }, agent("U"));
      expect(b).toMatchObject({ ok: false, code: "bad_input" });
    } finally {
      gl().getIssue = orig;
    }
    expect((await env.db.query("select count(*)::int as n from task_dependency d join task t on t.id = d.task_id where t.issue_iid in (1401, 1403)")).rows[0].n).toBe(0);
  });

  it("93917538 立项带判重与 lead_mark_duplicate 同时改同一对线索：不死锁", async () => {
    for (let n = 0; n < 5; n++) {
      const a = await lead(`判重外键锁甲 ${n}`);
      const b = await lead(`判重外键锁乙 ${n}`);
      const c = await lead(`判重外键锁丙 ${n}`);
      const rs: Envelope[] = await Promise.all([
        raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `判重 ${n}`, leads: [c], duplicates: [{ lead: b, of: a }] }, agent("U")),
        raw(env, "lead_mark_duplicate", { lead: b, of: a }, agent("V")),
      ]);
      expect(rs.map((r) => r.ok)).toEqual([true, true]);
    }
  });
});
