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

export const AskOption = z.object({ id: z.string().min(1), label: z.string().min(1) });

export interface AskInput {
  question: string;
  context?: string;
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
    questions: [{ id: "q", text: i.question, options: i.options ?? [], ...(i.suggestion ? { suggestion: i.suggestion } : {}) }],
    payload: { context: i.context ?? null, why_human: i.why_human, mode: i.mode, before_mr, asked_by: sessionActor, explain_path: explain },
  });
  if (explain) {
    const url = `${explainUrl(deps.config, project.key, taskSlug(task), 0).replace(/\/v0$/, "")}/ask/${card.code}`;
    await w.tx.query("update card set explain_url = $2 where id = $1", [card.id, url]);
    card.explain_url = url;
  }
  return card;
}
