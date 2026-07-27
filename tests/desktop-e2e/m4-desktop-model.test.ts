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
