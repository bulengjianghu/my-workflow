import { defineModule, defineTool } from "../../tools/define.ts";
import { runWrite } from "../../write/run-write.ts";
import { projectById, resolveProject, taskRef } from "../task/repo.ts";
import { computeNext } from "../task/next.ts";
import { resolveExplain } from "../plan/explain.ts";
import { IntakeInput, intakeDraft } from "./service.ts";
import { questionLengthLint, questionLengthText } from "./question-lint.ts";
import { buildLegend } from "../plan/legend.ts";
import { checkIntent } from "../plan/intent-lint.ts";
import { INTENT_MCP_SLIM, lintUpper, upperText } from "../plan/start.ts";
import { mergeSlim, prefixSlim } from "../../tools/publish.ts";

/** 第三轮 S3：返回里的档（给智能体：判成哪档、为什么） */
const tierBrief = (t: unknown) => {
  const x = t as { level?: string; reasons?: string[] } | undefined;
  return x?.level ? { level: x.level, reasons: x.reasons ?? [] } : null;
};
const tierNext = (t: unknown) => {
  const x = t as { level?: string; reasons?: string[] } | undefined;
  if (!x?.level) return "";
  return x.level === "small" ? "（GIX 判小档：卡上只摆三句人话、怎么验收、不做什么）" : `（GIX 判标准档：${(x.reasons ?? []).join("；")}；按小档写的草稿要补全任务模型，带 card 重写）`;
};

/** 立项：intake_draft（K1：只用于没 issue 的线索）。 */
export const intakeDraftTool = defineTool({
  name: "intake_draft",
  description:
    "给还没有 issue 的线索写立项草稿：合并 / 拆分线索、整合结论、范围、轻重缓急、依赖，可带任务模型 intent（同 plan_submit phase=start）、检查项草案 checks 和任务说明图（explain_html / explain_path 二选一）；生成立项卡等人确认（立项卡就是开始门：条文、结构条文、怎么验收都在卡上），确认后 GIX 建 issue 和任务，任务模型成为第一版开始档案，检查项建好并进基线。" +
    "不出卡直接建的情形（一批线索全部已决定做——混批里有一条没决定照样出卡 / 人明说就做 / 严重或线上回归）、指向已有 issue（issue.mode=link，已在做就并入）、重写被退回的卡（带 card）、攒批（返回 batch_candidates）、画不画图，见技能 gix-intake。",
  input: IntakeInput,
  // 瘦身 S1：intent 与 plan_submit 共用一份精简说明（写法见 gix-claim/intake-model.md）
  // 第二轮 R1：检查项草案每项同 checks_upsert 的 checks[] 一项，公布成宽松对象数组（服务端照旧用 CheckInput 校验）
  mcpSchema: mergeSlim(prefixSlim("intent", INTENT_MCP_SLIM), {
    loose: { checks: "检查项草案（改结构或有明确验收时必带）：每项同 checks_upsert 的 checks[] 一项（name、category、criteria、run……），不填 code；立项卡「怎么验收」逐条列出，人确认后建成 C1.. 并拍进基线" },
  }),
  http: { method: "POST", path: "/api/intake" },
  async handler(ctx, i) {
    const p0 = await resolveProject(ctx.deps.db, i.project);
    const batchText = (o: { batch_candidates: Array<{ code: string; why: string }>; batch_note: string | null }) =>
      `${o.batch_candidates.length ? `。还有同主题的待立项线索 ${o.batch_candidates.map((c) => `${c.code}（${c.why}）`).join("、")}：是同一批小事就并进来（leads 加上${i.card ? "" : "，出卡前可重交"}），但别大到难审难回退` : ""}${o.batch_note ? `。${o.batch_note}` : ""}`;
    const ex = await resolveExplain(i);
    // 任务模型核对（IQ）：agent 缺理由硬拒；出处 / 术语只提示，结果存进卡上的任务模型
    const iq = i.intent ? await checkIntent(ctx.deps, p0.id, i.intent) : null;
    // 第三轮 S2：落点图例在写事务外先查好（调架构台 arch summary，查不到只显示名字），存进立项卡
    const legend = i.intent?.structure ? await buildLegend(ctx.deps, p0.key, i.intent.structure) : null;
    const out = await runWrite(ctx.deps.db, ctx.actor, { action: "intake.draft", projectId: p0.id, requestId: ctx.requestId }, (w) =>
      intakeDraft(w, ctx.deps, iq ? { ...i, intent: iq.intent } : i, ex?.html ?? null, iq?.lint ?? null, { legend }),
    );
    const intent_lint = iq?.lint ?? null;
    // gix#10017：上层指回的编号在不在（立项时还没有检查项：C 编号认「怎么算做到」里写过的 Cn：）；只提示
    // 第二轮 R1：带了检查项草案时，C 编号按草案顺序（C1..）核
    const upper_lint = iq ? lintUpper(iq.intent, i.checks?.length ? i.checks.map((_, k) => `C${k + 1}`) : null) : null;
    const ut = upper_lint ? upperText(upper_lint) : null;
    if (ut) out.intent_hint = [out.intent_hint, ut].filter(Boolean).join(" ");
    // 第三轮 S1-a：拍板题超长只提醒（有卡时才有意义：不出卡直接建的不出题）
    const question_lint = out.card ? questionLengthLint(i.questions) : [];
    const qt = questionLengthText(question_lint);
    if (qt) out.intent_hint = [out.intent_hint, qt].filter(Boolean).join(" ");
    if (out.card)
      return {
        data: {
          card: out.card.code as string | null, task: null as string | null, skipped_reason: null as string | null, split_leads: out.split_leads, issue: null as { iid: number; url: string | null } | null,
          start_version: null as number | null, intent_hint: out.intent_hint, intent_lint, upper_lint, explain_url: (out.card.explain_url as string | null) ?? null,
          batch_candidates: out.batch_candidates, batch_note: out.batch_note, merged_into: null as { task: string; added: string[] } | null, back: null as { task: string; card: string } | null,
          explain_note: null as string | null,
          ...(question_lint.length ? { question_lint } : {}),
          // 第三轮 S3：GIX 判的档（小档 / 标准档 + 理由）；没出卡直接建的不出这个键
          ...(tierBrief(out.card.payload.tier) ? { tier: tierBrief(out.card.payload.tier)! } : {}),
        },
        next: { text: `已出立项卡 ${out.card.code}${tierNext(out.card.payload.tier)}，等人确认；确认后 GIX 建 issue 并建任务${i.intent ? "，任务模型写成第一版开始档案" : ""}${out.intent_hint ? `。提示：${out.intent_hint}` : ""}${batchText(out)}`, waiting_on: "human", command: `gix3 card ${out.card.code}` },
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
