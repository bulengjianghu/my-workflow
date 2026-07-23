import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

interface ClosureEvidence {
  readonly status: string;
  readonly topLevelStates: readonly string[];
  readonly terminalStates: readonly string[];
  readonly transitions: readonly (readonly [string, string])[];
  readonly pendingEffectKinds: readonly string[];
  readonly canonicalTestVector: {
    readonly canonicalJson: string;
    readonly digest: string;
    readonly domainPrefix: string;
  };
  readonly semanticChange: boolean;
}

const evidencePath = fileURLToPath(
  new URL('./evidence/2026-07-23-contract-closure.passed.json', import.meta.url),
);

async function loadEvidence(): Promise<ClosureEvidence> {
  return JSON.parse(await readFile(evidencePath, 'utf8')) as ClosureEvidence;
}

describe('V0.4 state and contract closure', () => {
  test('covers every non-terminal state and closes every terminal state', async () => {
    const evidence = await loadEvidence();
    const expectedStates = [
      'Preparing',
      'Running',
      'WaitingForUser',
      'Finalizing',
      'Completed',
      'Failed',
      'Cancelled',
      'Interrupted',
    ];
    expect(evidence.status).toBe('passed');
    expect(new Set(evidence.topLevelStates)).toEqual(new Set(expectedStates));
    const outgoing = new Set(evidence.transitions.map(([from]) => from));
    for (const state of evidence.topLevelStates) {
      expect(outgoing.has(state)).toBe(!evidence.terminalStates.includes(state));
    }
    for (const [from, to] of evidence.transitions) {
      expect(evidence.topLevelStates).toContain(from);
      expect(evidence.topLevelStates).toContain(to);
      expect(evidence.terminalStates).not.toContain(from);
    }
  });

  test('defines recovery for every frozen pending effect kind', async () => {
    const evidence = await loadEvidence();
    expect(new Set(evidence.pendingEffectKinds)).toEqual(
      new Set([
        'prepare_worktree',
        'start_process',
        'cancel_process',
        'write_artifact',
        'checkpoint',
        'collaboration_delivery',
        'delivery',
        'gate',
        'finalize',
      ]),
    );
  });

  test('freezes the canonical serialization and domain-separated hash vector', async () => {
    const evidence = await loadEvidence();
    const vector = evidence.canonicalTestVector;
    const digest = createHash('sha256')
      .update(`${vector.domainPrefix}${vector.canonicalJson}`)
      .digest('hex');
    expect(vector.digest).toBe(`sha256:${digest}`);
    expect(evidence.semanticChange).toBe(false);
  });

  test('keeps approved documents synchronized with the frozen closure', async () => {
    const [scheduler, technology] = await Promise.all([
      readFile(resolve('docs/design/执行流程调度核心模块设计.md'), 'utf8'),
      readFile(resolve('docs/arch/技术选型.md'), 'utf8'),
    ]);
    expect(scheduler).toContain('### 4.1 人工决策与失败策略');
    expect(scheduler).toContain('### 6.2 顶层运行状态转移矩阵');
    expect(scheduler).toContain('### 8.1 Gate 契约');
    expect(scheduler).toContain('### 8.2 PendingEffect 与恢复契约');
    expect(scheduler).toContain('### 8.3 Canonical serialization、hash 与迁移');
    expect(technology).toContain('### 6.1 V0 冻结支持边界');
    expect(technology).toContain('首版拒绝含 LFS filter 的仓库');
  });
});
