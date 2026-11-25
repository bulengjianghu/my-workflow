import { z } from "zod";
import type { ServiceDeps, ToolCtx } from "../../context.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError, notFound } from "../../tools/result.ts";
import { resolveProject, resolveTask, taskRef } from "../task/repo.ts";
import { checkSchemaVersion, gixKeyOfArchProject, uiBase } from "./common.ts";
import { DecisionRequest, getDecision, requestDecision, retryDecision } from "./decision.ts";
import { taskHistory, type HistoryState } from "./history.ts";
import { ArchLeadRequest, archLeadState, recordArchLead } from "./lead.ts";

/**
 * 架构台 ↔ GIX 的 W4 接口（55 号；契约 X6、X7、X10、X11）。每个 HTTP 端点（server/routes/arch.ts，只收本机请求）都有一个同样功能的 MCP 工具：
 *   POST /api/arch/decision          ↔ arch_decision_request   说明书决定请求（R1，X6）→ 「等你」的「说明书」组
 *   GET  /api/arch/decision/<id>     ↔ arch_decision_get       查卡的状态（决定后带 decision 与执行机落盘 exec）
 *   GET  /api/arch/history           ↔ task_history_by_paths   履历（R2，X7）
 *   GET  /api/arch/sketch?ref=       ↔ arch_sketch_get         约定草图原文（X5 深链的 sketch 引用）
 *   POST /api/arch/lead              ↔ arch_lead_record        记线索（R3 / R4，X11），不自动立项
 *   GET  /api/arch/lead/<id>         ↔ arch_lead_get           线索去向
 *   GET  /api/arch/pending           ↔ arch_pending            画布角标（A2）
 * G11 合入后检查（X10）不是工具：合入事件后内核自己起（post-merge.ts）。
 */

export const archDecisionRequest = defineTool({
  name: "arch_decision_request",
  description:
    "架构台请人决定（契约 X6，R1）：确认归属 confirm_owned / 规矩改动审批 rule_change（含接受新基线 after: [baseline]）/ 架构议题 arch_issue（方向题，至少两个选项）。" +
    "GIX 出一张「说明书」卡（不挂任务），进「等你」的「说明书」组；人选「同意」后执行机在架构台仓库执行 after 里的 arch own / arch baseline 并提交到描述分支（提交说明带 GIX-Card: K-n）。" +
    "同一 request_id 重复发返回原来那张卡（duplicate: true）；原请求落盘失败时则照原卡的决定重新执行（duplicate: false、requeued: true，65 号 C-3）。返回 X6 §6.4 回执 { card, state, url, duplicate }。",
  input: DecisionRequest,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    const r = await requestDecision(ctx, i);
    return { data: r, next: { text: r.duplicate ? `${r.card} 已在 GIX（同一 request_id），状态：${r.state}` : `已出说明书卡 ${r.card}，等人在 GIX「等你」里决定`, waiting_on: r.state === "waiting" ? "human" : "none" } };
  },
});

export const archDecisionGet = defineTool({
  name: "arch_decision_get",
  description: "查一份说明书决定请求的状态（55 号 §1）：卡号、state（waiting 等你 / decided 已决定 / withdrawn 已作废）、卡地址；决定后带 decision（选项、人的原话、谁、何时）和执行机落盘 exec（命令、分支、提交号、退出码）。",
  input: z.object({ request_id: z.string().min(1).max(200) }),
  readOnly: true,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    return { data: await getDecision(ctx, i.request_id) };
  },
});

export const archDecisionRetry = defineTool({
  name: "arch_decision_retry",
  description:
    "人在说明书卡上点「再执行一次」（65 号 C-3）：卡已决定「同意」、执行机落盘失败时，照原来的决定重新排队执行（同一 request_id，不另出卡）。" +
    "卡上改动和描述分支对不上（落盘失败原因是 diff）的不重跑，要架构台按新内容另发请求。只许人调，不暴露给 MCP。",
  input: z.object({ card: z.string().regex(/^[Kk]-\d+$/).describe("说明书卡号 K-n"), project: z.string().optional().describe("项目 key；卡号只在一个项目里时可省") }),
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const r = await retryDecision(ctx, i.card, i.project ?? null);
    return { data: r, next: { text: `${r.card} 已重新排队执行，执行机做完后卡上会写结果`, waiting_on: "none" } };
  },
});

