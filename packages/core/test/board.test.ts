import { describe, expect, it } from "vitest";
import { boardOf, type BoardInput } from "../src/modules/task/board.ts";

/** gix#10018（L-45 连带）：人在开始门确认过（或回开始门授权过）开工约定的任务，算「留着」——「智能体自建，留着还是叫停」不再挂在「等你」里（读的时候判断，已经挂着的也一起消掉） */

const NOW = new Date("2026-11-20T08:00:00Z");
const base = (o: Partial<BoardInput> = {}): BoardInput => ({
  ref: "h5player#543", title: "埋点", status: "open", status_reason: null, updated_at: "2026-11-18T05:30:00Z", release_since: null, has_open_mr: false,
  release: null, start: { pending: null, rewriting: null }, contract: null, backs: [], chat: { waiting: false, text: null, where_text: null, since: null, waited_minutes: null },
  self: { by: "agent:w1", at: "2026-11-18T05:30:00Z", ack: null, via_label: "立项时直接建（没出立项卡）" }, now: null,
  ...o,
});

describe("任务看板：智能体自建 × 开工约定", () => {
  it("没确认过（约定 unreviewed / pending / 没有）照旧挂「留着还是叫停」", () => {
    for (const contract of [null, { status: "unreviewed", status_label: "开工时智能体的理解，你没确认过" }, { status: "pending", status_label: "开始门卡在等人" }] as Array<BoardInput["contract"]>) {
      const b = boardOf(base({ contract }), NOW);
      expect(b.todo.some((x) => x.group === "self"), String(contract?.status)).toBe(true);
      expect(b.row.flags.some((f) => f.k === "self"), String(contract?.status)).toBe(true);
      expect(b.count).toBe(1);
    }
  });

  it("人在开始门确认过（confirmed）就算「留着」：不进「等你」、不挂 self 标记", () => {
    const b = boardOf(base({ contract: { status: "confirmed", status_label: "你确认过的" } }), NOW);
    expect(b.todo).toEqual([]);
    expect(b.row.flags).toEqual([]);
    expect(b.count).toBe(0);
    expect(b.row).toMatchObject({ g: "doing", label: "进行中" });
  });

  it("人点过「留着」（ack）的老逻辑不受影响；撤销确认（revoked）后重新挂出来", () => {
    const ack = boardOf(base({ self: { by: "agent:w1", at: "2026-11-18T05:30:00Z", ack: { at: "2026-11-19T00:00:00Z", by: "human:q" }, via_label: null } }), NOW);
    expect(ack.todo).toEqual([]);
    const revoked = boardOf(base({ contract: { status: "revoked", status_label: "人撤销了确认" } }), NOW);
    expect(revoked.todo.some((x) => x.group === "self")).toBe(true);
  });

  it("开工时没人确认（unreviewed）、但人回开始门授权过：也算「留着」", () => {
    const b = boardOf(base({ contract: { status: "unreviewed", status_label: "开工时智能体的理解，你没确认过", authorized: true } }), NOW);
    expect(b.todo).toEqual([]);
    expect(b.row.flags).toEqual([]);
    const revoked = boardOf(base({ contract: { status: "revoked", status_label: "人撤销了确认", authorized: true } }), NOW);
    expect(revoked.todo.some((x) => x.group === "self")).toBe(true);
  });

  it("已不做 / 先放着的任务不挂自建待办", () => {
    const dropped = boardOf(base({ status: "dropped", contract: { status: "confirmed", status_label: "你确认过的" } }), NOW);
    expect(dropped.row).toMatchObject({ g: "closed" });
  });
});
