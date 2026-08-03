import { canonicalHash } from '@my-workflow/core';
import type { GateResult } from '@my-workflow/contracts';

import { finalizeRun } from '../run/run-control.js';
import { executeGate } from '../workspace/workspace-delivery.js';
import type {
  JsonObject,
  RunEffectExecutor,
  StoredRunFacts,
} from './ports.js';

type RecordValue = Readonly<Record<string, unknown>>;

function record(value: unknown): RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as RecordValue
    : {};
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function requiredString(
  value: unknown,
  message: string,
): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(message);
  return value;
}

function activationFor(
  run: StoredRunFacts,
  activationId: string,
): RecordValue {
  const activation = array(run.activations)
    .map(record)
    .find(({ id }) => id === activationId);
  if (activation === undefined) throw new Error('effect activation is not persisted');
  return activation;
}

function nodeFor(run: StoredRunFacts, nodeId: string): RecordValue {
  const snapshot = record(run.snapshot);
  const definition = record(snapshot.definition);
  const node = array(definition.nodes)
    .map(record)
    .find(({ id }) => id === nodeId);
  if (node === undefined) throw new Error('effect node is not frozen in RunSnapshot');
  return node;
}

function resultForActivation(
  run: StoredRunFacts,
  kind: string,
  activationId: string,
): RecordValue | undefined {
  return [...(run.effects ?? [])].reverse().find(({ intent, result }) =>
    record(intent).kind === kind
    && record(intent).activationId === activationId
    && result !== null)?.result as RecordValue | undefined;
}

function changePaths(changes: readonly unknown[]): string[] {
  return [...new Set(changes.flatMap((value) => {
    const change = record(value);
    const path = typeof change.path === 'string' ? [change.path] : [];
    return typeof change.oldPath === 'string' ? [...path, change.oldPath] : path;
  }))].sort();
}