const csv = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [])
    .map((x) => String(x).trim())
    .filter(Boolean);

export const HistoryQuery = z
  .object({
    schemaVersion: z.coerce.number().int().optional(),
    project: z.string().min(1).optional().describe("GIX 项目 key（也可写 repo）"),
    repo: z.string().min(1).optional().describe("同 project（契约 X7 的写法）"),
    paths: z.union([z.array(z.string()), z.string()]).describe("仓库根相对路径或 glob（与方案 areas.paths 同写法；不是 glob 的路径也当目录前缀），1–500 条；HTTP 用逗号分隔"),
    states: z.union([z.array(z.enum(["merged", "open", "closed"])), z.string()]).optional().describe("缺省 merged,open"),
    since: z.string().optional().describe("ISO 8601：只要这之后合入 / 更新的"),
    limit: z.coerce.number().int().min(1).max(200).optional().describe("缺省 50，最多 200；按时间倒序"),
  })
  .passthrough();

export async function historyOf(ctx: ToolCtx, i: z.infer<typeof HistoryQuery>) {
  if (i.schemaVersion !== undefined) checkSchemaVersion(i.schemaVersion);
  const key = i.project ?? i.repo;
  if (!key) throw new GixError("bad_input", "缺 project", "project 填 GIX 项目 key，如 gix3");
  const paths = csv(i.paths);
  if (!paths.length || paths.length > 500) throw new GixError("bad_input", `paths 要 1–500 条，现在 ${paths.length} 条`, "架构台把模块换算成文件路径或 glob 再查");
  const states = i.states === undefined ? ["merged", "open"] : csv(i.states);
  const bad = states.filter((s) => !["merged", "open", "closed"].includes(s));
  if (bad.length || !states.length) throw new GixError("bad_input", `states 不认识：${bad.join("、") || "（空）"}`, "states 取 merged / open / closed");
  if (i.since && Number.isNaN(Date.parse(i.since))) throw new GixError("bad_input", `since 不是时间：${i.since}`, "写 ISO 8601，如 2026-11-01T00:00:00Z");
  const project = await resolveProject(ctx.deps.db, key);
  return taskHistory(ctx.deps.db, ctx.deps, { project, paths, states: states as HistoryState[], since: i.since ?? null, limit: i.limit ?? 50 });
}

export const taskHistoryByPaths = defineTool({
  name: "task_history_by_paths",
  description:
    "履历（契约 X7，R2）：按仓库路径查改过它们的任务——按合入请求实际改到的文件算，返回任务号、标题、状态、合入时间、合入请求、命中的文件、开工约定摘要（要做到什么、怎样算做完）、放行门上的偏离数（其中结构偏离）、方案里「动了哪里」。按时间倒序，超过 limit 标 truncated。",
  input: HistoryQuery,
  readOnly: true,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    return { data: await historyOf(ctx, i) };
  },
});

/** `<任务号>/plan/<版本>`（X5 sketch 引用）→ 那版开始档案里约定的草图原文 */
export async function sketchOf(ctx: ToolCtx, ref: string) {
  const m = /^(.+)\/plan\/(\d+)$/.exec(ref.trim());
  if (!m) throw new GixError("bad_input", `草图引用写法不对：${ref}`, "写 <任务号>/plan/<版本>，如 gix3#10031/plan/3");
  const task = await resolveTask(ctx.deps.db, decodeURIComponent(m[1]!)).catch((e) => {
    if (e instanceof GixError) throw notFound(`任务 ${m[1]}`, "任务号写 <项目>#<号>");
    throw e;
  });
  const v = Number(m[2]);
  const r = await ctx.deps.db.query<{ sketch: string | null }>("select intent->'structure'->>'sketch' as sketch from plan_doc where task_id = $1 and phase = 'start' and version = $2", [task.id, v]);
  if (!r.rows[0]) throw notFound(`${ref} 这版开始档案`, "版本取深链里给的；开始档案的版本号见任务页");
  const key = (await ctx.deps.db.query<{ key: string }>("select key from project where id = $1", [task.project_id])).rows[0]!.key;
  return { schemaVersion: 1 as const, kind: "arch.sketch" as const, ref, task: taskRef(key, task), version: v, yaml: r.rows[0].sketch ?? null };
}

