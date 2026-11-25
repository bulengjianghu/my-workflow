import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10011 交叉审核第 2 轮（Codex RV-18c38571）：并发 / 锁顺序。
 * 同一时刻发两路请求（各用自己的连接），断言不变量：不会两边都成功写出矛盾结果、不会死锁、不会留下没有任务的 issue。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_review2");
  await seedProject(env);
  for (const iid of [1101, 1102]) {
    seedIssue(env, iid, { title: `并发任务 ${iid}` });
    await call(env, "task_open", { project: "h5player", task: `#${iid}` }, HUMAN);
  }
});
afterAll(() => env.cleanup());

const lead = async (text: string, o: Record<string, unknown> = {}) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "during_work", new: true, ...o }, agent("U"))).data.code as string;
const ROUNDS = 5;

describe("审核第 2 轮：并发", () => {
  it("e86e48e2 确认立项卡和重写同一张卡同时发生：只有一方成功", async () => {
    for (let n = 0; n < ROUNDS; n++) {
      const a = await lead(`抢卡用线索甲 ${n}`);
      const b = await lead(`抢卡用线索乙 ${n}`);
      const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `抢卡 ${n}`, leads: [a] }, agent("U"))).data.card;
      const [d, r] = await Promise.all([
        raw(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN),
        raw(env, "intake_draft", { ...intakeBase, card: k, kind: "requirement", title: `抢卡重写 ${n}`, leads: [b] }, agent("U")),
      ]);
      expect([d.ok, r.ok].filter(Boolean)).toHaveLength(1);
      const st = (await env.db.query("select status from card where code = $1", [k])).rows[0].status;
      expect(st).toBe(d.ok ? "confirmed" : "void");
    }
  });

  it("5c95d08f 出卡和改结论同时发生：卡面上的结论就是确认时会写进 issue 的结论", async () => {
    for (let n = 0; n < ROUNDS; n++) {
      const l = await lead(`改结论抢卡 ${n}`, { conclusion: "结论甲" });
      const [m, c] = await Promise.all([
        raw(env, "lead_amend", { lead: l, conclusion: "结论乙" }, agent("U")),
        raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `改结论抢卡 ${n}`, leads: [l] }, agent("U")),
      ]);
      expect(c.ok).toBe(true);
      const card = (c as { data: { card: string } }).data.card;
      const snap = (await env.db.query("select payload from card where code = $1", [card])).rows[0].payload.leads[0].conclusion;
      const live = (await env.db.query("select conclusion from lead where code = $1", [l])).rows[0].conclusion;
      expect(snap).toBe(live);
      expect(m.ok ? live : "结论甲").toBe(m.ok ? "结论乙" : live);
    }
  });

  it("203e3df4 直接立项和并入同一线索同时发生：不留没有任务的 issue", async () => {
    const gl = env.deps.ports.gitlab as unknown as { createIssue: (...a: unknown[]) => Promise<{ iid: number }> };
    const created: number[] = [];
    const orig = gl.createIssue.bind(gl);
    gl.createIssue = async (...a: unknown[]) => {
      const x = await orig(...a);
      created.push(x.iid);
      return x;
    };
    try {
      for (let n = 0; n < ROUNDS; n++) {
        const l = await lead(`直接立项抢线索 ${n}`, { decided: true, decided_quote: "就做" });
        const [i, m] = await Promise.all([
          raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `直接立项 ${n}`, leads: [l] }, agent("U")),
          raw(env, "lead_merge", { leads: [l], task: "h5player#1101" }, agent("V")),
        ]);
        expect([i.ok, m.ok].filter(Boolean)).toHaveLength(1);
      }
      for (const iid of created) expect((await env.db.query("select 1 from task where issue_iid = $1", [iid])).rowCount).toBe(1);
    } finally {
      gl.createIssue = orig;
    }
  });

  it("9b9c2398 同一 issue 两路同时建任务：都成功、只有一个任务", async () => {
    for (let n = 0; n < ROUNDS; n++) {
      const iid = 1200 + n;
      seedIssue(env, iid, { title: `同时建 ${iid}` });
      const rs = await Promise.all([
        raw(env, "task_open", { project: "h5player", task: `#${iid}` }, HUMAN),
        raw(env, "task_open", { project: "h5player", task: `#${iid}` }, agent("W")),
      ]);
      expect(rs.every((r) => r.ok)).toBe(true);
      expect((await env.db.query("select 1 from task where issue_iid = $1", [iid])).rowCount).toBe(1);
    }
  });

  it("03058b18 link 立项并入和 lead_merge 抢同一任务同一线索：不死锁，只有一方成功", async () => {
    for (let n = 0; n < ROUNDS; n++) {
      const l = await lead(`锁顺序抢线索 ${n}`);
      const [i, m] = await Promise.all([
        raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `锁顺序 ${n}`, leads: [l], issue: { mode: "link", main: 1102 } }, agent("U")),
        raw(env, "lead_merge", { leads: [l], task: "h5player#1102" }, agent("V")),
      ]);
      expect([i.ok, m.ok].filter(Boolean)).toHaveLength(1);
      for (const r of [i, m]) if (!r.ok) expect((r as { code: string }).code).toBe("lead_not_pending");
    }
  });
});
