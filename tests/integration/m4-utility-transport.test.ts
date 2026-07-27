import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

type TransportModule = {
  readonly DESKTOP_CHANNELS: readonly string[];
  readonly createUtilityTransport: (input: {
    readonly port: TestPort;
    readonly timeoutMs: number;
    readonly idGenerator: () => string;
  }) => {
    readonly request: (channel: string, payload: unknown) => Promise<unknown>;
    readonly health: () => Readonly<Record<string, unknown>>;
    readonly close: () => void;
  };
};

class TestPort extends EventEmitter {
  peer?: TestPort;
  closed = false;

  postMessage(message: unknown): void {
    if (this.closed) throw new Error('PORT_CLOSED');
    queueMicrotask(() => this.peer?.emit('message', message));
  }

  close(): void {
    this.closed = true;
    this.emit('close');
  }
}

function portPair(): readonly [TestPort, TestPort] {
  const left = new TestPort();
  const right = new TestPort();
  left.peer = right;
  right.peer = left;
  return [left, right];
}

async function loadTransport(): Promise<TransportModule> {
  const modulePath = pathToFileURL(resolve(
    'apps/desktop/src/main/utility-transport.ts',
  )).href;
  try {
    return await import(modulePath) as TransportModule;
  } catch (error) {
    throw new Error(
      'M4 Main/Utility transport capability is missing',
      { cause: error },
    );
  }
}

const expectedChannels = [
  'definition:validate',
  'definition:create-revision',
  'definition:get-revision',
  'run:prepare',
  'prompt:preview',
  'run:start',
  'run:cancel',
  'run:submit-human-decision',
  'run:get-detail',
  'run:export-markdown',
] as const;

describe('M4.1 Main/Utility transport lifecycle', () => {
  test('publishes one fixed channel catalog with no generic execution channel', async () => {
    const { DESKTOP_CHANNELS } = await loadTransport();
    expect([...DESKTOP_CHANNELS].sort()).toEqual([...expectedChannels].sort());
    expect(DESKTOP_CHANNELS).not.toContain('invoke');
    expect(DESKTOP_CHANNELS).not.toContain('shell:exec');
    expect(DESKTOP_CHANNELS).not.toContain('file:read');
  });

  test('correlates concurrent responses by request ID even when Utility replies out of order', async () => {
    const { createUtilityTransport } = await loadTransport();
    const [mainPort, utilityPort] = portPair();
    let id = 0;
    const transport = createUtilityTransport({
      port: mainPort,
      timeoutMs: 1_000,
      idGenerator: () => `request:${++id}`,
    });
    const received: Array<Readonly<Record<string, unknown>>> = [];
    utilityPort.on('message', (message: Readonly<Record<string, unknown>>) => {
      received.push(message);
      if (received.length === 2) {
        utilityPort.postMessage({
          type: 'response',
          requestId: received[1]!.requestId,
          ok: true,
          value: 'second',
        });
        utilityPort.postMessage({
          type: 'response',
          requestId: received[0]!.requestId,
          ok: true,
          value: 'first',
        });
      }
    });

    const first = transport.request('run:get-detail', { runId: 'run:one' });
    const second = transport.request('run:get-detail', { runId: 'run:two' });
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
    expect(received).toEqual([
      {
        type: 'request',
        requestId: 'request:1',
        channel: 'run:get-detail',
        payload: { runId: 'run:one' },
      },
      {
        type: 'request',
        requestId: 'request:2',
        channel: 'run:get-detail',
        payload: { runId: 'run:two' },
      },
    ]);
    expect(transport.health()).toMatchObject({
      status: 'healthy',
      pendingRequests: 0,
    });
  });

  test('rejects disallowed channels before sending anything to Utility', async () => {
    const { createUtilityTransport } = await loadTransport();
    const [mainPort, utilityPort] = portPair();
    const utilityMessage = vi.fn();
    utilityPort.on('message', utilityMessage);
    const transport = createUtilityTransport({
      port: mainPort,
      timeoutMs: 1_000,
      idGenerator: () => 'request:forbidden',
    });

    await expect(transport.request('shell:exec', {
      executable: 'git',
    })).rejects.toThrow(/channel|allow|unknown/i);
    expect(utilityMessage).not.toHaveBeenCalled();
  });

  test('marks Utility unhealthy and rejects every pending request when the port fails', async () => {
    const { createUtilityTransport } = await loadTransport();
    const [mainPort] = portPair();
    const transport = createUtilityTransport({
      port: mainPort,
      timeoutMs: 5_000,
      idGenerator: () => 'request:pending',
    });
    const pending = transport.request('run:get-detail', { runId: 'run:m4' });
    mainPort.emit('error', new Error('UTILITY_CRASHED'));

    await expect(pending).rejects.toThrow(/utility|crash|health/i);
    expect(transport.health()).toMatchObject({
      status: 'unhealthy',
      pendingRequests: 0,
      reason: expect.stringMatching(/UTILITY_CRASHED/u),
    });
    await expect(transport.request('run:get-detail', {
      runId: 'run:later',
    })).rejects.toThrow(/utility|unhealthy/i);
  });

  test('times out an unanswered request and exposes degraded health without leaking correlation state', async () => {
    vi.useFakeTimers();
    try {
      const { createUtilityTransport } = await loadTransport();
      const [mainPort] = portPair();
      const transport = createUtilityTransport({
        port: mainPort,
        timeoutMs: 250,
        idGenerator: () => 'request:timeout',
      });
      const pending = transport.request('run:get-detail', { runId: 'run:m4' });
      await vi.advanceTimersByTimeAsync(251);

      await expect(pending).rejects.toThrow(/timeout/i);
      expect(transport.health()).toMatchObject({
        status: 'degraded',
        pendingRequests: 0,
      });
      transport.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
