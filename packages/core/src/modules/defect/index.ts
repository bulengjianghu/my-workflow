import { z } from "zod";
import { actorText } from "../../domain/actor.ts";
import { defineModule, defineTool } from "../../tools/define.ts";
import { GixError } from "../../tools/result.ts";
import { runWrite } from "../../write/run-write.ts";
import { computeNext } from "../task/next.ts";
import { lockTask, resolveTask, taskById } from "../task/repo.ts";

/** 缺陷方案格子步骤：复现（判据 + 结果 + 场景）→ 根因 → 查来源；复现不了 → 观测中。 */

const Reproduce = z.object({
  step: z.literal("reproduce"),
  criteria: z.string().min(1).describe("判据：什么算复现（如「回前台 3 秒内画面不动算卡住」）"),
  result: z.string().min(1).describe("结果：如「切后台 20 秒 ×10 → 7 次卡住」"),
  scenario: z.string().min(1).describe("场景：设备 / 系统 / 浏览器 / 操作步骤"),
  reproduced: z.boolean().default(true).describe("是否复现了；false 且要等下次出现时改记 observing"),
  evidence_ref: z.string().optional().describe("复现记录位置（Remote runId / 报告路径），可选"),
});
const RootCause = z.object({
  step: z.literal("root_cause"),
  summary: z.string().min(1).describe("根因一句话"),
  location: z.string().optional().describe("位置 file:line"),
  detail: z.string().optional(),
});
const TraceSource = z.object({ step: z.literal("trace_source"), summary: z.string().min(1), chain: z.array(z.string()).optional() });
const Observing = z.object({ step: z.literal("observing"), reason: z.string().min(1).describe("为什么复现不了"), observation: z.string().min(1).describe("加了什么观测、等什么信号") });

export const defectUpdate = defineTool({
  name: "defect_update",
  description: "记缺陷方案格子的一步：reproduce 复现（判据 + 结果 + 场景）/ root_cause 根因 / trace_source 查来源 / observing 观测中（复现不了，加观测等下次出现，不算受阻）。缺陷写方案前必须有根因。",
  input: z.object({ project: z.string().optional(), task: z.string(), update: z.discriminatedUnion("step", [Reproduce, RootCause, TraceSource, Observing]) }),
  async handler(ctx, i) {
    const t0 = await resolveTask(ctx.deps.db, i.task, i.project);
    if (t0.kind !== "defect") throw new GixError("bad_input", `${t0.code} 不是缺陷`, "defect_update 只用于缺陷任务");
    await runWrite(ctx.deps.db, ctx.actor, { action: `defect.${i.update.step}`, projectId: t0.project_id, requestId: ctx.requestId }, async (w) => {
      const t = await lockTask(w.tx, t0.id);
      if (!["plan", "verify_design", "implement"].includes(t.stage)) throw new GixError("bad_stage", `${t.code} 在「${t.stage}」，不记缺陷步骤`, "立项卡确认后（方案格）再记复现与根因");
      const { step, ...body } = i.update;
      await w.tx.query("insert into defect_step(task_id, step, body, created_by) values ($1,$2,$3,$4)", [t.id, step, JSON.stringify(body), actorText(w.actor)]);
      await w.tx.query("update task set sub_status = $2, updated_at = now() where id = $1", [t.id, step]);
      w.emit({ action: `defect.${step}`, projectId: t.project_id, subjectType: "task", subjectId: t.id, payload: { task_id: t.id, task: t.code, ...body } });
    });
    const t = await taskById(ctx.deps.db, t0.id);
    const steps = await ctx.deps.db.query("select step, body, created_by, created_at from defect_step where task_id = $1 order by created_at, id", [t.id]);
    let next = await computeNext(ctx.deps.db, t);
    if (i.update.step === "reproduce") next = { ...next, text: "已记复现；接着找根因（defect_update root_cause）", waiting_on: "agent" };
    if (i.update.step === "root_cause") next = { ...next, text: "已记根因；可以查来源（trace）或直接写方案（plan_submit）", waiting_on: "agent" };
    return { data: { task: t.code, sub_status: t.sub_status, steps: steps.rows }, next };
  },
});

export const module = defineModule({ name: "defect", owner: "W1", tools: [defectUpdate] });
