import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectById, resolveProject, taskRef } from "../task/repo.ts";
import { computeNext } from "../task/next.ts";
import { resolveExplain } from "../plan/explain.ts";
import { IntakeInput, intakeDraft } from "./service.ts";

/** 立项：intake_draft（K1：只用于没 issue 的线索）。 */
export const intakeDraftTool = defineTool({
  name: "intake_draft",
  description:
    "给还没有 issue 的线索立项（先看过代码）：合并 / 拆分线索、整合结论、范围（做什么 / 不做什么）、轻重缓急、依赖，生成立项卡等人确认；确认后 GIX 建 issue 并按 issue 建任务。" +
    "可带 intent 任务模型（同 plan_submit phase=start）：立项卡分「要不要做」和「任务模型」两块，建成任务后自动成为第一版开始档案。" +
    "线索已决定做 / 人明说就做 / 严重或线上回归缺陷：不出卡，直接建 issue + 任务。线索其实已有 issue（issue.mode=link）：直接按那个 issue 建任务、不出卡（已有 issue 也可直接 task_open / task_claim）。立项卡被「要改」后带 card 重写（旧卡自动作废）。" +
    "讲一条流程 / 涉及多个环节 / 合并了多条线索时，附一张任务说明图（explain_html 或 explain_path，二选一），显示在立项卡一句话下面；单点小缺陷不画。",
  input: IntakeInput,
  http: { method: "POST", path: "/api/intake" },
  async handler(ctx, i) {
    const p0 = await resolveProject(ctx.deps.db, i.project);
    const ex = await resolveExplain(i);
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "intake.draft", projectId: p0.id, requestId: ctx.requestId }, (w) => intakeDraft(w, ctx.deps, i, ex?.html ?? null));
    if (out.card)
      return {
        data: {
          card: out.card.code as string | null, task: null as string | null, skipped_reason: null as string | null, split_leads: out.split_leads, issue: null as { iid: number; url: string | null } | null,
          start_version: null as number | null, intent_hint: out.intent_hint, explain_url: (out.card.explain_url as string | null) ?? null,
        },
        next: { text: `已出立项卡 ${out.card.code}，等人确认；确认后 GIX 建 issue 并建任务${i.intent ? "，任务模型写成第一版开始档案" : ""}${out.intent_hint ? `。提示：${out.intent_hint}` : ""}`, waiting_on: "human", command: `gix3 card ${out.card.code}` },
      };
    const p = await projectById(ctx.deps.db, out.task!.project_id);
    const ref = taskRef(p.key, out.task!);
    return {
      data: { card: null, task: ref, skipped_reason: out.skipped_reason, split_leads: out.split_leads, issue: out.issue, start_version: out.start_version, intent_hint: out.intent_hint, explain_url: null as string | null },
      next: { ...(await computeNext(ctx.deps.db, out.task!)), text: `已建任务 ${ref}（${out.skipped_reason}）${out.start_version ? `；任务模型已写成开始档案 v${out.start_version}` : ""}${out.intent_hint ? `。提示：${out.intent_hint}` : ""}` },
    };
  },
});

export const module = defineModule({ name: "intake", owner: "W1", tools: [intakeDraftTool] });
