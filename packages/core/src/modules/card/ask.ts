import { z } from "zod";
import type { ServiceDeps } from "../../context.ts";
import type { AskMode } from "../../domain/enums.ts";
import { GixError } from "../../tools/result.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { explainUrl, saveExplain, taskSlug } from "../plan/explain.ts";
import { lockTask, projectById, type CardRow } from "../task/repo.ts";
import { createCard } from "./create.ts";

/**
 * 发问卡（K1，X2）：智能体自己认为必须找人时发起，GIX 不规定什么时候问。
 * 题干、选项、建议 + 理由、可附一屏图解、为什么要人、阻塞标记（blocking 我先停下 / proceeding 我先按建议做）。
 */

export const AskOption = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  effect: z.string().max(500).optional().describe("选了它业务上会看到什么（用户 / 运营 / 产品能感知到的变化）"),
  change_cost: z.string().max(500).optional().describe("以后想改成别的选项要付出什么代价"),
});

/** 卡级「能否回退」：can 能不能回头；done_so_far 已经做到哪；rework_if_switch 换选项要返工多少 */
export const AskReversible = z.object({
  can: z.boolean(),
  done_so_far: z.string().max(500).optional(),
  rework_if_switch: z.string().max(500).optional(),
});
export type AskReversible = z.infer<typeof AskReversible>;

/** 选项的业务说明（存 payload.option_notes，键为选项 id；questions 里的选项只留 id / label，保持 CardQuestion 结构不变） */
export type OptionNote = { effect?: string; change_cost?: string };

export interface AskInput {
  question: string;
  context?: string;
  reversible?: AskReversible;
  options?: Array<z.infer<typeof AskOption>>;
  suggestion?: { option: string; reason: string };
  why_human: string;
  mode: AskMode;
  explain_html?: string;
}

export async function createAsk(w: WriteScope, deps: ServiceDeps, taskId: string, i: AskInput, sessionActor: string): Promise<CardRow> {
  const task = await lockTask(w.tx, taskId);
  if (["done", "dropped", "shelved"].includes(task.status)) throw new GixError("task_closed", `${task.code} 已是「${task.status}」`, "关了的任务不发问");
  if (i.mode === "proceeding" && !i.suggestion)
    throw new GixError("bad_input", "「我先按建议做」要给建议项", "suggestion.option 填你先按哪个选项做，reason 写理由；没有建议就用 mode=blocking");
  const project = await projectById(w.tx, task.project_id);
  const before_mr = !(await w.tx.query("select 1 from task_mr where task_id = $1 limit 1", [task.id])).rows.length;
  let explain: string | null = null;
  if (i.explain_html) {
    const n = ((await w.tx.query<{ n: number }>("select count(*)::int as n from card where task_id = $1 and type = 'ask'", [task.id])).rows[0]!.n) + 1;
    const file = await saveExplain(deps.config, project.key, `${taskSlug(task)}-ask`, n, i.explain_html);
    explain = file;
  }
  const card = await createCard(w, {
    projectId: task.project_id,
    taskId: task.id,
    type: "ask",
    subjectType: "ask",
    title: i.question,
    createdAt: deps.now().toISOString(),
    questions: [{ id: "q", text: i.question, options: (i.options ?? []).map((o) => ({ id: o.id, label: o.label })), ...(i.suggestion ? { suggestion: i.suggestion } : {}) }],
    payload: {
      context: i.context ?? null, why_human: i.why_human, mode: i.mode, before_mr, asked_by: sessionActor, explain_path: explain,
      option_notes: optionNotes(i.options ?? []), reversible: i.reversible ?? null,
    },
  });
  if (explain) {
    const url = `${explainUrl(deps.config, project.key, taskSlug(task), 0).replace(/\/v0$/, "")}/ask/${card.code}`;
    await w.tx.query("update card set explain_url = $2 where id = $1", [card.id, url]);
    card.explain_url = url;
  }
  return card;
}

function optionNotes(options: Array<z.infer<typeof AskOption>>): Record<string, OptionNote> {
  const out: Record<string, OptionNote> = {};
  for (const o of options) {
    const n: OptionNote = {};
    if (o.effect?.trim()) n.effect = o.effect.trim();
    if (o.change_cost?.trim()) n.change_cost = o.change_cost.trim();
    if (Object.keys(n).length) out[o.id] = n;
  }
  return out;
}

const sentences = (s: string) => s.split(/[。！？!?；;]|\.(?:\s|$)/).filter((x) => x.trim()).length;

/**
 * 发问卡模板提示（D4，只提示不拒）：blocking 卡缺业务背景 / 选项的「业务上会看到什么」「以后改的代价」/ 能否回退时，
 * 返回一句话告诉智能体补什么；背景超过 3 句也提一下。齐了返回 null。
 */
export function askTemplateHint(i: Pick<AskInput, "mode" | "context" | "options" | "reversible">): string | null {
  const miss: string[] = [];
  const ctx = i.context?.trim();
  if (i.mode === "blocking") {
    if (!ctx) miss.push("context（用业务语言讲清背景，≤ 3 句）");
    const opts = i.options ?? [];
    const noEffect = opts.filter((o) => !o.effect?.trim()).map((o) => o.id);
    const noCost = opts.filter((o) => !o.change_cost?.trim()).map((o) => o.id);
    if (noEffect.length) miss.push(`选项 ${noEffect.join("、")} 的 effect（业务上会看到什么）`);
    if (noCost.length) miss.push(`选项 ${noCost.join("、")} 的 change_cost（以后改的代价）`);
    if (!i.reversible) miss.push("reversible（能否回退：can、已做到哪 done_so_far、换选项要返工多少 rework_if_switch）");
  }
  const tooLong = ctx && sentences(ctx) > 3;
  if (!miss.length && !tooLong) return null;
  const parts: string[] = [];
  if (miss.length) parts.push(`这张停着等的卡人可能看不懂，请补上：${miss.join("；")}`);
  if (tooLong) parts.push("context 超过 3 句，请压到 3 句以内");
  return `${parts.join("。")}（再发一张新卡即可，旧卡不用撤）。`;
}
