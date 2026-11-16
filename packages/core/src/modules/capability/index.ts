import { z } from "zod";
import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { resolveProject, resolveTask, projectById } from "../task/repo.ts";
import { CAPABILITY_KINDS, capabilityView, listRows, refreshRows, removeCapability, upsertCapability } from "./service.ts";

/** 能力目录（K2，X10）：capabilities（智能体取指南全文）+ capability_upsert / capability_remove / capability_refresh（人登记，不挂 MCP）。 */

const Kind = z.enum(CAPABILITY_KINDS);
const Name = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).describe("能力名，如 ci / remote / local-smoke / human");

export const capabilitiesTool = defineTool({
  name: "capabilities",
  description:
    "这个项目能用哪些验证能力（CI 自动测试 / Remote 真机 / 本机冒烟 / 人工），每条带「怎么用」指南全文（提供方维护，GIX 缓存下发）。" +
    "任务包里只有摘要；要做某类验证前按名字取全文。不含编码规范 / 项目约定（看工程里的 CLAUDE.md）。",
  input: z.object({
    project: z.string().optional(),
    task: z.string().optional().describe("给任务（项目#号）时按任务所在项目"),
    kind: Kind.optional(),
    name: Name.optional(),
  }),
  readOnly: true,
  http: { method: "GET", path: "/api/capabilities" },
  async handler(ctx, i) {
    const p = i.task ? await projectById(ctx.deps.db, (await resolveTask(ctx.deps.db, i.task, i.project)).project_id) : await resolveProject(ctx.deps.db, i.project);
    const rows = await refreshRows(ctx.deps, ctx.actor, await listRows(ctx.deps.db, p.id, i));
    return {
      data: { project: p.key, capabilities: rows.map((r) => capabilityView(p.key, r, true)), count: rows.length },
      next: rows.length ? undefined : { text: i.name ? `项目 ${p.key} 没登记能力 ${i.name}` : `项目 ${p.key} 还没登记能力：人用 gix3 capability add 登记`, waiting_on: "human" },
    };
  },
});

export const capabilityUpsert = defineTool({
  name: "capability_upsert",
  description: "登记 / 更新项目能力：类型、名称、一句话、指南来源（本机 md 绝对路径或 URL）。登记时立即读一次指南并缓存（读不到也登记，记下错误）。只给人 / system。",
  input: z.object({
    project: z.string(),
    kind: Kind,
    name: Name,
    summary: z.string().min(1).max(200).describe("一句话：什么时候用"),
    guide_source: z.string().min(1).describe("指南来源：本机 md 绝对路径或 http(s) 链接（正文由提供方维护）"),
  }),
  actors: ["human", "system"],
  expose: { mcp: false },
  http: { method: "POST", path: "/api/capabilities" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const { row, created } = await runWrite(ctx.deps.db, ctx.actor, { action: "capability.upsert", projectId: p.id, requestId: ctx.requestId }, (w) => upsertCapability(w, ctx.deps, p.id, i));
    return {
      data: { project: p.key, created, ...capabilityView(p.key, row, false) },
      next: { text: `${created ? "已登记" : "已更新"}能力 ${row.name}${row.guide_error ? `；指南没读到：${row.guide_error}` : `（指南 ${row.guide_body?.length ?? 0} 字）`}`, waiting_on: "none" },
    };
  },
});

export const capabilityRemove = defineTool({
  name: "capability_remove",
  description: "删除项目能力登记。只给人 / system。",
  input: z.object({ project: z.string(), name: Name }),
  actors: ["human", "system"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    await runWrite(ctx.deps.db, ctx.actor, { action: "capability.remove", projectId: p.id, requestId: ctx.requestId }, (w) => removeCapability(w, p.id, i.name));
    return { data: { project: p.key, name: i.name, removed: true } };
  },
});

export const capabilityRefresh = defineTool({
  name: "capability_refresh",
  description: "重新读指南正文（不管缓存多新）。不给 name 刷全部。只给人 / system。",
  input: z.object({ project: z.string(), name: Name.optional() }),
  actors: ["human", "system"],
  expose: { mcp: false },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const rows = await refreshRows(ctx.deps, ctx.actor, await listRows(ctx.deps.db, p.id, { name: i.name }), true);
    return { data: { project: p.key, capabilities: rows.map((r) => capabilityView(p.key, r, false)), count: rows.length } };
  },
});

export const module = defineModule({ name: "capability", owner: "W3", tools: [capabilitiesTool, capabilityUpsert, capabilityRemove, capabilityRefresh] });
