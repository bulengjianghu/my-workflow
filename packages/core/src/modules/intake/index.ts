import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectById, resolveProject, taskRef } from "../task/repo.ts";
import { computeNext } from "../task/next.ts";
import { resolveExplain } from "../plan/explain.ts";
import { IntakeInput, intakeDraft } from "./service.ts";
import { checkIntent } from "../plan/intent-lint.ts";
import { lintUpper, upperText } from "../plan/start.ts";

/** 立项：intake_draft（K1：只用于没 issue 的线索）。 */
export const intakeDraftTool = defineTool({
  name: "intake_draft",
  description:
    "给还没有 issue 的线索立项（先看过代码）：合并 / 拆分线索、整合结论、范围（做什么 / 不做什么）、轻重缓急、依赖，生成立项卡等人确认；确认后 GIX 建 issue 并按 issue 建任务。" +
    "可带 intent 任务模型（同 plan_submit phase=start）：立项卡分「要不要做」和「任务模型」两块，建成任务后自动成为第一版开始档案。" +
    "一批线索全部已决定做 / 人明说就做 / 严重或线上回归缺陷：不出卡，直接建 issue + 任务（混批里只要有一条没决定做，照样出卡，已决定的在卡上标出来）。线索其实已有 issue（issue.mode=link）：那个 issue 还没任务就按它建任务、不出卡；已经有任务（在做）就把线索并入它（同 lead_merge：线索已并入、范围追加 scope.do、通知做的智能体）。立项卡被「要改」后带 card 重写（旧卡自动作废）。" +
    "攒批：返回 batch_candidates（同主题 / 提到同一块代码、还没并进来的待立项线索），小事尽量并成一批（leads 加上重交），但一批别大到难审难回退。" +
    "画不画看任务特征，满足任一条就附一张任务说明图（explain_html 或 explain_path，二选一，直接显示在立项卡三句人话下面）：有先后顺序或兜底链、两个以上参与方或环节、并发 / 重试 / 加锁、合并了多条线索、要人拍方向题、改界面布局（画改前改后对比）；一条都不满足才不画，并在 intent.no_explain 写一句为什么。",
  input: IntakeInput,
  http: { method: "POST", path: "/api/intake" },
  async handler(ctx, i) {
    const p0 = await resolveProject(ctx.deps.db, i.project);
    const batchText = (o: { batch_candidates: Array<{ code: string; why: string }>; batch_note: string | null }) =>
      `${o.batch_candidates.length ? `。还有同主题的待立项线索 ${o.batch_candidates.map((c) => `${c.code}（${c.why}）`).join("、")}：是同一批小事就并进来（leads 加上${i.card ? "" : "，出卡前可重交"}），但别大到难审难回退` : ""}${o.batch_note ? `。${o.batch_note}` : ""}`;
    const ex = await resolveExplain(i);
    // 任务模型核对（IQ）：agent 缺理由硬拒；出处 / 术语只提示，结果存进卡上的任务模型
    const iq = i.intent ? await checkIntent(ctx.deps, p0.id, i.intent) : null;
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "intake.draft", projectId: p0.id, requestId: ctx.requestId }, (w) =>
      intakeDraft(w, ctx.deps, iq ? { ...i, intent: iq.intent } : i, ex?.html ?? null, iq?.lint ?? null),
    );
    const intent_lint = iq?.lint ?? null;
    // gix#10017：上层指回的编号在不在（立项时还没有检查项：C 编号认「怎么算做到」里写过的 Cn：）；只提示
    const upper_lint = iq ? lintUpper(iq.intent, null) : null;
    const ut = upper_lint ? upperText(upper_lint) : null;
    if (ut) out.intent_hint = [out.intent_hint, ut].filter(Boolean).join(" ");
    if (out.card)
      return {
        data: {
          card: out.card.code as string | null, task: null as string | null, skipped_reason: null as string | null, split_leads: out.split_leads, issue: null as { iid: number; url: string | null } | null,
          start_version: null as number | null, intent_hint: out.intent_hint, intent_lint, upper_lint, explain_url: (out.card.explain_url as string | null) ?? null,
          batch_candidates: out.batch_candidates, batch_note: out.batch_note, merged_into: null as { task: string; added: string[] } | null, back: null as { task: string; card: string } | null,
          explain_note: null as string | null,
        },
        next: { text: `已出立项卡 ${out.card.code}，等人确认；确认后 GIX 建 issue 并建任务${i.intent ? "，任务模型写成第一版开始档案" : ""}${out.intent_hint ? `。提示：${out.intent_hint}` : ""}${batchText(out)}`, waiting_on: "human", command: `gix3 card ${out.card.code}` },
      };
    const p = await projectById(ctx.deps.db, out.task!.project_id);
    const ref = taskRef(p.key, out.task!);
    // gix#10018（L-45）：带的说明图没存下来时明说，不让图悄悄丢掉
    const explainText = out.explain_note ? `。注意：${out.explain_note}` : "";
    return {
      data: {
        card: null, task: ref, skipped_reason: out.skipped_reason, split_leads: out.split_leads, issue: out.issue, start_version: out.start_version, intent_hint: out.intent_hint, intent_lint, upper_lint, explain_url: null as string | null,
        batch_candidates: out.batch_candidates, batch_note: out.batch_note, merged_into: out.merged_into,
        /** P4：指向的任务已开工 → 没并，在它上面发了回开始门提案（等人授权） */
        back: out.back ?? null,
        explain_note: out.explain_note,
      },
      next: {
        ...(await computeNext(ctx.deps.db, out.task!)),
        ...(out.back ? { waiting_on: "human" as const, command: `gix3 card ${out.back.card}` } : {}),
        text: out.back
          ? `${out.skipped_reason}${explainText}${batchText(out)}`
          : out.merged_into
          ? `${out.skipped_reason}；正在做的智能体会在新动静里收到${explainText}${batchText(out)}`
          : `已建任务 ${ref}（${out.skipped_reason}）${out.start_version ? `；任务模型已写成开始档案 v${out.start_version}` : ""}${explainText}${out.intent_hint ? `。提示：${out.intent_hint}` : ""}${batchText(out)}`,
      },
    };
  },
});

export const module = defineModule({ name: "intake", owner: "W1", tools: [intakeDraftTool] });
