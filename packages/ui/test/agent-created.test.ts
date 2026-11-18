import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { SRC_DIR } from "../src/build.ts";

/** gix#10011 C6：等你和任务列表显示「智能体自建」（K-20 q1 = visible） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = (() => {
  const ctx = vm.createContext({});
  const src = (f: string) => readFileSync(path.join(SRC_DIR, f), "utf8");
  vm.runInContext(
    `const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));const isMobile=()=>false;const ICON={back:""};\n${src("06-waiting.js")}\n${src("10-map.js")}\n;globalThis.__M={lvSelfItems,lvSelfTag,selfCard,lvTask,AN};`,
    ctx,
  );
  return (ctx as { __M: unknown }).__M;
})();

const NOW = Date.parse("2026-11-18T06:00:00Z");
const sm = (o: Record<string, unknown> = {}) => ({ by: "agent:w1", at: "2026-11-18T05:30:00Z", via: "claim", via_label: "领 issue 时顺手建", ack: null, ...o });
const task = (key: string, o: Record<string, unknown> = {}) => ({ key, ref: "#" + key.split("-")[1], title: "弱网下首帧更快", repo: "h5player", selfMade: sm(), ...o });

describe("智能体自建", () => {
  it("等你和任务列表显示智能体自建", () => {
    const tasks = [
      task("h5player-801"),
      task("h5player-802", { selfMade: sm({ ack: { at: "2026-11-18T05:40:00Z", by: "human:q" } }) }), // 人看过
      task("h5player-803", { selfMade: null }), // 人建的
      task("h5player-804", { dropped: true }), // 已不做
    ];
    const items = M.lvSelfItems(tasks, NOW);
    expect(items.map((x: { id: string }) => x.id)).toEqual(["sm-h5player-801"]);
    expect(items[0]).toMatchObject({ kind: "self", lab: "智能体自建", href: "#/waiting/sm-h5player-801", f: "intake", waited: 30 });
    expect(items[0].one).toContain("领 issue 时顺手建");

    // 任务列表行上的标签：自建的（看没看过都）有，人建的没有
    expect(M.lvSelfTag(tasks[0])).toContain("智能体自建");
    expect(M.lvSelfTag(tasks[1])).toContain("人已看过");
    expect(M.lvSelfTag(tasks[2])).toBe("");

    // 等你里的卡：留着 / 不做，不做要理由
    const h: string = M.selfCard(items[0]);
    expect(h).toContain("留着");
    expect(h).toContain("不做");
    expect(h).toContain('data-act="sm-submit"');
    expect(h).not.toContain("不做的理由");
    M.AN["sm-h5player-801"] = { d: "drop" };
    expect(M.selfCard(items[0])).toContain("不做的理由（必填）");
  });

  it("lvTask 带出服务端的 self_made", () => {
    const v = { ref: "h5player#801", project: "h5player", code: "#801", issue_iid: 801, title: "x", kind: "requirement", status: "open", state: "open", self_made: sm(), checks: { rule: [], agent: [] }, process: { summary: {}, timeline: [] } };
    expect(M.lvTask(v, { me: "me", mainProject: "h5player", evidence: {}, now: NOW }).selfMade).toMatchObject({ via: "claim", ack: null });
    expect(M.lvTask({ ...v, self_made: null }, { me: "me", mainProject: "h5player", evidence: {}, now: NOW }).selfMade).toBeNull();
  });
});
