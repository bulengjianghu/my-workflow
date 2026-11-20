import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../../../cli/src/run.ts";
import type { ToolClient } from "../../../cli/src/client.ts";
import { createTestEnv, type TestEnv } from "../../src/testing/index.ts";
import { agent, call, HUMAN, raw, seedIssue, seedProject } from "../w1/helpers.ts";

/**
 * gix#10015（L-48）：gix3 wait 接真的 GIX（测试库 + 假 GitLab）。
 * 智能体出开始门卡后开着「等着」，从另一处（人 / 另一个会话）确认、退回、作废、追问、打回，命令几秒内结束并打印发生了什么。
 */

let env: TestEnv;
const SID = "sess-wait";
const A = agent(SID);

const intent = {
  line: "出卡后等人确认",
  statements: [
    { part: "now", text: "现在要人回对话说一声", source: { kind: "issue", ref: "要人回对话说一声" } },
    { part: "done", text: "确认后自己接着做", source: { kind: "inferred" } },
  ],
  readiness: "needs_alignment",
  reason: "验收是推断",
};

/** CLI 的工具客户端直接接到 GIX 工具上，身份是等着的那个智能体 */
const client: ToolClient = { call: (tool, input) => raw(env, tool, input ?? {}, A) as never };

/** 开着 gix3 wait，after 毫秒后做 act（从另一处动一下），返回命令输出 */
async function waitWhile(args: string[], act: () => Promise<unknown>, after = 300) {
  const lines: string[] = [];
  const timer = new Promise((r) => setTimeout(r, after)).then(act);
  const t0 = Date.now();
  const code = await run(["wait", "h5player", ...args, "--interval", "100ms", "--timeout", "15s"], {
    client, config: { baseUrl: "", token: "", actor: `agent:${SID}` }, out: (l) => lines.push(l), err: () => {},
  });
  await timer;
  return { code, lines, ms: Date.now() - t0, result: JSON.parse(lines.at(-1)!) };
}

async function startCard(iid: number): Promise<string> {
  seedIssue(env, iid, { title: `等人 ${iid}` });
  await call(env, "task_open", { task: `#${iid}` });
  await call(env, "task_claim", { task: `#${iid}`, sessionId: SID }, A);
  return (await call(env, "plan_submit", { task: `#${iid}`, phase: "start", intent }, A)).data.start_card;
}

beforeAll(async () => {
  env = await createTestEnv("wait_cli");
  await seedProject(env);
});
afterAll(() => env.cleanup());

describe("gix3 wait × 真 GIX", () => {
  it("人确认开始门卡：几秒内结束，打印「K-n 已确认」", async () => {
    const card = await startCard(901);
    const r = await waitWhile(["#901", "--card", card], () => call(env, "card_decide", { card, decision: "confirm", via: "ui" }, HUMAN));
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe(`${card} 已确认（human:qingkong）`);
    expect(r.result).toMatchObject({ woke: true, events: [{ action: "card.decide", card }] });
    expect(r.ms).toBeLessThan(5000);
  });

  it("人退回重写也叫醒", async () => {
    const card = await startCard(902);
    const r = await waitWhile(["#902", "--card", card], () => call(env, "card_decide", { card, decision: "revise", reason: "验收写清楚", via: "ui" }, HUMAN));
    expect(r.lines[0]).toContain(`${card} 要改`);
    expect(r.result.woke).toBe(true);
  });

  it("卡被另一个会话重交作废：叫醒并说清被哪张替换", async () => {
    const card = await startCard(903);
    const other = agent("sess-other");
    const r = await waitWhile(["#903", "--card", card], () => call(env, "plan_submit", { task: "#903", phase: "start", intent: { ...intent, reason: "重交" } }, other));
    expect(r.lines[0]).toMatch(new RegExp(`^${card} 作废：被 K-\\d+ 替换$`));
  });

  it("人在审阅页追问、人打回都叫醒", async () => {
    await startCard(904);
    const q = await waitWhile(["#904"], () => call(env, "review_question", { project: "h5player", task: "#904", text: "为什么只等 4 小时" }, HUMAN));
    expect(q.lines[0]).toContain("人追问 Q-");
    expect(q.result.events[0].action).toBe("question.ask");

    const rj = await waitWhile(["#904"], () => call(env, "review_reject", { project: "h5player", task: "#904", reason: "direction", text: "方向不对" }, HUMAN));
    expect(rj.lines[0]).toContain("被打回");
    expect(rj.result.events[0].action).toBe("review.reject");
  });

  it("自己做的事（报节点、交检查项）不叫醒；到点按「没等到」退出", async () => {
    await startCard(905);
    const lines: string[] = [];
    const act = new Promise((r) => setTimeout(r, 200)).then(() => call(env, "milestone", { task: "#905", sessionId: SID, name: "读代码" }, A));
    const code = await run(["wait", "h5player", "#905", "--interval", "100ms", "--timeout", "1s"], {
      client, config: { baseUrl: "", token: "", actor: `agent:${SID}` }, out: (l) => lines.push(l), err: () => {},
    });
    await act;
    expect(code).toBe(0);
    expect(lines[0]).toBe("没等到：等满 1 秒，h5player#905 还没动静（不算出错）");
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ woke: false, reason: "timeout" });
  });

  it("C1：上限设成几秒，到点命令退出 → 智能体按技能收尾 → 任务显示等你确认 K-n、这一段已结束", async () => {
    const card = await startCard(906);
    const lines: string[] = [];
    const code = await run(["wait", "h5player", "#906", "--card", card, "--interval", "100ms", "--timeout", "1s"], {
      client, config: { baseUrl: "", token: "", actor: `agent:${SID}` }, out: (l) => lines.push(l), err: () => {},
    });
    expect(code).toBe(0);
    expect(lines[0]).toBe(`没等到：等满 1 秒，${card} 还没动静（不算出错）`);
    expect(lines[1]).toContain(`remaining 写「等 ${card}」`);
    // 智能体照输出收尾
    await call(env, "round_report", { task: "#906", sessionId: SID, done: "出开始门卡后等满上限没动静", remaining: `等 ${card}` }, A);
    const g = (await call(env, "task_get", { task: "#906", detail: "full" }, HUMAN)).data;
    expect(g).toMatchObject({ state: "waiting_human", state_label: "等你" });
    expect(JSON.stringify(g.next)).toContain(card);
    expect(g.start_contract).toMatchObject({ status: "pending", card });
    const raw906 = await raw(env, "task_renew", { task: "#906", sessionId: SID }, A);
    expect(raw906.ok).toBe(false); // 这一段已结束，续不了
  });
});
