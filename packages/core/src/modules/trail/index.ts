import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectById, resolveTask, taskById, taskRef } from "../task/repo.ts";
import { reportTrail, sessionTask, trailView } from "./service.ts";
import { chatWaitOf, recordChatWait } from "./chat.ts";
import { agreedSketchOf } from "../plan/start.ts";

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

export const chatWait = defineTool({
  name: "chat_wait",
  description:
    "中途问人时报给 GIX「停在对话里等人」（第 17 版 M1）：问题直接在你自己的对话里问，GIX 不出题、不放回答按钮，任务上只显示「停在对话里等你回答 · 等了多久 · 去哪里答」。" +
    "问之前调 state=waiting（带 where：执行人 who、执行端 executor、会话名 session_name，和 question 问题摘要）；人答了、你继续做时调 state=resumed（带 answer 回答摘要）。" +
    "Claude Code 装了 GIX 钩子会自动采问答原话、人回答后自动记「已继续」；采不到时你记的摘要标 quoted=false（转述），原样照抄人的话才标 quoted=true。" +
    "要改开始门里人看得见的条文（验收、方向、范围、前提、难撤回动作）不在这里问：发 start_back 回开始门。",
  input: z.object({
    project: z.string().optional(),
    task: z.string().optional().describe("任务（项目#号）；不给按会话 id 找领取时登记的任务"),
    session_id: z.string().min(1).describe("你的会话 id（Claude Code 的 session_id）"),
    state: z.enum(["waiting", "resumed"]).optional().describe("waiting 停在对话里等人 / resumed 已继续；只补原话或摘要时可省"),
    question: z.string().max(8000).optional().describe("问了什么（摘要或原话）"),
    answer: z.string().max(8000).optional().describe("人怎么答的（摘要或原话）"),
    quoted: z.boolean().optional().describe("true = 原话照抄；false = 你的转述（默认）"),
    where: z.object({ who: z.string().optional().describe("执行人 / 哪台电脑，如「dev-a 的 MacBook」"), executor: z.string().optional().describe("执行端，如 claude_code / codex"), session_name: z.string().optional().describe("会话名，人在哪个会话里能找到这个问题") }).optional(),
    source: z.enum(["agent", "hook"]).default("agent"),
  }),
  http: { method: "POST", path: "/api/chat-wait" },
  async handler(ctx, i) {
    let taskId: string;
    if (i.task) taskId = (await resolveTask(ctx.deps.db, i.task, i.project)).id;
    else {
      const m = await sessionTask(ctx.deps.db, i.session_id);
      if (!m) return { data: { recorded: false, reason: "unmapped", session_id: i.session_id } as Record<string, unknown>, next: { text: "这个会话没领过 GIX 任务，不记", waiting_on: "none" } };
      taskId = m.task_id;
    }
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "chat.wait", requestId: ctx.requestId }, (w) =>
      recordChatWait(w, ctx.deps, taskId, { session_id: i.session_id, state: i.state, question: i.question, answer: i.answer, quoted: i.quoted, who: i.where?.who, executor: i.where?.executor, session_name: i.where?.session_name, source: i.source }),
    );
    const task = await taskById(ctx.deps.db, taskId);
    const ref = taskRef((await projectById(ctx.deps.db, task.project_id)).key, task);
    const v = await chatWaitOf(ctx.deps.db, taskId, ctx.deps.now());
    return {
      data: { recorded: true, task: ref, state: out.state, changed: out.changed, chat_wait: { waiting: v.waiting, text: v.text, where_text: v.where_text } } as Record<string, unknown>,
      next:
        out.state === "waiting"
          ? { text: `已记 ${ref}：停在对话里等人回答。在对话里把问题问清楚；人答了以后继续做（钩子会自动记「已继续」，没装钩子就调 chat_wait state=resumed）。等的时候可以继续做原约定内、不依赖这个答案的事`, waiting_on: "human" }
          : { text: `已记 ${ref}${out.state === "resumed" ? "：已继续" : ""}`, waiting_on: "agent" },
    };
  },
});

/**
 * 回合结束钩子取数（融合 W3 T3.2 hook，deploy/hooks/arch-turn.mjs）：按会话 id 找领取时登记的任务，
 * 给出架构台项目 ID（GIX 配置 archDesk.projects 对应；没配为 null）和约定里的草图原文（最新一版开始档案的 intent.structure.sketch；没有为 null）。
 * 只给钩子用：不进 MCP 工具表；只读。
 */
export const archTurnContext = defineTool({
  name: "arch_turn_context",
  description: "回合结束钩子用：按会话 id 给出这个会话在做的任务、对应的架构台项目 ID 和约定草图原文（只读；智能体不用调）",
  input: z.object({ session_id: z.string().min(1).describe("会话 id（Claude Code 的 session_id）") }),
  readOnly: true,
  expose: { mcp: false, http: true },
  http: { method: "POST", path: "/api/arch-turn" },
  async handler(ctx, i) {
    const m = await sessionTask(ctx.deps.db, i.session_id);
    if (!m) return { data: { mapped: false, task: null, arch_project: null, sketch: null } as Record<string, unknown>, next: { text: "这个会话没领过 GIX 任务", waiting_on: "none" } };
    const task = await taskById(ctx.deps.db, m.task_id);
    const key = (await projectById(ctx.deps.db, task.project_id)).key;
    const arch = ctx.deps.config.archDesk?.projects?.[key] ?? null;
    const sk = arch ? await agreedSketchOf(ctx.deps.db, task.id) : null;
    return {
      data: { mapped: true, task: taskRef(key, task), arch_project: arch, sketch: sk?.sketch ?? null, sketch_version: sk?.version ?? null },
      next: { text: arch ? `架构台项目 ${arch}${sk ? `，约定草图在开始档案 v${sk.version}` : "，约定里没有草图"}` : `项目 ${key} 没对应架构台项目（archDesk.projects）`, waiting_on: "none" },
    };
  },
});

export const module = defineModule({ name: "trail", owner: "W3", tools: [trailReport, chatWait, archTurnContext] });
