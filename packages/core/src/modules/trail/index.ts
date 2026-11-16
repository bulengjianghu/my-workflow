import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectById, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { reportTrail, sessionTask, trailView } from "./service.ts";

/** 执行记录（K2，X6）：trail_report = MCP 手动兜底 + HTTP `POST /api/trail`（Claude Code hook 自动报）。 */

const Use = z.object({
  input_tokens: z.number().int().nonnegative().default(0),
  output_tokens: z.number().int().nonnegative().default(0),
  cache_read_tokens: z.number().int().nonnegative().default(0),
  cache_write_tokens: z.number().int().nonnegative().default(0),
});

export const trailReport = defineTool({
  name: "trail_report",
  description:
    "上报一段会话的执行记录（会话 id、执行端、模型、起止时间、token、会话记录本机路径、摘要）。Claude Code 装了 GIX hook 会自动报，不用调；" +
    "其它执行端（或 hook 没装）在一段执行结束时手动调一次。同一会话重复报 = 用最新累计值覆盖。" +
    "不给 task 时按会话 id 找领取时登记的任务；找不到返回 recorded=false（和 GIX 任务无关的会话不存）。费用不给就按本地价目表估。只存摘要和路径，不收会话全文。",
  input: z.object({
    session_id: z.string().min(1).describe("会话 id（Claude Code 的 session_id；其它执行端用自己的会话标识）"),
    project: z.string().optional(),
    task: z.string().optional().describe("任务（项目#号）；不给按会话 id 找"),
    executor: z.string().regex(/^[a-z0-9_-]+$/).default("claude_code").describe("执行端，如 claude_code / codex / glm"),
    model: z.string().optional().describe("主模型；给了 models 可省（取输出最多的）"),
    models: z.record(z.string(), Use).optional().describe("按模型分开的 token（多模型会话）；给了就按它求总数和费用"),
    started_at: z.string().datetime({ offset: true }).optional(),
    ended_at: z.string().datetime({ offset: true }).optional(),
    ...Use.shape,
    cost_cny: z.number().nonnegative().optional().describe("执行端自己算好的费用（元）；不给按价目表估"),
    transcript_path: z.string().max(1000).optional().describe("会话记录本机路径（只存路径，不传全文）"),
    summary: z.string().max(1000).optional().describe("一两句摘要"),
    source: z.enum(["hook", "manual"]).default("manual"),
    detail: z.record(z.string(), z.unknown()).optional().describe("其它统计（消息数、工具调用数等）"),
  }),
  http: { method: "POST", path: "/api/trail" },
  async handler(ctx, i) {
    let taskId: string;
    let roundId: string | null = null;
    if (i.task) {
      const t = await resolveTask(ctx.deps.db, i.task, i.project);
      taskId = t.id;
      roundId = (await sessionTask(ctx.deps.db, i.session_id))?.round_id ?? null;
    } else {
      const m = await sessionTask(ctx.deps.db, i.session_id);
      if (!m) return { data: { recorded: false, reason: "unmapped", session_id: i.session_id } as Record<string, unknown>, next: { text: "这个会话没领过 GIX 任务，不记", waiting_on: "none" } };
      taskId = m.task_id;
      roundId = m.round_id;
    }
    const row = await runWrite(ctx.deps.db, ctx.actor, { action: "trail.report", requestId: ctx.requestId }, (w) => reportTrail(w, ctx.deps, i, taskId, roundId));
    const task = await taskById(ctx.deps.db, taskId);
    const ref = taskRef((await projectById(ctx.deps.db, task.project_id)).key, task);
    const v = trailView(row);
    return {
      data: { recorded: true, task: ref, ...v },
      next: { text: `已记 ${ref} 会话 ${i.session_id.slice(0, 8)}：输出 ${v.tokens.output} token${v.cost_cny === null ? "" : `，约 ¥${v.cost_cny}`}`, waiting_on: "none" },
    };
  },
});

export const module = defineModule({ name: "trail", owner: "W3", tools: [trailReport] });
