import { describe, expect, it } from "vitest";
import { card48, loadSG } from "./r3-helpers.ts";

/**
 * 第三轮 S2（89 号原型 ① / ④ 的图例）：图下面逐模块一行（名字、一句话、在哪一层；新建的写放在哪下面）+「架构台 ↗」深链，
 * 上面一句读图说明和「GIX 架构总览 ↗」；架构台没接上只列名字、不给链接；链接都在图解外面。
 */
const G = loadSG();
const legend = {
  connected: true, error: null, overview: "http://localhost:5720/#/p/gix3", at: "2026-11-25T00:00:00Z",
  modules: [
    { id: "core.blockers", name: "挡门项推导", change: "add", summary: "一处算出挡合入的项和该谁处理", stratum: null, parent: "core.task", parent_name: "任务", deep_link: null, new_note: "放在「任务」下面：看板、等你、放行门都属于任务" },
    { id: "core.release", name: "放行汇总", change: "touch", summary: "放行门首屏的结论和「能信吗」", stratum: "任务", parent: "core.task", parent_name: "任务", deep_link: "http://localhost:5720/#/p/gix3?sel=m:core.release", new_note: null },
  ],
};
const landing = { modules: [{ id: "core.release", name: "放行汇总", change: "touch" }, { id: "core.blockers", name: "挡门项推导", change: "add" }], links: [], sketch: true };
const html = (lg: unknown) => G.sgCardHTML({ t: null }, card48({}, { legend: lg, landing }), "start");

describe("S2 图例", () => {
  it("接上了：读图说明 + 总览链接；逐模块一句话、层、深链；新模块标「新」并写放在哪下面；落点那排名字不再重复", () => {
    const h = html(legend);
    expect(h).toContain('这是 GIX 自己的模块地图：灰的没动，蓝的这次要动。 <a class="ext" href="http://localhost:5720/#/p/gix3" target="_blank" rel="noopener">GIX 架构总览 ↗</a>');
    expect(h).toContain("图例 · 这次动到的 2 个模块");
    expect(h).toContain('<b>挡门项推导</b> <span class="pill k">新</span> <span class="sm">一处算出挡合入的项和该谁处理</span><div class="xs faint">放在「任务」下面：看板、等你、放行门都属于任务</div>');
    expect(h).toContain('<b>放行汇总</b> <span class="sm">放行门首屏的结论和「能信吗」 · 任务</span></div><span class="xs"><a class="ext" href="http://localhost:5720/#/p/gix3?sel=m:core.release" target="_blank" rel="noopener">架构台 ↗</a>');
    expect(h).not.toContain('<span class="faint">落点</span>');
    // 走查补丁：图例在、又没有结构条文（只有落点 + 新增模块没写成条文时照样有条文，这里没有）→「架构落点」整块不出
    const touchOnly = G.sgCardHTML({ t: null }, card48({}, { legend, landing: { modules: [{ id: "core.release", name: "放行汇总", change: "touch" }], links: [], sketch: false } }), "start");
    expect(touchOnly).not.toContain("sg-arch");
    expect(touchOnly).toContain("这次没交草图：放行门不核结构偏离"); // 没交草图这件事不丢
    // 图例在「这件事」那块里、图解后面（图解内部不放链接）
    expect(h.indexOf("sg-x")).toBeLessThan(h.indexOf("sg-lg"));
  });
  it("没接上：只列名字，不给链接和总览；没有图例的旧卡照旧显示落点名字", () => {
    const h = html({ ...legend, connected: false, overview: null, modules: legend.modules.map((m) => ({ ...m, summary: null, stratum: null, deep_link: null, new_note: null })) });
    expect(h).toContain("图例 · 这次动到的 2 个模块（架构台没接上，只列名字）");
    expect(h).not.toContain("GIX 架构总览");
    expect(h).not.toContain("架构台 ↗");
    const old = html(null);
    expect(old).not.toContain("sg-lg");
    expect(old).toContain('<span class="faint">落点</span>');
  });
});
