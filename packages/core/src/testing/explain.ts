import { createHash } from "node:crypto";
import type { Queryable } from "../db/pool.ts";
import type { CoreConfig } from "../context.ts";
import { saveExplain } from "../modules/plan/explain.ts";

/**
 * 测试用最小图解（K3）：一屏版、0 个检查项、照模板结构（summary / compare / proof + 数据块 + 高度回报），能过 explain_lint。
 * 高度按正文（.wrap）的 scrollHeight 回报（加载、尺寸变化时；不用 documentElement，它不会小于 iframe 自身高度，撑大后缩不回来）——以前写死 h:1，审阅页里的 iframe 只有 1px 高（W2 联调 G-3）。
 * checks 给了就在「怎么证明的」里写成可点引用（编号要在任务里存在）。
 */
export function minimalExplainHtml(o: { summary?: string; checks?: string[]; size?: "一屏版" } = {}): string {
  const checks = o.checks ?? [];
  const block = { schema: "gix-explain/1", size: o.size ?? "一屏版", type: "需求", attention: [], checks: checks.map((id) => ({ id })), gaps: [], refs: checks.map((id) => ({ ref: `check:${id}`, label: id })), scope_files: [] };
  const proof = checks.length ? checks.map((id) => `<a href="#" data-ref="check:${id}">${id}</a> 自动测试：改后的行为`).join("；") : "只改文档，项目规则对这类改动不要求检查";
  return `<!doctype html><html><head><meta charset="utf-8"><title>图解</title>
<script>function gixH(){parent.postMessage({type:'gix-height',h:Math.ceil((document.querySelector('.wrap')||document.body).scrollHeight)},'*')}addEventListener('load',gixH);addEventListener('resize',gixH);parent.postMessage({type:'gix-ref'},'*');</script>
<script type="application/json" id="gix-explain">${JSON.stringify(block)}</script></head>
<body><div class="wrap">
<p class="verdict" data-part="summary">${o.summary ?? "设置里多了一个入口，点进去能看到版本号。"}</p>
<section class="card" data-part="compare"><div class="fig"><svg viewBox="0 0 720 100"><text x="10" y="20" class="t">改前</text><text x="370" y="20" class="t">改后</text></svg></div></section>
<p class="proofline" data-part="proof"><span class="k">怎么证明的</span><span>${proof}</span></p>
</div></body></html>`;
}

/** 直接给任务插一版带图解的方案档案（旧的 SQL 直插夹具用；走 plan_submit 的用例不需要） */
export async function seedPlanWithExplain(q: Queryable, cfg: Pick<CoreConfig, "dataDir">, o: { taskId: string; projectKey: string; slug: string; html?: string; impact_paths?: string[] }): Promise<number> {
  const html = o.html ?? minimalExplainHtml();
  const n = ((await q.query<{ v: number }>("select coalesce(max(version), 0)::int as v from plan_doc where task_id = $1", [o.taskId])).rows[0]!.v) + 1;
  const file = await saveExplain(cfg, o.projectKey, o.slug, n, html);
  await q.query(
    `insert into plan_doc(task_id, version, body, summary, explain_path, explain_sha256, impact_paths, rejected, ask_codes, created_by)
     values ($1,$2,'测试方案',null,$3,$4,$5,'[]','{}','test')`,
    [o.taskId, n, file, createHash("sha256").update(html).digest("hex"), o.impact_paths ?? ["**"]],
  );
  return n;
}
