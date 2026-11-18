import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import type { Envelope } from "../../src/tools/result.ts";
import { agent, call, HUMAN, intakeBase, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10011 交叉审核第 3 轮（Codex RV-4902afc2）。竞争窗口用假 GitLab 的调用当同步点：
 * 立项事务走到「取 issue / 建 issue」时，另一会话插进来建任务、并入线索。
 */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("entry_review3");
  await seedProject(env);
  seedIssue(env, 1301, { title: "并入目标任务" });
  await call(env, "task_open", { project: "h5player", task: "#1301" }, HUMAN);
});
afterAll(() => env.cleanup());

const lead = async (text: string, o: Record<string, unknown> = {}) => (await call(env, "lead_record", { kind: "requirement", text, source_type: "during_work", new: true, ...o }, agent("U"))).data.code as string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gl = () => env.deps.ports.gitlab as any;
const startDocs = async (iid: number) => Number((await env.db.query("select count(*)::int as n from plan_doc d join task t on t.id = d.task_id where t.issue_iid = $1 and d.phase = 'start'", [iid])).rows[0].n);
const intent = { statements: [{ part: "goal", text: "做完的样子", source: { kind: "lead", ref: "L-1" } }], readiness: "ready", reason: "测试" };

describe("审核第 3 轮", () => {
  it("b132d6cb 撤回和并入同一线索同时发生：只有一方成功，状态和关联一致", async () => {
    for (let n = 0; n < 5; n++) {
      const l = await lead(`撤回抢并入 ${n}`);
      const [wd, m] = await Promise.all([
        raw(env, "lead_withdraw", { lead: l, reason: "不要了" }, agent("A")),
        raw(env, "lead_merge", { leads: [l], task: "h5player#1301" }, agent("B")),
      ]);
      expect([wd.ok, m.ok].filter(Boolean)).toHaveLength(1);
      const row = (await env.db.query("select status, merged_into from lead where code = $1", [l])).rows[0];
      const links = (await env.db.query("select 1 from task_lead tl join lead x on x.id = tl.lead_id where x.code = $1", [l])).rowCount;
      if (m.ok) expect([row.status, links]).toEqual(["merged", 1]);
      else expect([row.status, row.merged_into, links]).toEqual(["withdrawn", null, 0]);
    }
  });

  it("15610227 立项带判重和并入同时发生：不死锁（只有成功或 lead_not_pending）", async () => {
    for (let n = 0; n < 5; n++) {
      const l1 = await lead(`判重锁序一 ${n}`);
      const l2 = await lead(`判重锁序二 ${n}`);
      const l3 = await lead(`判重锁序三 ${n}`);
      const rs: Envelope[] = await Promise.all([
        raw(env, "intake_draft", { ...intakeBase, kind: "requirement", title: `判重 ${n}`, leads: [l2], duplicates: [{ lead: l1, of: l3 }] }, agent("U")),
        raw(env, "lead_merge", { leads: [l1, l2], task: "h5player#1301" }, agent("V")),
      ]);
      for (const r of rs) if (!r.ok) expect(r.code).toBe("lead_not_pending");
      expect(rs.some((r) => r.ok)).toBe(true);
    }
  });

  it("2d581a3d 确认立项卡时新 issue 被 task_open 抢建：线索并进抢建的任务，卡确认；抢建的任务没有开始档案就写立项的（第 4 轮 4ea502f0）", async () => {
    const l = await lead("确认时被抢建");
    const k = (await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "被抢建", leads: [l], scope: { do: ["卡上的范围"], not: [] }, intent }, agent("U"))).data.card;
    const orig = gl().createIssue.bind(gl());
    gl().createIssue = async (...a: unknown[]) => {
      const iss = await orig(...a);
      await call(env, "task_open", { project: "h5player", task: `#${iss.iid}` }, agent("X")); // 另一会话抢先建任务
      return iss;
    };
    try {
      const d = await call(env, "card_decide", { card: k, decision: "confirm", via: "cli" }, HUMAN);
      const iid = Number(String(d.data.task).split("#")[1]);
      const g = (await call(env, "lead_get", { lead: l }, HUMAN)).data;
      expect(g.status_label).toBe(`已并入 ${d.data.task}`);
      expect((await env.db.query("select scope from task where issue_iid = $1", [iid])).rows[0].scope.do).toContain("卡上的范围");
      expect((await env.db.query("select status from card where code = $1", [k])).rows[0].status).toBe("confirmed");
      expect(await startDocs(iid)).toBe(1);
    } finally {
      gl().createIssue = orig;
    }
  });

  it("1acba243 link 立项在取 issue 时被抢建、对方同时 lead_merge 同一线索：走插入冲突回退分支并入，不死锁，不写开始档案", async () => {
    seedIssue(env, 1310, { title: "link 回退分支" });
    const l = await lead("link 回退分支的线索");
    const origGet = gl().getIssue.bind(gl());
    let rival: Promise<Envelope> | null = null;
    let hooked = false;
    gl().getIssue = async (p: string, iid: number) => {
      if (iid === 1310 && !hooked) {
        hooked = true; // 先置位：task_open 自己也会取 issue，别再进来
        await call(env, "task_open", { project: "h5player", task: "#1310" }, agent("X")); // 初查无任务之后被抢建
        rival = raw(env, "lead_merge", { leads: [l], task: "h5player#1310" }, agent("V")); // 对方并同一线索（会等线索锁）
        await sleep(150);
      }
      return origGet(p, iid);
    };
    try {
      const r = await call(env, "intake_draft", { ...intakeBase, kind: "requirement", title: "link 回退", leads: [l], scope: { do: ["回退分支追加的范围"], not: [] }, issue: { mode: "link", main: 1310 }, intent }, agent("U"));
      expect(r.data.merged_into?.task).toBe("h5player#1310");
      const other = await rival!;
      expect(other).toMatchObject({ ok: false, code: "lead_not_pending" });
      expect((await call(env, "lead_get", { lead: l }, HUMAN)).data.status_label).toBe("已并入 h5player#1310");
      expect((await env.db.query("select scope from task where issue_iid = 1310")).rows[0].scope.do).toContain("回退分支追加的范围");
      expect(await startDocs(1310)).toBe(0);
    } finally {
      gl().getIssue = origGet;
    }
  });
});
