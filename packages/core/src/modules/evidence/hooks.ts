import type { Queryable } from "../../db/pool.ts";
import type { WriteScope } from "../../write/run-write.ts";
import { missingByRule as w1MissingByRule } from "../rule/service.ts";

/**
 * W2 留给主会话接线的注入点（决策 W0-D10、W2-D3）。W2 不 import W1；W1/W2 合并后主会话调 setW2Hooks 接上：
 * - onTestChanged：测试指纹变了 → 由 W1 card 模块出「测试有改动」验证卡（同一事务里，w 可直接写卡）。
 * - missingByRule：规则缺项，默认即 W1 rule 模块正式的 missingByRule（只取合入前规则；W3 接线后删了 W2 的最小桩，决策 W3-D1）。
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
  missingByRule: (q: Queryable, taskId: string, opts?: { changedPaths?: readonly string[] }) => Promise<MissingRuleItem[]>;
}

/** W1 正式守下限，合入门只看「合入前」规则的缺项 */
export const preMergeMissingByRule = async (q: Queryable, taskId: string, opts: { changedPaths?: readonly string[] } = {}): Promise<MissingRuleItem[]> =>
  (await w1MissingByRule(q, taskId, opts)).filter((m) => m.run_when === "pre_merge");

const defaults = (): W2Hooks => ({ onTestChanged: async () => {}, missingByRule: preMergeMissingByRule });
let hooks: W2Hooks = defaults();

export const w2Hooks = (): W2Hooks => hooks;
export function setW2Hooks(h: Partial<W2Hooks>): void {
  hooks = { ...hooks, ...h };
}
export function resetW2Hooks(): void {
  hooks = defaults();
}
