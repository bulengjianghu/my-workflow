import { canonicalHash } from '@my-workflow/core';

import type { DesktopUtilityCompositionDependencies } from './composition.js';

type JsonRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

export function createFixtureRuntimeDependencies(input: {
  readonly senderPolicy: { isAllowed(senderId: number): boolean };
}): DesktopUtilityCompositionDependencies {
  const utilityOwnerId = 'utility:desktop:e2e-fixture';
  const revisions: Record<string, JsonRecord> = {};
  const owners: Record<string, string> = {};
  const runs: Record<string, JsonRecord> = {};
  let sequence = 0;
  const nextId = (kind: string): string => `${kind}:desktop:${++sequence}`;
  return {
    utilityOwnerId,
    senderPolicy: input.senderPolicy,
    runOwnership: {
      async claim(runId, ownerId) {
        if (owners[runId] !== undefined && owners[runId] !== ownerId) {
          throw new Error('run ownership conflict');
        }
        owners[runId] = ownerId;
      },
      async assertOwned(runId, ownerId) {
        if (owners[runId] !== ownerId) throw new Error('RUN_NOT_OWNED');
      },
    },
    definition: {
      async validate(value) {
        const nodes = record(record(value).definition).nodes;
        const issues = Array.isArray(nodes) && nodes.length > 0
          ? []
          : [{ path: ['nodes'], message: 'at least one node is required' }];
        return { valid: issues.length === 0, issues };
      },
      async createRevision(value) {
        const definition = structuredClone(record(record(value).definition));
        const body = {
          ...definition,
          schemaVersion: '1',
          id: nextId('revision'),
          createdAt: new Date().toISOString(),
        };
        const revision = {
          ...body,
          contentHash: canonicalHash(body, '1'),
        };
        revisions[String(revision.id)] = revision;
        return structuredClone(revision);
      },
      async getRevision(value) {
        const revision = revisions[String(record(value).revisionId ?? '')];
        if (revision === undefined) throw new Error('definition revision not found');
        return structuredClone(revision);
      },
    },
    run: {
      async prepare(value) {
        const runId = nextId('run');
        const run = {
          runId,
          revisionId: record(value).revisionId,
          status: 'Preparing',
          timeline: [{ sequence: 1, type: 'RunPrepared', source: 'machine' }],
        };
        runs[runId] = run;
        return structuredClone(run);
      },
      async start(value) {
        const runId = String(record(value).runId ?? '');
        const prior = runs[runId];
        if (prior === undefined) throw new Error('run not found');
        runs[runId] = {
          ...prior,
          status: 'Completed',
          timeline: [
            ...(Array.isArray(prior.timeline) ? prior.timeline : []),
            { sequence: 2, type: 'RunStarted', source: 'machine' },
            { sequence: 3, type: 'RunCompleted', source: 'machine' },
          ],
        };
        return { runId, status: 'Completed' };
      },
      async cancel(value) {
        const runId = String(record(value).runId ?? '');
        runs[runId] = { ...record(runs[runId]), status: 'Cancelled' };
        return { runId, status: 'Cancelled' };
      },
      async submitDecision(value) {
        return { runId: String(record(value).runId ?? ''), status: 'Running' };
      },
    },
    prompt: {
      async preview(value) {
        return {
          mode: 'full',
          currentHead: '7'.repeat(40),
          promptHash: canonicalHash(value, '1'),
          configHash: canonicalHash({ fixture: 'execution-config' }, '1'),
          sections: [
            { name: 'executor', source: 'frozen_catalog', text: 'ROLE=fixture' },
            { name: 'node', source: 'frozen_revision', text: 'CURRENT_TASK=test' },
            { name: 'runInput', source: 'run_snapshot', text: 'INPUTS={}' },
            { name: 'context', source: 'run_snapshot', text: 'CONTEXT={}' },
            { name: 'predecessorOutput', source: 'derived_fact', text: 'PREDECESSOR={}' },
            { name: 'collaborationInput', source: 'derived_fact', text: 'COLLABORATION={}' },
            { name: 'workspace', source: 'live_workspace', text: 'HEAD=[dynamic]' },
            { name: 'resultProtocol', source: 'frozen_catalog', text: 'RESULT_PROTOCOL=NodeOutcome v1' },
          ],
        };
      },
    },
    review: {
      async getRunDetail(value) {
        const runId = String(record(value).runId ?? '');
        const run = runs[runId];
        if (run === undefined) throw new Error('run not found');
        return {
          schemaVersion: '1',
          runId,
          summary: { status: run.status },
          timeline: structuredClone(
            Array.isArray(run.timeline) ? run.timeline : [],
          ),
          attempts: [],
          gates: [],
          artifacts: [],
          gitDelivery: { commits: [], commitEvidence: [] },
        };
      },
      async exportMarkdown(value) {
        const runId = String(record(value).runId ?? '');
        return {
          schemaVersion: '1',
          runId,
          artifact: {
            id: `report:${runId}`,
            ownerRunId: runId,
            relativePath: 'report.md',
          },
        };
      },
    },
  };
}
