import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { resolveProject, taskById } from "../task/repo.ts";
import { computeNext } from "../task/next.ts";
import { IntakeInput, intakeDraft } from "./service.ts";

/** 立项：intake_draft（G1）。 */
export const intakeDraftTool = defineTool({
  name: "intake_draft",
  description:
    "给线索立项（先看过代码）：合并 / 拆分线索、整合结论、范围（做什么 / 不做什么）、轻重缓急、档位建议（规则档 → 建议档，只升不降，上调写理由）、依赖、issue 处理（新建或关联已有 #n），生成立项卡等人确认。" +
    "线索已决定做 / 严重或线上回归缺陷 / 关联的 issue 已排期 / 极小档时跳过立项卡，直接建任务进方案格（返回 skipped=true 与原因）。立项卡被「要改」后带 task 重写。",
  input: IntakeInput,
  http: { method: "POST", path: "/api/intake" },
  async handler(ctx, i) {
    const p = await resolveProject(ctx.deps.db, i.project);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "intake.draft", projectId: p.id, requestId: ctx.requestId }, (w) => intakeDraft(w, ctx.deps, i));
    const task = await taskById(ctx.deps.db, out.task.id);
    return {
      data: { task: task.code, title: task.title, stage: task.stage, tier: task.tier, rule_tier: task.rule_tier, skipped: out.skipped, skipped_reason: out.skipped_reason, card: out.card?.code ?? null, split_leads: out.split_leads, issue: out.issue },
      next: await computeNext(ctx.deps.db, task),
    };
  },
});

export const module = defineModule({ name: "intake", owner: "W1", tools: [intakeDraftTool] });
