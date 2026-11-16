import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { resolveProject } from "../task/repo.ts";
import { computeStats } from "./service.ts";

/** 统计：六个数（G14）（W3）。只读；页面后做。 */

export const statsTool = defineTool({
  name: "stats",
  description:
    "统计六个数（默认近 90 天）：首轮通过率、每道关（拦下真问题 / 否决率 / 平均等人，分立项 / 方案与验证 / 合入前）、验证花费与复用省下、合入带最终版本证据的比例、漏网数与归因来源占比、绕过次数。全部从事件流水、轮次、卡、证据、判定、门判算，不靠人填。",
  input: z.object({
    project: z.string().optional(),
    days: z.number().int().positive().max(3650).optional().describe("近 N 天，默认 90"),
    since: z.string().datetime({ offset: true }).optional(),
    until: z.string().datetime({ offset: true }).optional(),
  }),
  readOnly: true,
  http: { method: "GET", path: "/api/stats" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const until = i.until ?? new Date(ctx.deps.now().getTime() + 1000).toISOString();
    const since = i.since ?? new Date(Date.parse(until) - (i.days ?? 90) * 86400000).toISOString();
    return { data: { project: p.key, ...(await computeStats(ctx.deps.db, { projectId: p.id, since, until })) } };
  },
});

export const module = defineModule({ name: "stats", owner: "W3", tools: [statsTool] });
