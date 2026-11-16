import type { Queryable } from "../../db/pool.ts";
import type { WriteScope } from "../../write/run-write.ts";

/**
 * W2 留给主会话接线的注入点（决策 W0-D10、W2-D3）。W2 不 import W1；W1/W2 合并后主会话调 setW2Hooks 接上：
 * - onTestChanged：测试指纹变了 → 由 W1 card 模块出「测试有改动」验证卡（同一事务里，w 可直接写卡）。
 * - missingByRule：规则缺项（W1 rule 模块的 missingByRule(taskId)）；默认用 gate/missing-by-rule.ts 的最小实现。
 */
export interface TestChangedInfo {
  projectId: string;
  taskId: string;
  checkId: string;
  checkCode: string;
  oldFingerprint: string;
  newFingerprint: string;
  /** 在哪个提交上看到的新指纹 */
  commit: string;
  files: Array<{ path: string; content_sha256: string | null }>;
}

export interface MissingRuleItem {
  category: string;
  scenario?: string | null;
  rule_id?: string | null;
  reason: string;
}

export interface W2Hooks {
  onTestChanged(w: WriteScope, info: TestChangedInfo): Promise<void>;
  /** null = 用默认最小实现 */
  missingByRule: ((q: Queryable, taskId: string) => Promise<MissingRuleItem[]>) | null;
}

const defaults = (): W2Hooks => ({ onTestChanged: async () => {}, missingByRule: null });
let hooks: W2Hooks = defaults();

export const w2Hooks = (): W2Hooks => hooks;
export function setW2Hooks(h: Partial<W2Hooks>): void {
  hooks = { ...hooks, ...h };
}
export function resetW2Hooks(): void {
  hooks = defaults();
}