export const archSketchGet = defineTool({
  name: "arch_sketch_get",
  description: "取约定草图原文（契约 X7 / X5 深链的 sketch 引用，55 号 §2）：ref = <任务号>/plan/<版本>，返回那版开始档案里约定的草图 YAML（架构台草图格式）；那版没有草图时 yaml 为 null，任务或版本不存在是 not_found。",
  input: z.object({ ref: z.string().min(1).max(300) }),
  readOnly: true,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    return { data: await sketchOf(ctx, i.ref) };
  },
});

export const archLeadRecord = defineTool({
  name: "arch_lead_record",
  description:
    "架构台记线索（55 号 X11，R3 设计拆任务 type=design / R4 核对里的「待修」type=fix）：GIX 只录成线索（原话 + 来源 arch），不自动立项；立项照 GIX 现有流程（gix-intake → 立项卡 → 人确认）。同一 request_id 只记一次。返回 { lead: L-n, url, duplicate }。",
  input: ArchLeadRequest,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    const r = await recordArchLead(ctx, i);
    return { data: r, next: { text: `${r.duplicate ? "已记过" : "已记"} ${r.lead}（来源：架构台）；要立项时让智能体：在 GIX 上给线索 ${r.lead} 立项`, waiting_on: "none" } };
  },
});

export const archLeadGet = defineTool({
  name: "arch_lead_get",
  description: "查架构台记的线索去向（55 号 X11）：{ lead, state（pending 待立项 / merged 已并入任务 / parked / withdrawn / rejected）, task? }。",
  input: z.object({ request_id: z.string().min(1).max(200) }),
  readOnly: true,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    return { data: await archLeadState(ctx, i.request_id) };
  },
});

/** A2 画布角标：这个架构台项目在 GIX 里待处理的件数 */
export async function pendingOf(deps: ServiceDeps, archProject: string) {
  const q = deps.db;
  const cards = Number(
    // 65 号 C-3：已同意、落盘失败的卡也回「等你」（要人点「再执行一次」），一起算
    (
      await q.query<{ n: string }>(
        `select count(*)::int as n from card c where c.type = 'arch' and c.payload->'arch'->>'project' = $1
           and (c.status = 'pending' or exists (select 1 from arch_request r where r.card_id = c.id and r.exec_status = 'failed'))`,
        [archProject],
      )
    ).rows[0]!.n,
  );
  const leads = Number(
    (await q.query<{ n: string }>(`select count(*)::int as n from arch_request r join lead l on l.id = r.lead_id where r.kind = 'lead' and r.arch_project = $1 and l.status = 'pending'`, [archProject])).rows[0]!.n,
  );
  // 架构台记的线索立成的任务 + 合入后检查自建的说明书任务，还没关的
  const keys = gixKeyOfArchProject(deps.config, archProject);
  const tasks = Number(
    (
      await q.query<{ n: string }>(
        `select count(distinct t.id)::int as n from task t join project p on p.id = t.project_id
          where t.status = 'open' and (
            exists (select 1 from arch_request r join lead l on l.id = r.lead_id where r.kind = 'lead' and r.arch_project = $1 and l.merged_into = t.id)
            or (t.created_via = 'post_merge' and p.key = any($2))
          )`,
        [archProject, keys],
      )
    ).rows[0]!.n,
  );
  return {
    schemaVersion: 1 as const,
    kind: "arch.pending" as const,
    archProject,
    count: cards + leads + tasks,
    breakdown: { cards, leads, tasks },
    url: `${uiBase(deps.config)}/waiting?arch=${encodeURIComponent(archProject)}`,
  };
}

export const archPending = defineTool({
  name: "arch_pending",
  description: "架构台画布角标（55 号 §5，A2）：这个架构台项目在 GIX 里待处理的件数 = 「说明书」组的卡 + 架构台记的、还没关的线索和任务（含合入后检查自建的说明书任务）；url 指向 GIX「等你」过滤到这个项目。",
  input: z.object({ archProject: z.string().min(1).max(100) }),
  readOnly: true,
  // 瘦身 D3：架构台走 HTTP /api/arch/*，不挂在智能体的 MCP 上
  expose: { mcp: false },
  async handler(ctx, i) {
    return { data: await pendingOf(ctx.deps, i.archProject) };
  },
});

export const module = defineModule({
  name: "arch",
  owner: "W5",
  tools: [archDecisionRequest, archDecisionGet, archDecisionRetry, taskHistoryByPaths, archSketchGet, archLeadRecord, archLeadGet, archPending],
});
