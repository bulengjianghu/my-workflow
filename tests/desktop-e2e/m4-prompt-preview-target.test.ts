import { describe, expect, test } from 'vitest';

import {
  createDesktopRunPromptInput,
  resolvePromptPreviewTarget,
} from '../../apps/desktop/src/utility/runtime-dependencies.js';

describe('M4 prompt preview target resolution', () => {
  test('requires a CommitProposal whenever a completed Agent changed files', () => {
    const prompt = createDesktopRunPromptInput({
      run: {
        snapshot: {
          definition: {
            nodes: [{
              id: 'test',
              type: 'agent',
              inputIds: [],
              writeScope: ['tests/**'],
            }],
          },
          workspace: {
            worktreeRealpath: '/managed/run',
            baselineCommit: '1'.repeat(40),
          },
          inputs: {},
          context: [],
        },
        activations: [{
          id: 'activation:test:1',
          nodeId: 'test',
          role: 'mainline',
        }],
        audit: [],
      },
      activationId: 'activation:test:1',
      executorId: 'executor:test',
    });

    expect(prompt.sections.resultProtocol).toMatch(/file changes[\s\S]*CommitProposal/i);
    expect(prompt.sections.resultProtocol).toMatch(/never stage, commit, change HEAD/i);
  });

  test('uses the latest activation for the current node after a run has failed', () => {
    const target = resolvePromptPreviewTarget({
      state: {
        status: 'Failed',
        currentNodeId: 'test',
        activeActivationId: null,
      },
      activations: [
        { id: 'activation:test:1', nodeId: 'test', role: 'mainline' },
        { id: 'activation:test:2', nodeId: 'test', role: 'collaborator' },
      ],
    }, 'test');

    expect(target).toEqual({
      activationId: 'activation:test:2',
      nodeId: 'test',
    });
  });

  test('prefers the active activation while a run is executing', () => {
    const target = resolvePromptPreviewTarget({
      state: {
        status: 'Running',
        currentNodeId: 'impl',
        activeActivationId: 'activation:impl:1',
      },
      activations: [
        { id: 'activation:test:1', nodeId: 'test', role: 'mainline' },
        { id: 'activation:impl:1', nodeId: 'impl', role: 'mainline' },
      ],
    }, 'impl');

    expect(target).toEqual({
      activationId: 'activation:impl:1',
      nodeId: 'impl',
    });
  });
});
