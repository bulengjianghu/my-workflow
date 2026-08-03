import { describe, expect, test, vi } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type DesktopModelModule = {
  readonly createWorkflowEditorModel: (
    input: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
  readonly createRunController: (
    api: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
};

async function loadDesktopModel(): Promise<DesktopModelModule> {
  const modulePath = pathToFileURL(resolve(
    'apps/desktop/src/renderer/desktop-model.ts',
  )).href;
  try {
    return await import(modulePath) as DesktopModelModule;
  } catch (error) {
    throw new Error(
      'M4 Desktop model capability is missing: renderer/desktop-model.ts',
      { cause: error },
    );
  }
}

const testNode = {
  id: 'test',
  type: 'agent',
  executorId: 'executor:test',
  writeScope: ['tests/**'],
};

const implementationNode = {
  id: 'implementation',
  type: 'agent',
  executorId: 'executor:implementation',
  writeScope: ['packages/**/src/**'],
};

describe('M4.2 structured workflow editing and run control model', () => {
  test('adds, removes, and reorders structured nodes without creating routing fields in the UI', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const model = createWorkflowEditorModel({
      nodes: [testNode, implementationNode],
      issues: [],
    }) as {
      readonly moveNode: (nodeId: string, targetIndex: number) => unknown;
      readonly removeNode: (nodeId: string) => unknown;
      readonly addNode: (node: unknown) => unknown;
      readonly snapshot: () => {
        readonly nodes: readonly Readonly<Record<string, unknown>>[];
      };
    };

    model.moveNode('implementation', 0);
    expect(model.snapshot().nodes.map(({ id }) => id)).toEqual([
      'implementation',
      'test',
    ]);
    model.removeNode('test');
    model.addNode({ ...testNode, id: 'verification' });
    const edited = model.snapshot();
    expect(edited.nodes.map(({ id }) => id)).toEqual([
      'implementation',
      'verification',
    ]);
    for (const node of edited.nodes) {
      expect(node).not.toHaveProperty('nextNodeId');
      expect(node).not.toHaveProperty('current');
      expect(node).not.toHaveProperty('schedulingDecision');
    }
  });

  test('groups schema/reference/order errors at their exact fields', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const model = createWorkflowEditorModel({
      nodes: [testNode, implementationNode],
      issues: [
        {
          code: 'INVALID_WRITE_SCOPE',
          path: ['nodes', 1, 'writeScope', 0],
          message: 'write scope escapes project',
        },
        {
          code: 'FUTURE_COLLABORATION_TARGET',
          path: ['nodes', 0, 'collaboration', 'targetNodeId'],
          message: 'target must already be completed',
        },
        {
          code: 'INVALID_LINEAR_ORDER',
          path: ['linearOrder'],
          message: 'order must cover every node once',
        },
      ],
    }) as {
      readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
    };

    expect(model.fieldErrors).toEqual({
      'nodes.1.writeScope.0': ['write scope escapes project'],
      'nodes.0.collaboration.targetNodeId': ['target must already be completed'],
      linearOrder: ['order must cover every node once'],
    });
  });

  test('keeps a viewed revision frozen while later edits produce a separate draft', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const revision = {
      schemaVersion: '1',
      id: 'revision:m4:1',
      contentHash: `sha256:${'a'.repeat(64)}`,
      nodes: [testNode, implementationNode],
      linearOrder: ['test', 'implementation'],
    };
    const model = createWorkflowEditorModel({
      nodes: revision.nodes,
      issues: [],
      revision,
    }) as {
      readonly revision: typeof revision;
      readonly addNode: (node: unknown) => unknown;
      readonly snapshot: () => { readonly nodes: readonly unknown[] };
    };

    model.addNode({ ...testNode, id: 'review' });
    expect(model.snapshot().nodes).toHaveLength(3);
    expect(model.revision).toEqual(revision);
    expect(model.revision.nodes).toHaveLength(2);
    expect(Object.isFrozen(model.revision)).toBe(true);
  });

  test('exposes explicit execution-profile catalog choices for a node and preserves adapterKind/modelConfigId/toolProfile instead of inferring from executorId text', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const misleadingNode = {
      ...testNode,
      id: 'test',
      executorId: 'executor:codex-flavored-but-frozen-as-claude',
    };
    const model = createWorkflowEditorModel({
      nodes: [misleadingNode, implementationNode],
      issues: [],
      executionProfileCatalog: {
        'executor:codex-flavored-but-frozen-as-claude': {
          modelConfigId: 'model:claude-primary',
          adapterKind: 'claude_code',
          toolProfile: 'workspace_writer',
        },
        'executor:implementation': {
          modelConfigId: 'model:codex-primary',
          adapterKind: 'codex',
          toolProfile: 'workspace_writer',
        },
      },
    }) as {
      readonly executionProfileFor: (nodeId: string) => Readonly<Record<string, unknown>> | undefined;
    };

    expect(model.executionProfileFor('test')).toEqual({
      modelConfigId: 'model:claude-primary',
      adapterKind: 'claude_code',
      toolProfile: 'workspace_writer',
    });
    expect(model.executionProfileFor('test')?.adapterKind).not.toBe('codex');
  });

  test('groups unknown executor/model/tool-profile and input/gate/policy/command reference issues at their exact fields before Prepare', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const model = createWorkflowEditorModel({
      nodes: [testNode, implementationNode],
      issues: [
        {
          code: 'UNKNOWN_EXECUTOR',
          path: ['nodes', 0, 'executorId'],
          message: 'executor is not in the execution-profile catalog',
        },
        {
          code: 'UNKNOWN_MODEL_CONFIG',
          path: ['nodes', 0, 'modelConfigId'],
          message: 'model config is not in the execution catalog',
        },
        {
          code: 'UNKNOWN_TOOL_PROFILE',
          path: ['nodes', 1, 'toolProfile'],
          message: 'tool profile is not a frozen enum value',
        },
        {
          code: 'UNKNOWN_INPUT',
          path: ['nodes', 0, 'inputIds', 0],
          message: 'input is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_GATE',
          path: ['nodes', 1, 'gateIds', 0],
          message: 'gate is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_FAILURE_POLICY',
          path: ['nodes', 0, 'failurePolicyId'],
          message: 'failure policy is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_COMMAND',
          path: ['nodes', 1, 'commandId'],
          message: 'command is not in the read-only capability catalog',
        },
      ],
    }) as {
      readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
    };

    expect(model.fieldErrors).toEqual({
      'nodes.0.executorId': ['executor is not in the execution-profile catalog'],
      'nodes.0.modelConfigId': ['model config is not in the execution catalog'],
      'nodes.1.toolProfile': ['tool profile is not a frozen enum value'],
      'nodes.0.inputIds.0': ['input is not in the read-only capability catalog'],
      'nodes.1.gateIds.0': ['gate is not in the read-only capability catalog'],
      'nodes.0.failurePolicyId': ['failure policy is not in the read-only capability catalog'],
      'nodes.1.commandId': ['command is not in the read-only capability catalog'],
    });
  });

  test('submits only catalog references and write scope to prepare, never arbitrary CLI args or credential values', async () => {
    const { createRunController } = await loadDesktopModel();
    const api = {
      prepareRun: vi.fn(async () => ({ runId: 'run:m4' })),
      previewPrompt: vi.fn(async () => ({ mode: 'full', sections: [] })),
      startRun: vi.fn(async () => ({ status: 'Running' })),
      cancelRun: vi.fn(async () => ({ status: 'Cancelling' })),
      submitHumanDecision: vi.fn(async () => ({ status: 'Running' })),
    };
    const controller = createRunController(api) as {
      readonly prepare: (input: unknown) => Promise<unknown>;
    };

    await controller.prepare({
      revisionId: 'revision:m4:1',
      executionConfigs: {
        'executor:test': {
          modelConfigId: 'model:claude-primary',
          writeScope: ['tests/**'],
          additionalArgs: ['--dangerously-skip-permissions'],
          apiKey: 'sk-should-never-be-submitted',
        },
      },
    });

    expect(api.prepareRun).toHaveBeenCalledOnce();
    const submitted = api.prepareRun.mock.calls[0]?.[0] as Record<string, unknown>;
    const submittedConfig = (
      submitted?.executionConfigs as Record<string, Record<string, unknown>>
    )?.['executor:test'];
    expect(submittedConfig).toEqual({
      modelConfigId: 'model:claude-primary',
      writeScope: ['tests/**'],
    });
    expect(submittedConfig).not.toHaveProperty('additionalArgs');
    expect(submittedConfig).not.toHaveProperty('apiKey');
  });

  test('exposes precise machine-readable issue codes per field, never a bare valid=false, for unknown command/executor/input/gate/policy references', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const model = createWorkflowEditorModel({
      nodes: [testNode, implementationNode],
      issues: [
        {
          code: 'UNKNOWN_COMMAND',
          path: ['nodes', 1, 'commandId'],
          message: 'command is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_EXECUTOR',
          path: ['nodes', 0, 'executorId'],
          message: 'executor is not in the execution-profile catalog',
        },
        {
          code: 'UNKNOWN_INPUT',
          path: ['nodes', 0, 'inputIds', 0],
          message: 'input is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_GATE',
          path: ['nodes', 1, 'gateIds', 0],
          message: 'gate is not in the read-only capability catalog',
        },
        {
          code: 'UNKNOWN_FAILURE_POLICY',
          path: ['nodes', 0, 'failurePolicyId'],
          message: 'failure policy is not in the read-only capability catalog',
        },
      ],
    }) as {
      readonly valid: boolean;
      readonly fieldIssues: Readonly<Record<string, readonly {
        readonly code: string;
        readonly message: string;
      }[]>>;
    };

    expect(model.valid).toBe(false);
    expect(model.fieldIssues).toEqual({
      'nodes.1.commandId': [{
        code: 'UNKNOWN_COMMAND',
        message: 'command is not in the read-only capability catalog',
      }],
      'nodes.0.executorId': [{
        code: 'UNKNOWN_EXECUTOR',
        message: 'executor is not in the execution-profile catalog',
      }],
      'nodes.0.inputIds.0': [{
        code: 'UNKNOWN_INPUT',
        message: 'input is not in the read-only capability catalog',
      }],
      'nodes.1.gateIds.0': [{
        code: 'UNKNOWN_GATE',
        message: 'gate is not in the read-only capability catalog',
      }],
      'nodes.0.failurePolicyId': [{
        code: 'UNKNOWN_FAILURE_POLICY',
        message: 'failure policy is not in the read-only capability catalog',
      }],
    });
  });

  test('reports valid=true with empty fieldIssues once every reference resolves, never leaving a stale generic invalid flag', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const model = createWorkflowEditorModel({
      nodes: [testNode, implementationNode],
      issues: [],
    }) as { readonly valid: boolean; readonly fieldIssues: Readonly<Record<string, unknown>> };

    expect(model.valid).toBe(true);
    expect(model.fieldIssues).toEqual({});
  });

  test('never exposes a way to mutate a frozen revision in place; only new-revision and prepare-run actions are available', async () => {
    const { createWorkflowEditorModel } = await loadDesktopModel();
    const revision = {
      schemaVersion: '1',
      id: 'revision:m4:1',
      contentHash: `sha256:${'a'.repeat(64)}`,
      nodes: [testNode, implementationNode],
      linearOrder: ['test', 'implementation'],
    };
    const model = createWorkflowEditorModel({
      nodes: revision.nodes,
      issues: [],
      revision,
    }) as Readonly<Record<string, unknown>>;

    expect(model).not.toHaveProperty('updateRevision');
    expect(model).not.toHaveProperty('editRevision');
    expect(model).not.toHaveProperty('setRevision');
    expect(() => {
      (model.revision as Record<string, unknown>).contentHash = 'sha256:tampered';
    }).toThrow(TypeError);
  });

  test('delegates prepare, prompt preview, start, cancel, and human decision to named APIs', async () => {
    const { createRunController } = await loadDesktopModel();
    const api = {
      prepareRun: vi.fn(async () => ({ runId: 'run:m4' })),
      previewPrompt: vi.fn(async () => ({ mode: 'full', sections: [] })),
      startRun: vi.fn(async () => ({ status: 'Running' })),
      cancelRun: vi.fn(async () => ({ status: 'Cancelling' })),
      submitHumanDecision: vi.fn(async () => ({ status: 'Running' })),
    };
    const controller = createRunController(api) as {
      readonly prepare: (input: unknown) => Promise<unknown>;
      readonly previewPrompt: (input: unknown) => Promise<unknown>;
      readonly start: (input: unknown) => Promise<unknown>;
      readonly cancel: (input: unknown) => Promise<unknown>;
      readonly decide: (input: unknown) => Promise<unknown>;
    };

    await controller.prepare({ revisionId: 'revision:m4:1' });
    await controller.previewPrompt({ runId: 'run:m4', nodeId: 'test' });
    await controller.start({ runId: 'run:m4' });
    await controller.cancel({ runId: 'run:m4' });
    await controller.decide({
      runId: 'run:m4',
      decisionPointId: 'decision:m4',
      optionId: 'option:continue',
    });

    expect(api.prepareRun).toHaveBeenCalledOnce();
    expect(api.previewPrompt).toHaveBeenCalledOnce();
    expect(api.startRun).toHaveBeenCalledOnce();
    expect(api.cancelRun).toHaveBeenCalledOnce();
    expect(api.submitHumanDecision).toHaveBeenCalledOnce();
  });
});
