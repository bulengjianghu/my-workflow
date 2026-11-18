import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { resolveProject } from "../task/repo.ts";
import { computeStats } from "./service.ts";

/** 统计：六个数（G14 → K2 X15 改口径）（W3）。只读；只出接口。 */

export const statsTool = defineTool({
  name: "stats",
  expose: { mcp: false }, // 精简改造：只给人（CLI / HTTP 照旧）
  description:
    "统计六个数（默认近 90 天）：首轮过门率、有证据的合入比例、验证复用省下的花费、漏网缺陷（归因来源占比）、绕过次数、问人与打回（方案期问过人的比例 vs 合入时被要改的比例），另给每任务耗时 / 花费分布。全部从事件流水、执行段、卡、证据、判定、门判、执行记录算，不靠人填。",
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
    return { data: { project: p.key, ...(await computeStats(ctx.deps.db, { projectId: p.id, since, until }, { remoteRunCny: ctx.deps.config.pricing?.remoteRunCny ?? null, pricing: ctx.deps.config.pricing, now: ctx.deps.now().toISOString() })) } };
  },
});

export const module = defineModule({ name: "stats", owner: "W3", tools: [statsTool] });
