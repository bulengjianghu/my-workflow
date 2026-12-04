import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectArchive, projectList, projectRegister, projectUnarchive } from "./project.ts";

/** 示例工具：经 runWrite 记一条 system.ping 事件，回显调用方与时间。HTTP / MCP 端到端测试用它。 */
export const ping = defineTool({
  name: "ping",
  description: "连通性自检：回显 echo、调用方身份与服务时间，并记一条审计事件。装机后第一步调它确认 MCP 已连上。",
  input: z.object({ echo: z.string().max(200).optional().describe("任意文字，原样返回") }),
  http: { method: "POST", path: "/api/ping" },
  // 连通探测：断线直接报不通不入队——入队后补发会误报「连通成功」（L-27）。不标只读：readOnly 会放宽审核会话权限，
  // 而 handler 经 runWrite 记审计事件，审核者应保持只读（审核 RV-438384f2 第 1 条）
  noOfflineQueue: true,
  async handler(ctx, input) {
    await runWrite(ctx.deps.db, ctx.actor, { action: "system.ping", requestId: ctx.requestId }, async (w) => {
      w.emit({ action: "system.ping", subjectType: "system", subjectId: "ping", payload: { echo: input.echo ?? null } });
    });
    return {
      data: { pong: true, echo: input.echo ?? null, actor: actorText(ctx.actor), at: ctx.deps.now().toISOString() },
      next: { text: "连通正常，可以开始用 GIX 工具", waiting_on: "none" },
    };
  },
});

/**
 * 65 号 G-7：界面跟上智能体的动作。GIX 没有推送通道，界面每 10 秒和窗口重新获得焦点时调这个，只取最新一条事件的号（一次 max 查询）；
 * 号变了（有人做了事、或库重置了）才整页重读。只给人，不暴露给 MCP。
 */
export const eventCursor = defineTool({
  name: "event_cursor",
  description: "界面用：最新一条事件的号（cursor）和事件数；号变了说明有动静，界面再重读。",
  input: z.object({}),
  readOnly: true,
  actors: ["human"],
  expose: { mcp: false },
  async handler(ctx) {
    const r = await ctx.deps.db.query<{ id: string | null }>("select max(id)::text as id from event");
    return { data: { cursor: r.rows[0]?.id ?? "0" } };
  },
});

export const module = defineModule({ name: "system", owner: "W0", tools: [ping, projectRegister, projectList, projectArchive, projectUnarchive, eventCursor] });
