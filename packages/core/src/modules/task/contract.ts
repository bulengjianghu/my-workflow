import type { IntentView } from "../plan/start.ts";

/**
 * 放行门「当初要做的」读的开工约定（第 17 版 S6、S7、R1；和 P1 的接口约定）。
 * P1 会在任务视图上给 start_contract（确认后的那一份约定）；这条分支上还没有，就退回最新一版 phase=start 档案的 intent.statements，
 * 来历一律按 agent（开工时智能体的理解，你没确认过）。这个字段不落库，合并 P1 后由主会话换成 P1 的实现（决策 P3-D2）。
 */
export interface StartContract {
  status: "confirmed" | "unreviewed" | "revoked" | "pending";
  confirmed_by?: string | null;
  confirmed_at?: string | null;
  goal_line: string;
  items: Array<{ id: string; part: "now" | "goal" | "out" | "done" | "how"; text: string; origin: "you" | "agent" | "ai"; source?: unknown }>;
  /** 退回读取时标出来：from = intent 表示取自开始档案（还没有 P1 的约定） */
  from?: "contract" | "intent";
  version?: number | null;
  at?: string | null;
}

export function startContractOf(v: { start_contract?: StartContract | null }, intent: IntentView | null): StartContract | null {
  if (v.start_contract) return { ...v.start_contract, from: "contract" };
  if (!intent) return null;
  const goal = intent.statements.find((s) => s.part === "goal")?.text ?? intent.statements[0]?.text ?? "";
  return {
    status: "unreviewed",
    goal_line: goal,
    items: intent.statements.map((s, i) => ({ id: `s${i + 1}`, part: s.part, text: s.text, origin: "agent" as const, source: s.source ?? null })),
    from: "intent",
    version: intent.version,
    at: intent.at,
  };
}
