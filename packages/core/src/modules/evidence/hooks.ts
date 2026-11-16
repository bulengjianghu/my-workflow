import type { Queryable } from "../../db/pool.ts";
import { missingByRule as w1MissingByRule } from "../rule/service.ts";

/**
 * W2 的注入点（决策 W0-D10、W2-D3）：
 * - missingByRule：规则缺项，默认即 W1 rule 模块正式的 missingByRule（只取合入前规则；决策 W3-D1）。
 * K1（X11）：测试指纹变了不再出卡（原 onTestChanged 删除），只记事件 evidence.test_changed，审阅页标「要你留意」。
 */

export interface MissingRuleItem {
  category: string;
  scenario?: string | null;
  rule_id?: string | null;
  reason: string;
}

export interface W2Hooks {
  missingByRule: (q: Queryable, taskId: string, opts?: { changedPaths?: readonly string[] }) => Promise<MissingRuleItem[]>;
}

/** W1 正式守下限，合入门只看「合入前」规则的缺项 */
export const preMergeMissingByRule = async (q: Queryable, taskId: string, opts: { changedPaths?: readonly string[] } = {}): Promise<MissingRuleItem[]> =>
  (await w1MissingByRule(q, taskId, opts)).filter((m) => m.run_when === "pre_merge");

const defaults = (): W2Hooks => ({ missingByRule: preMergeMissingByRule });
let hooks: W2Hooks = defaults();

export const w2Hooks = (): W2Hooks => hooks;
export function setW2Hooks(h: Partial<W2Hooks>): void {
  hooks = { ...hooks, ...h };
}
export function resetW2Hooks(): void {
  hooks = defaults();
}
