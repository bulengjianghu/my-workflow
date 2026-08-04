import { describe, expect, test, vi } from 'vitest';

import {
  createBackgroundRunStarter,
  resolveDesktopExecutionEnvironment,
} from '../../apps/desktop/src/utility/runtime-dependencies.js';

describe('M4 background desktop run start', () => {
  test('preserves the OS user identity required by CLI credential lookup', () => {
    expect(resolveDesktopExecutionEnvironment({
      PATH: '/bin',
      HOME: '/Users/example',
      USER: 'example',
      LOGNAME: 'example',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      SECRET_NOT_ALLOWED: 'secret',
    })).toEqual({
      PATH: '/bin',
      HOME: '/Users/example',
      USER: 'example',
      LOGNAME: 'example',
      HTTP_PROXY: 'http://127.0.0.1:7897',
    });
  });

  test('acknowledges Start without waiting for the orchestration loop to finish', async () => {
    let finish: ((value: unknown) => void) | undefined;
    const execution = new Promise((accept) => {
      finish = accept;
    });
    const execute = vi.fn(async () => await execution);
    const start = createBackgroundRunStarter({ execute, onError: vi.fn() });

    await expect(start({ runId: 'run:long' })).resolves.toEqual({
      runId: 'run:long',
      status: 'Running',
    });
    await expect(start({ runId: 'run:long' })).resolves.toEqual({
      runId: 'run:long',
      status: 'Running',
    });
    expect(execute).toHaveBeenCalledOnce();

    finish?.({ runId: 'run:long', status: 'Completed' });
    await execution;
  });

  test('reports a background orchestration rejection without rejecting the Start acknowledgement', async () => {
    const failure = new Error('orchestration failed');
    const onError = vi.fn();
    const start = createBackgroundRunStarter({
      execute: vi.fn(async () => { throw failure; }),
      onError,
    });

    await expect(start({ runId: 'run:failed' })).resolves.toEqual({
      runId: 'run:failed',
      status: 'Running',
    });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(
      failure,
      'run:failed',
    ));
  });
});
