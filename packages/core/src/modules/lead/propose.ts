import type { ServiceDeps } from "../../context.ts";
import type { Queryable } from "../../db/pool.ts";
import type { Lead, Project } from "../../domain/entities.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { openBack } from "../plan/back.ts";
import { startContractOf } from "../plan/contract.ts";
import { taskRef, type CardRow, type TaskRow } from "../task/repo.ts";
import { assertMergeable, scopeItemOf } from "./merge.ts";

/**
 * 线索并入一个已开工的任务（第 17 版 M3；P2-D9；P4 把 intake_draft link 也接上）：并入等于扩大它的范围，
 * GIX 不直接并，而是在那个任务上发一笔回开始门的提案（③ 范围或内容变了），人授权「并入」后才走 mergeLeadsIntoTask。
 * lead_merge 和 intake_draft（issue.mode=link 指向已有在做任务）共用这一条。
 */

/** 已开工 = 有开工约定（确认过的，或开工时智能体的理解、没人看过）且任务还在进行中；开始门还在确认的直接并进开始档案 */
export async function mergeNeedsProposal(q: Queryable, t: Pick<TaskRow, "id" | "status">): Promise<boolean> {
  if (t.status !== "open") return false;
  const c = await startContractOf(q, t.id);
  return !!c && (c.status === "confirmed" || c.status === "unreviewed");
}

export async function proposeLeadMerge(
  w: WriteScope,
  deps: ServiceDeps,
  p: Project,
  t: TaskRow,
  leads: Lead[],
  o: { scopeDo?: string[]; askedBy: string; ownCard?: string | null; via?: string },
): Promise<CardRow> {
  const ref = taskRef(p.key, t);
  const scopeDo = (o.scopeDo?.length ? o.scopeDo : leads.map(scopeItemOf)).map((x) => x.trim()).filter(Boolean);
  await assertMergeable(w, p, leads, o.ownCard ?? null);
  return openBack(
    w,
    deps,
    t,
    {
      case: "scope",
      title: `把 ${leads.map((l) => l.code).join("、")} 并入 ${ref}：范围要加 ${scopeDo.length} 条`,
      targets: [],
      situation:
        `${leads.map((l) => `${l.code} 原话：「${l.text}」${l.conclusion ? `（当前结论：${l.conclusion}）` : ""}`).join("；")}。` +
        `${o.via ? `${o.via}，` : ""}并进来会给 ${ref}「${t.title}」追加范围：${scopeDo.join("；")}。这会改写它开工约定里你看得见的范围，所以要你授权；授权前 ${ref} 照原约定做。`,
      options: [
        { id: "A", label: "并入这个任务", effect: `${ref} 的范围变大，正在做的智能体按授权后的约定做；线索标「已并入」`, pros: "一次做完，不用另排", cons: `${ref} 变大、合入可能晚一些`, after: scopeDo.map((x) => `做完：${x}`).join("；"), edits: scopeDo.map((x) => ({ mode: "add" as const, part: "goal" as const, text: x })), merge_lead: true },
        { id: "B", label: "不并入，线索留着待立项", effect: `${ref} 照原约定做；线索仍待立项，以后单独立项或并到别处`, pros: `${ref} 不变大`, cons: "这件事要另排", after: `（不变）${ref} 的范围照原约定`, edits: [], merge_lead: false },
      ],
      wrong_cost: "两种都能撤回：没合入前可以再发一笔提案改回；并错了在线索页把线索移出（也要回开始门）",
      suggestion: { option: "B", reason: "第 17 版：范围外的新问题默认记成线索另做，不顺手扩大在做的任务；除非这件事和它离不开" },
    },
    { askedBy: o.askedBy, lead: { leads: leads.map((l) => l.code), scope_do: scopeDo } },
  );
}
