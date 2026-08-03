import {
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  GitWorkspaceAdapter,
  ProcessGateExecutionAdapter,
  SqliteRunStore,
} from '../../packages/adapters/src/index.js';
import {
  deliverWorkspaceBoundary,
  orchestrateCollaborationAdmission,
  orchestrateCollaborationHardCheck,
  orchestrateCollaborationReturn,
} from '../../packages/application/src/index.js';
import { createRepository, head } from './_helpers/git.js';

const definitionContentHash = `sha256:${'a'.repeat(64)}`;
const stores: SqliteRunStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe('M2 collaboration persistence roundtrip', () => {
  test('preserves requester WIP, collaborator delivery, and fresh return facts across two rounds', async () => {
    const repository = await createRepository('m2-collaboration-');
    const directory = await mkdtemp(join(tmpdir(), 'm2-collaboration-state-'));
    const baseline = await head(repository);
    const workspace = new GitWorkspaceAdapter({
      repository,
      managedRoot: join(directory, 'worktrees'),
    });
    const created = await workspace.createRunWorkspace({
      effectId: 'effect:prepare',
      runId: 'run-m2',
      branch: 'my-workflow/run-m2',
      baselineCommit: baseline,
    });
    const store = new SqliteRunStore(join(directory, 'runs.sqlite'));
    stores.push(store);
    store.initialize();
    await store.createRun({
      commandId: 'command:create',
      runId: 'run-m2',
      snapshot: { schemaVersion: '1', definitionContentHash },
      state: { currentNodeId: 'implementation', collaborationFacts: [] },
      audit: { sequence: 1, type: 'RunPrepared' },
    });
    const gateExecution = new ProcessGateExecutionAdapter({
      repository,
      validationRoot: join(directory, 'validation'),
      evidenceRoot: join(directory, 'evidence'),
    });
    let version = 0;
    let sequence = 1;
    const facts: unknown[] = [];
    const persist = async (fact: unknown) => {
      facts.push(structuredClone(fact));
      sequence += 1;
      const transitioned = await store.transition({
        commandId: `command:fact:${sequence}`,
        runId: 'run-m2',
        expectedVersion: version,
        nextState: {
          currentNodeId: 'implementation',
          collaborationFacts: structuredClone(facts),
        },
        audit: {
          sequence,
          type: 'CollaborationFactAppended',
          fact: structuredClone(fact),
        },
      });
      version = transitioned.version;
    };
    const returnContexts: unknown[] = [];

    for (const round of [1, 2]) {
      const requesterStartHead = await head(created.worktreeRealpath);
      await writeFile(
        join(created.worktreeRealpath, 'tracked.txt'),
        `requester WIP round ${round}\n`,
      );
      const frameId = `frame-${round}`;
      const requesterActivationId = `activation-implementation-${round}`;
      const issue = {
        schemaVersion: '1' as const,
        classification: 'test_fixture_defect' as const,
        reproduction: { failingIds: [`fixture-${round}`] },
        expected: 'the historical test fixture matches the approved behavior',
        actual: `the requester found stale fixture behavior in round ${round}`,
        evidence: [],
        workspace: {
          startHead: requesterStartHead,
          currentHead: requesterStartHead,
        },
        requestedAction: `repair the fixture for round ${round}`,
      };

      const hardCheck = await orchestrateCollaborationHardCheck({
        workspace,
      }, {
        frameId,
        requester: {
          nodeId: 'implementation',
          role: 'mainline',
        },
        currentNodeId: 'implementation',
        authorizedTarget: {
          requesterNodeId: 'implementation',
          collaboratorNodeId: 'test',
          maxRounds: 2,
          onLimit: 'wait_for_user',
        },
        requestedTargetNodeId: 'test',
        completedMainlineNodeIds: ['test'],
        nextRound: round,
        issue,
        startHead: requesterStartHead,
        writeScope: ['tracked.txt'],
      });
      expect(hardCheck).toEqual({
        schemaVersion: '1',
        frameId,
        hardCheck: 'passed',
      });

      // The scheduler owns checkpoint creation as an independent boundary
      // effect; Admission below never receives a workspace dependency.
      const checkpoint = await deliverWorkspaceBoundary({ workspace }, {
        kind: 'checkpoint',
        startHead: requesterStartHead,
        writeScope: ['tracked.txt'],
        ownership: {
          runId: 'run-m2',
          activationId: requesterActivationId,
          effectId: `effect:checkpoint:${round}`,
        },
      });
      const checkpointCommit = checkpoint.commit;
      expect(await head(created.worktreeRealpath)).toBe(checkpointCommit);

      const admissionDependencies = {};
      const admission = await orchestrateCollaborationAdmission(admissionDependencies, {
        frameId,
        hardCheck,
        checkpointCommit,
        requesterNodeId: 'implementation',
        collaboratorNodeId: 'test',
        issue,
      });
      expect(Reflect.has(admissionDependencies, 'workspace')).toBe(false);
      await persist({
        type: 'collaboration_admission',
        frameId,
        currentNodeId: 'implementation',
        disposition: admission.disposition,
        requesterStartHead,
        checkpointCommit,
      });

      await writeFile(
        join(created.worktreeRealpath, 'tracked.txt'),
        `collaborator diff round ${round}\n`,
      );
      const returned = await orchestrateCollaborationReturn({
        workspace,
        gateExecution,
        runStore: { appendCollaborationFact: persist },
        idGenerator: (kind) => `${kind}-implementation-return-${round}`,
      }, {
        runId: 'run-m2',
        frame: {
          id: frameId,
          round,
          requesterNodeId: 'implementation',
          requesterActivationId,
          collaboratorNodeId: 'test',
        },
        currentNodeId: 'implementation',
        requesterWorkspace: {
          activationStartHead: requesterStartHead,
          checkpointCommit,
        },
        collaborator: {
          activationId: `activation-test-collaboration-${round}`,
          startHead: checkpointCommit,
          writeScope: ['tracked.txt'],
          output: {
            summary: `fixture repaired in round ${round}`,
            data: { round },
          },
        },
        deliveryEffectId: `effect:collaboration-delivery:${round}`,
        gateEffectId: `effect:collaboration-gate:${round}`,
        definitionContentHash,
        gate: {
          schemaVersion: '1',
          id: `gate:collaboration:${round}`,
          required: true,
          executable: '/usr/bin/true',
          args: [],
          acceptedExitCodes: [0],
          timeoutMs: 5_000,
          onFailure: 'fail',
        },
      });
      returnContexts.push(structuredClone(returned.returnContext));

      expect(returned.currentNodeId).toBe('implementation');
      expect(returned.activeCollaborationFrame).toBeNull();
      expect(returned.returnedActivation).toMatchObject({
        id: `activation-implementation-return-${round}`,
        nodeId: 'implementation',
        role: 'mainline',
        cause: 'collaboration_return',
        collaborationFrameId: frameId,
      });
      expect(returned.returnedActivation.id).not.toBe(requesterActivationId);
      expect(returned.returnedActivation).toMatchObject({
        startHead: returned.collaborationDelivery.commit,
      });
    }

    const persisted = await store.getRun('run-m2');
    const state = persisted?.state as {
      currentNodeId: string;
      collaborationFacts: Array<Record<string, unknown>>;
    };
    const auditFacts = persisted?.audit.slice(1).map((record) =>
      Reflect.get(record as object, 'fact'));

    expect(state.currentNodeId).toBe('implementation');
    expect(state.collaborationFacts).toEqual(facts);
    expect(auditFacts).toEqual(facts);
    expect(facts.filter((fact) =>
      Reflect.get(fact as object, 'type') === 'collaboration_admission')).toHaveLength(2);
    expect(facts.filter((fact) =>
      Reflect.get(fact as object, 'type') === 'collaboration_delivery')).toHaveLength(2);
    expect(facts.filter((fact) =>
      Reflect.get(fact as object, 'type') === 'collaboration_gate')).toHaveLength(2);
    expect(facts.filter((fact) =>
      Reflect.get(fact as object, 'type') === 'collaboration_return')).toHaveLength(2);

    for (const [index, context] of returnContexts.entries()) {
      const round = index + 1;
      const returnContext = context as {
        requesterActivationStartHead: string;
        requesterCheckpointCommit: string;
        collaboratorDeliveryCommit: string;
        collaboratorOutput: unknown;
      };
      expect(returnContext.requesterActivationStartHead)
        .not.toBe(returnContext.requesterCheckpointCommit);
      expect(returnContext.requesterCheckpointCommit)
        .not.toBe(returnContext.collaboratorDeliveryCommit);
      expect(returnContext.collaboratorOutput).toEqual({
        summary: `fixture repaired in round ${round}`,
        data: { round },
      });
      expect(await readFile(
        join(created.worktreeRealpath, 'tracked.txt'),
        'utf8',
      )).toBe('collaborator diff round 2\n');
    }
  });
});
