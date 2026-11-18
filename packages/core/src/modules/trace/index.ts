import { z } from "zod";
import { MustHave } from "../../domain/entities.ts";
import { RunWhen, TraceCategory } from "../../domain/enums.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { registerCardHandler } from "../card/decide.ts";
import { projectById, resolveTask, lockTask } from "../task/repo.ts";
import { archiveAttribution, CARDED, CATEGORY_TEXT, latestTrace, onAttributionApproval, proposeAttributionApproval, recordTrace, traceById, walkTrace, type Proposal } from "./service.ts";

/** 溯源与归因：trace / attribution_propose（G11）（W3）。 */

registerCardHandler("rule_change", onAttributionApproval);

const Proj = z.string().optional().describe("项目 key；只登记一个项目时可省");

export const traceTool = defineTool({
  name: "trace",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: [
    "溯源（可选工具：找到根因位置后想查来源时调）：GIX 对 file:line 做 git blame（有本机仓库用本机，否则 GitLab）→ 引入它的提交 → 合入请求 → 当时的任务 → 当时的检查项（含当时的判定与证据数），返回溯源链并落库（记一个执行节点「查来源」）。",
    "看完溯源链后调 attribution_propose 给归类建议（四类：有检查项仍漏 / 漏写检查项 / 原本就有 / 外部变化）。",
  ].join("\n"),
  input: z.object({
    project: Proj,
    task: z.string().describe("缺陷任务：项目#号 / #号"),
    file: z.string().min(1).describe("根因所在文件（仓库内路径）"),
    line: z.number().int().positive(),
    ref: z.string().optional().describe("在哪个分支 / 提交上 blame；默认项目默认分支"),
  }),
  http: { method: "POST", path: "/api/trace" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const project = await projectById(ctx.deps.db, t.project_id);
    const walked = await walkTrace(ctx.deps.db, ctx.deps, project, i.file, i.line, i.ref);
    const tr = await runWrite(ctx.deps.db, ctx.actor, { action: "trace.record", projectId: t.project_id, requestId: ctx.requestId }, async (w) =>
      recordTrace(w, await lockTask(w.tx, t.id), i.file, i.line, walked),
    );
    return {
      data: { trace_id: tr.id, task: t.code, chain: walked.chain, origin_task: walked.origin?.code ?? null, mr_iid: walked.mr?.iid ?? null, commit: walked.commit?.sha ?? null, origin_checks: walked.checks },
      next: {
        text: walked.origin
          ? `溯源到 ${walked.origin.code}（!${walked.mr!.iid}）。对照当时的检查项给归类建议：attribution_propose`
          : "溯源链到此为止（没有当时的任务）：多半是「原本就有」或「外部变化」，用 attribution_propose 给建议",
        waiting_on: "agent",
      },
    };
  },
});

export const attributionPropose = defineTool({
  name: "attribution_propose",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description: [
    "漏网归因建议（G11）。四类：missed_with_check 有检查项仍漏 / missing_check 漏写检查项 → 出「审批卡 · 规则变更」（归因结论与溯源链就是改规则的理由），默认把复现场景挂成回归场景（编号 = 缺陷 issue 号），人确认后补场景并改规则；",
    "preexisting 原本就有 → 直接入档并自动补回归场景；external 外部变化 → 直接入档。不给 trace_id 用本任务最近一次溯源。",
  ].join("\n"),
  input: z.object({
    project: Proj,
    task: z.string(),
    trace_id: z.uuid().optional(),
    category: TraceCategory,
    note: z.string().min(1).describe("理由：对照当时的检查项为什么这么归"),
    scenario: z.object({ name: z.string().optional(), remote_scenario: z.unknown().optional(), smoke_case: z.unknown().optional() }).optional().describe("回归场景（默认用复现场景，名字取缺陷标题）"),
    rule: z
      .object({
        rule_id: z.uuid().optional().describe("在已有规则上加「必须有」"),
        paths: z.array(z.string().min(1)).optional().describe("新建规则时的路径（默认溯源的文件）"),
        must_have: z.array(MustHave).optional().describe("除回归场景外还应加的「必须有」"),
        run_when: RunWhen.optional(),
      })
      .optional(),
  }),
  http: { method: "POST", path: "/api/attribution" },
  async handler(ctx, i) {
    const t = await resolveTask(ctx.deps.db, i.task, i.project);
    const tr = i.trace_id ? await traceById(ctx.deps.db, i.trace_id) : await latestTrace(ctx.deps.db, t.id);
    if (tr.task_id !== t.id) throw new GixError("bad_input", `溯源记录不属于 ${t.code}`, "核对 trace_id");
    if (tr.category) throw new GixError("conflict", `${t.code} 这条溯源已归为「${CATEGORY_TEXT[tr.category]}」`, "要改归类请重新 trace 一次再建议");
    if (tr.card_id) {
      const c = await ctx.deps.db.query("select code, status from card where id = $1", [tr.card_id]);
      if (c.rows[0]?.status === "pending") throw new GixError("awaiting_card", `归因卡 ${c.rows[0].code} 还在等人确认`, `等人确认 ${c.rows[0].code}；人可用 gix3 card ${c.rows[0].code}`);
    }
    const p: Proposal = { scenario: i.scenario, rule: i.rule };
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "trace.propose", projectId: t.project_id, requestId: ctx.requestId }, async (w) => {
      const task = await lockTask(w.tx, t.id);
      if (CARDED.has(i.category)) return { card: (await proposeAttributionApproval(w, ctx.deps, task, tr, i.category, i.note, p)).code, archived: null };
      return { card: null, archived: await archiveAttribution(w, task, tr, i.category, i.note, p) };
    });
    return {
      data: { task: t.code, trace_id: tr.id, category: i.category, category_label: CATEGORY_TEXT[i.category], ...out },
      next: out.card
        ? { text: `已出审批卡 · 规则变更 ${out.card}，等人确认；确认后 GIX 补回归场景并改规则`, waiting_on: "human", command: `gix3 card ${out.card}` }
        : { text: `已入档「${CATEGORY_TEXT[i.category]}」${out.archived?.scenario ? `，已补回归场景 ↺${out.archived.scenario}` : ""}`, waiting_on: "none" },
    };
  },
});

export const module = defineModule({ name: "trace", owner: "W3", tools: [traceTool, attributionPropose] });
