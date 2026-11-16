import type { Queryable } from "../../db/pool.ts";
import type { Next } from "../../tools/result.ts";
import { dependencies, pendingCards, type TaskRow } from "./repo.ts";

/** G13 下一步：一句话 + 等谁 + 可复制指令。所有写操作返回前按任务现状算一次。 */

export const CARD_TYPE_LABEL: Record<string, string> = {
  intake: "立项卡",
  plan: "方案卡",
  verify: "验证卡",
  plan_verify: "方案与验证卡",
  attribution: "归因卡",
  approval: "审批卡",
  bypass: "绕过卡",
};

export const claimCommand = (code: string) => `领取 GIX 任务 ${code}`;

/** 当前阶段领取后干什么（轮次说明） */
/**
 * hadImplementRound：做过实现 / 修复 / 返工轮且已登记过合入请求（F3-D1：没登记合入请求时，
 * 再领仍是实现 / 修复的继续，不叫返工）。
 */
export function roundLabelOf(t: Pick<TaskRow, "stage" | "kind">, hadImplementRound = false, continuing = false): string | null {
  switch (t.stage) {
    case "intake":
      return "立项草稿";
    case "plan":
      return t.kind === "defect" ? "复现、根因与方案" : "方案与验证设计";
    case "verify_design":
      return "验证设计";
    case "implement":
      return hadImplementRound ? "返工" : `${t.kind === "defect" ? "修复" : "实现"}${continuing ? "，继续" : ""}`;
    case "review_verify":
      return "返工";
    default:
      return null;
  }
}

export async function computeNext(q: Queryable, t: TaskRow): Promise<Next> {
  const cards = await pendingCards(q, t.id);
  if (cards.length > 0) {
    const c = cards[0]!;
    const more = cards.length > 1 ? `（共 ${cards.length} 张）` : "";
    return { text: `等人确认 ${c.code} ${CARD_TYPE_LABEL[c.type] ?? c.type}：${c.title}${more}`, waiting_on: "human", command: `gix3 card ${c.code}` };
  }
  if (["done", "dropped"].includes(t.stage)) return { text: t.stage === "done" ? `${t.code} 已完成` : `${t.code} 不做了`, waiting_on: "none" };
  if (t.stage === "shelved") return { text: `${t.code} 先放着；要重启时重新立项`, waiting_on: "human" };
  if (t.sub_status === "observing") return { text: `${t.code} 观测中：已加观测，等下次出现再复现`, waiting_on: "evidence" };
  const r = await q.query<{ n: number; kind: string; actor: string; expires_at: string }>(
    "select n, kind, actor, expires_at from round where task_id = $1 and ended_at is null",
    [t.id],
  );
  const active = r.rows[0];
  if (active) return { text: `智能体在做：${t.code} 第 ${active.n} 轮（${active.actor}），${active.expires_at} 前要汇报或续期`, waiting_on: "agent" };
  if (["merge", "accept"].includes(t.stage)) return { text: `${t.code} 等合入后验收项的证据`, waiting_on: "evidence" };
  const prev = await q.query<{ n: number; implemented: boolean; has_mr: boolean }>(
    `select coalesce(max(n), 0)::int as n, coalesce(bool_or(kind in ('implement','fix','rework')), false) as implemented,
            exists(select 1 from task_mr where task_id = $1) as has_mr from round where task_id = $1`,
    [t.id],
  );
  const { implemented, has_mr } = prev.rows[0] ?? { implemented: false, has_mr: false };
  const label = roundLabelOf(t, implemented && has_mr, implemented && !has_mr);
  if (!label) return { text: `${t.code} 当前阶段 ${t.stage}`, waiting_on: "none" };
  const deps = (await dependencies(q, t.id)).filter((d) => !d.merged);
  const depNote = deps.length ? ` · 依赖 ${deps.map((d) => d.code).join("、")} 还没合入` : "";
  const n = (prev.rows[0]?.n ?? 0) + 1;
  if (t.stage === "review_verify")
    return { text: `${t.code} 等证据与合入门；审核发现范围内问题时领取第 ${n} 轮（返工）${depNote}`, waiting_on: "evidence", command: claimCommand(t.code) };
  return { text: `下一步：在智能体里领取 ${t.code} 第 ${n} 轮（${label}）${depNote}`, waiting_on: "agent", command: claimCommand(t.code) };
}