export function createProductionRunEffectExecutor(dependencies: {
  readonly executeAgentAttempt: (input: {
    readonly run: StoredRunFacts;
    readonly effect: JsonObject;
    readonly decision: JsonObject;
  }) => Promise<{
    readonly process?: unknown;
    readonly outcome: unknown;
  }>;
  readonly commandExecution?: {
    execute(input: {
      readonly run: StoredRunFacts;
      readonly effect: JsonObject;
      readonly decision: JsonObject;
      readonly command: Readonly<Record<string, unknown>>;
      readonly worktreeRealpath: string;
    }): Promise<unknown>;
  };
  readonly workspace: {
    inspect(): Promise<{
      readonly head: string;
      readonly staged: boolean;
      readonly changes: readonly unknown[];
    }>;
    createBoundary(input: {
      readonly kind: 'checkpoint' | 'collaboration_delivery' | 'delivery';
      readonly expectedParent: string;
      readonly writeScope: readonly string[];
      readonly expectedPaths: readonly string[];
      readonly subject: string;
      readonly body?: string;
      readonly ownership: {
        readonly runId: string;
        readonly activationId: string;
        readonly effectId: string;
      };
    }): Promise<{ readonly changed: boolean; readonly commit: string }>;
  };
  readonly gateExecution: {
    execute(input: Readonly<Record<string, unknown>>): Promise<GateResult>;
  };
  readonly dualBaselineGateExecution?: {
    execute(input: Readonly<Record<string, unknown>>): Promise<{
      readonly passed: boolean;
      readonly observations: readonly unknown[];
    }>;
  };
  readonly bootstrapExecution?: {
    execute(input: Readonly<Record<string, unknown>>): Promise<JsonObject>;
  };
  readonly controlEffectExecution?: {
    execute(input: {
      readonly run: StoredRunFacts;
      readonly effect: JsonObject;
      readonly decision: JsonObject;
    }): Promise<JsonObject>;
  };
  readonly clock: () => Date;
}): RunEffectExecutor {
  return {
    async execute({ run, effect, decision }) {
      const effectId = requiredString(effect.id, 'effect ID is required');
      const kind = requiredString(effect.kind, 'effect kind is required');
      const intentHash = typeof effect.intentHash === 'string'
        ? effect.intentHash
        : canonicalHash(effect, '1');

      if (kind === 'start_process') {
        const activationId = requiredString(
          effect.activationId,
          'start process activation is required',
        );
        const activation = activationFor(run, activationId);
        const node = nodeFor(
          run,
          requiredString(activation.nodeId, 'activation node is required'),
        );
        if (node.type === 'command') {
          if (dependencies.commandExecution === undefined) {
            throw new Error('command execution is not configured');
          }
          const frozenCommand = record(node.command);
          if (
            typeof frozenCommand.executable !== 'string'
            || !Array.isArray(frozenCommand.args)
            || frozenCommand.cwd !== '.'
            || !Array.isArray(frozenCommand.environmentRefs)
            || typeof frozenCommand.timeoutMs !== 'number'
          ) {
            throw new Error('command node has no complete frozen execution spec');
          }
          const snapshot = record(run.snapshot);
          const workspace = record(snapshot.workspace);
          const rawExecution = record(await dependencies.commandExecution.execute({
            run,
            effect,
            decision,
            command: {
              ...frozenCommand,
              shell: false,
            },
            worktreeRealpath: requiredString(
              workspace.worktreeRealpath,
              'command worktree realpath is missing',
            ),
          }));
          const process = record(rawExecution.process);
          if (
            !(typeof process.exitCode === 'number' || process.exitCode === null)
            || !(typeof process.signal === 'string' || process.signal === null)
            || typeof process.timedOut !== 'boolean'
            || typeof process.cancelled !== 'boolean'
          ) {
            throw new Error('command execution returned an unknown process result');
          }
          const outcome = process.cancelled === true
            ? {
                schemaVersion: '1',
                type: 'cancelled',
                reason: 'command process was cancelled',
              }
            : process.timedOut === true
              ? {
                  schemaVersion: '1',
                  type: 'failed',
                  code: 'command_timeout',
                  message: 'command process timed out',
                }
              : process.signal !== null
                ? {
                    schemaVersion: '1',
                    type: 'failed',
                    code: 'command_signalled',
                    message: `command process ended by ${String(process.signal)}`,
                  }
                : process.exitCode === 0
                  ? {
                      schemaVersion: '1',
                      type: 'completed',
                      output: {
                        summary: 'command completed successfully',
                        data: {},
                      },
                    }
                  : {
                      schemaVersion: '1',
                      type: 'failed',
                      code: process.exitCode === null
                        ? 'command_spawn_failed'
                        : 'command_exit_nonzero',
                      message: process.exitCode === null
                        ? 'command process could not be started'
                        : `command process exited with ${String(process.exitCode)}`,
                    };
          return {
            schemaVersion: '1',
            effectId,
            kind,
            intentHash,
            activationId,
            attemptId: requiredString(
              effect.attemptId,
              'start process attempt is required',
            ),
            process: structuredClone(process),
            outcome,
            started: true,
            terminalFact: structuredClone(process),
          };
        }
        const execution = await dependencies.executeAgentAttempt({
          run,
          effect,
          decision,
        });
        const outcome = structuredClone(record(execution.outcome));
        return {
          schemaVersion: '1',
          effectId,
          kind,
          intentHash,
          activationId,
          attemptId: requiredString(
            effect.attemptId,
            'start process attempt is required',
          ),
          process: structuredClone(record(execution.process)),
          outcome,
          started: true,
          terminalFact: structuredClone(record(execution.process)),
        };
      }

      if (kind === 'write_artifact') {
        if (dependencies.controlEffectExecution === undefined) {
          throw new Error(
            'control effect execution is required for restore or collaboration review',
          );
        }
        const raw = await dependencies.controlEffectExecution.execute({
          run,
          effect,
          decision,
        });
        const facts = Object.fromEntries(
          Object.entries(raw).filter(([field]) =>
            !['effectId', 'kind', 'intentHash', 'runResult', 'gateResult']
              .includes(field)),
        );
        return {
          ...facts,
          schemaVersion: '1',
          effectId,
          kind,
          intentHash,
          ...(typeof effect.activationId === 'string'
            ? { activationId: effect.activationId }
            : {}),
          ...(typeof effect.frameId === 'string'
            ? { frameId: effect.frameId }
            : {}),
        };
      }

      if (
        kind === 'delivery'
        || kind === 'collaboration_delivery'
        || kind === 'checkpoint'
      ) {
        const activationId = requiredString(
          effect.activationId,
          'workspace boundary activation is required',
        );
        const activation = activationFor(run, activationId);
        const node = nodeFor(
          run,
          requiredString(activation.nodeId, 'activation node is required'),
        );
        const status = await dependencies.workspace.inspect();
        if (status.staged) throw new Error('staged changes prevent workspace delivery');
        const startProcess = resultForActivation(run, 'start_process', activationId);
        const proposal = record(record(startProcess).outcome).commitProposal;
        const commitProposal = record(proposal);
        const commandNode = node.type === 'command';
        if (
          kind === 'delivery'
          && !commandNode
          && Object.keys(commitProposal).length === 0
        ) {
          throw new Error('delivery requires a validated commit proposal');
        }
        const expectedPaths = kind === 'delivery' && !commandNode
          ? array(commitProposal.expectedPaths).map(String)
          : changePaths(status.changes);
        const boundary = await dependencies.workspace.createBoundary({
          kind,
          expectedParent: status.head,
          writeScope: array(node.writeScope).map(String),
          expectedPaths,
          subject: kind === 'delivery' && !commandNode
            ? requiredString(
              commitProposal.subject,
              'delivery commit subject is required',
            )
            : kind === 'delivery'
              ? `my-workflow command ${String(node.id)}`
            : `my-workflow ${kind.replace('_', ' ')}`,
          ...(typeof commitProposal.body === 'string'
            ? { body: commitProposal.body }
            : {}),
          ownership: {
            runId: run.runId,
            activationId,
            effectId,
          },
        });
        return {
          schemaVersion: '1',
          effectId,
          kind,
          intentHash,
          activationId,
          ...(typeof effect.frameId === 'string'
            ? { frameId: effect.frameId }
            : {}),
          commit: boundary.commit,
          changed: boundary.changed,
          parent: status.head,
          ownershipEffectId: effectId,
          ...(kind === 'delivery'
            ? { proposalHash: canonicalHash(commitProposal, '1') }
            : {}),
        };
      }

      if (kind === 'gate') {
        const activationId = requiredString(
          effect.activationId,
          'gate activation is required',
        );
        const activation = activationFor(run, activationId);
        const node = nodeFor(
          run,
          requiredString(activation.nodeId, 'activation node is required'),
        );
        const gateId = typeof effect.gateId === 'string'
          ? effect.gateId
          : requiredString(array(node.gateIds)[0], 'required gate is not frozen');
        if (
          typeof decision.gateId === 'string'
          && decision.gateId !== gateId
        ) {
          throw new Error('gate identity differs from the scheduling decision');
        }
        const snapshot = record(run.snapshot);
        const gate = record(record(snapshot.gateDefinitions)[gateId]);
        if (Object.keys(gate).length === 0) {
          throw new Error('gate definition is not frozen in RunSnapshot');
        }
        const delivery = resultForActivation(
          run,
          activation.role === 'collaborator'
            ? 'collaboration_delivery'
            : 'delivery',
          activationId,
        ) ?? record(
          record(record(run.records).deliveryByActivation)[activationId],
        );
        const persistedCommit = requiredString(
          delivery.commit,
          'gate delivery commit is missing',
        );
        const commit = typeof effect.deliveryCommit === 'string'
          ? effect.deliveryCommit
          : typeof effect.commit === 'string'
            ? effect.commit
          : requiredString(delivery.commit, 'gate delivery commit is missing');
        if (
          commit !== persistedCommit
          || (typeof effect.commit === 'string' && effect.commit !== commit)
          || (
            typeof decision.deliveryCommit === 'string'
            && decision.deliveryCommit !== commit
          )
        ) {
          throw new Error('gate delivery commit identity differs from durable facts');
        }
        const inspected = await dependencies.workspace.inspect();
        const status = record(inspected);
        const currentHead = typeof status.head === 'string'
          ? status.head
          : commit;
        const definitionContentHash = requiredString(
          snapshot.definitionContentHash,
          'definition content hash is missing',
        );
        let gateResult: GateResult;
        if (
          (gate.strategy === 'dual_baseline'
            || record(gate.expectation).type === 'dual_baseline')
          && dependencies.dualBaselineGateExecution !== undefined
        ) {
          const dual = await dependencies.dualBaselineGateExecution.execute({
            runId: run.runId,
            runWorktreeRealpath: record(snapshot.workspace).worktreeRealpath,
            expectedCurrentHead: currentHead,
            definitionContentHash,
            gate,
            baselines: [
              {
                name: 'clean',
                commit: requiredString(
                  activation.startHead,
                  'activation start HEAD is missing',
                ),
                effectId: `${effectId}:clean`,
              },
              { name: 'wip', commit, effectId: `${effectId}:wip` },
            ],
          });
          gateResult = {
            schemaVersion: '1',
            gateId,
            effectId,
            definitionContentHash,
            commit,
            status: dual.passed ? 'passed' : 'failed',
            exitCode: dual.passed ? 0 : 1,
            signal: null,
            timedOut: false,
            startedAt: dependencies.clock().toISOString(),
            finishedAt: dependencies.clock().toISOString(),
            evidence: [],
          };
        } else {
          gateResult = await executeGate({
            gateExecution: dependencies.gateExecution,
            onPassed: () => undefined,
          }, {
            gate,
            commit,
            currentHead,
            definitionContentHash,
            effectId,
          });
        }
        return {
          schemaVersion: '1',
          effectId,
          kind,
          intentHash,
          activationId,
          gateId,
          deliveryCommit: commit,
          definitionContentHash: gateResult.definitionContentHash,
          commit,
          gateResultEffectId: gateResult.effectId,
          required: gate.required === true,
          onFailure: gate.onFailure,
          gateResult,
        };
      }

      if (kind === 'workspace_bootstrap') {
        if (dependencies.bootstrapExecution === undefined) {
          throw new Error('workspace bootstrap execution is not configured');
        }
        return await dependencies.bootstrapExecution.execute({
          ...effect,
          effectId,
          target: effect.target,
          worktreeRealpath: effect.worktreeRealpath,
          commit: effect.commit,
          environmentRefs: effect.environmentRefs,
        });
      }

      if (kind === 'finalize') {
        const state = record(run.state);
        if (state.status !== 'Finalizing') {
          throw new Error('run must enter Finalizing before finalization');
        }
        const snapshot = record(run.snapshot);
        const gateDefinitions = record(snapshot.gateDefinitions);
        const outcomeByActivation = record(
          record(run.records).outcomeByActivation,
        );
        const gateOutcomes = array(run.activations)
          .map(record)
          .filter((activation) =>
            activation.role === 'mainline'
            && record(
              outcomeByActivation[String(activation.id)],
            ).type === 'completed')
          .flatMap((activation) => {
            const activationId = requiredString(
              activation.id,
              'mainline activation ID is missing',
            );
            const node = nodeFor(
              run,
              requiredString(activation.nodeId, 'mainline node ID is missing'),
            );
            const delivery = resultForActivation(run, 'delivery', activationId)
              ?? record(
                record(record(run.records).deliveryByActivation)[activationId],
              );
            if (typeof delivery.commit !== 'string') return [];
            return array(node.gateIds).map(String).flatMap((gateId) => {
              const gate = record(gateDefinitions[gateId]);
              const gateEffect = [...(run.effects ?? [])].reverse().find(
                ({ intent, result }) =>
                  record(intent).kind === 'gate'
                  && record(intent).activationId === activationId
                  && record(result).gateId === gateId,
              );
              const gateResult = record(record(gateEffect?.result).gateResult);
              return [{
                gateId,
                deliveryCommit: typeof gateResult.commit === 'string'
                  ? gateResult.commit
                  : String(delivery.commit ?? ''),
                commit: typeof gateResult.commit === 'string'
                  ? gateResult.commit
                  : String(delivery.commit ?? ''),
                required: gate.required === true,
                passed: gateResult.status === 'passed'
                  && gateResult.commit === delivery.commit,
                evidence: array(gateResult.evidence).map(String),
              }];
            });
          });
        const requiredGates = gateOutcomes.filter(({ required }) => required);
        if (requiredGates.some(({ passed }) => !passed)) {
          throw new Error('required gate failed and prevents finalization');
        }
        const workspace = record(snapshot.workspace);
        const status = await dependencies.workspace.inspect();
        const lastActivation = [...array(run.activations).map(record)]
          .reverse()
          .find(({ role }) => role === 'mainline');
        const lastActivationId = requiredString(
          lastActivation?.id,
          'mainline activation is missing',
        );
        const delivery = resultForActivation(run, 'delivery', lastActivationId)
          ?? record(record(record(run.records).deliveryByActivation)[lastActivationId]);
        const commits = (run.effects ?? []).flatMap(({ intent, result }) => {
          const effectKind = String(record(intent).kind ?? '');
          const commit = record(result).commit;
          return typeof commit === 'string'
            ? [{ kind: effectKind, commit }]
            : [];
        });
        const runResult = {
          id: `result:${run.runId}`,
          ...finalizeRun({
            runId: run.runId,
            branch: requiredString(workspace.branch, 'run branch is missing'),
            finalHead: status.head,
            status: String(state.status),
            activeActivationId: state.activeActivationId === null
              ? null
              : String(state.activeActivationId),
            activeCollaborationFrame: state.activeCollaborationFrame ?? null,
            pendingEffect: null,
            workspaceCompliant: !status.staged && status.changes.length === 0,
            lastNodeDelivered: typeof delivery.commit === 'string',
            requiredGates,
            commits,
            changeSummary: {
              filesChanged: commits.length,
              insertions: 0,
              deletions: 0,
            },
            evidenceRefs: requiredGates.flatMap(({ evidence }) => evidence),
          }),
        };
        return {
          schemaVersion: '1',
          effectId,
          kind,
          intentHash,
          runResultId: runResult.id,
          terminalAuditSequence: run.audit.length + 1,
          committedAtomically: true,
          runResult,
          completedAt: dependencies.clock().toISOString(),
          gateOutcomes,
        };
      }

      throw new Error(`production effect kind is not configured: ${kind}`);
    },
  };
}
