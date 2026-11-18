import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectList, projectRegister } from "./project.ts";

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

export const module = defineModule({ name: "system", owner: "W0", tools: [ping, projectRegister, projectList] });
