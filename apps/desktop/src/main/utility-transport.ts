export const DESKTOP_CHANNELS = Object.freeze([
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
] as const);

interface MessagePortLike {
  postMessage(message: unknown): void;
  on(event: string, listener: (message: unknown) => void): unknown;
  off?(event: string, listener: (message: unknown) => void): unknown;
}

interface PendingRequest {
  readonly accept: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

interface ResponseMessage {
  readonly type: 'response';
  readonly requestId: string;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

function responseOf(message: unknown): ResponseMessage | undefined {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return undefined;
  }
  if (
    Reflect.get(message, 'type') !== 'response'
    || typeof Reflect.get(message, 'requestId') !== 'string'
    || typeof Reflect.get(message, 'ok') !== 'boolean'
  ) {
    return undefined;
  }
  return message as unknown as ResponseMessage;
}

export function createUtilityTransport(input: {
  readonly port: MessagePortLike;
  readonly timeoutMs: number;
  readonly idGenerator: () => string;
}) {
  const pending = new Map<string, PendingRequest>();
  let status: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
  let reason: string | undefined;

  const failAll = (error: Error): void => {
    status = 'unhealthy';
    reason = error.message;
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error(`Utility unhealthy: ${error.message}`));
    }
    pending.clear();
  };
  const onMessage = (message: unknown): void => {
    const response = responseOf(message);
    if (response === undefined) return;
    const request = pending.get(response.requestId);
    if (request === undefined) return;
    clearTimeout(request.timeout);
    pending.delete(response.requestId);
    if (response.ok) {
      request.accept(response.value);
    } else {
      request.reject(new Error(response.error ?? 'Utility request failed'));
    }
  };
  const onError = (error: unknown): void => {
    failAll(error instanceof Error ? error : new Error(String(error)));
  };
  const onClose = (): void => {
    failAll(new Error('Utility transport closed'));
  };
  input.port.on('message', onMessage);
  input.port.on('error', onError);
  input.port.on('close', onClose);
  input.port.on('exit', onClose);

  return {
    request(channel: string, payload: unknown): Promise<unknown> {
      if (!(DESKTOP_CHANNELS as readonly string[]).includes(channel)) {
        return Promise.reject(new Error('unknown or disallowed Desktop channel'));
      }
      if (status === 'unhealthy') {
        return Promise.reject(new Error(`Utility is unhealthy: ${reason ?? 'unknown'}`));
      }
      const requestId = input.idGenerator();
      if (pending.has(requestId)) {
        return Promise.reject(new Error('Utility request ID collision'));
      }
      const result = new Promise<unknown>((accept, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          status = 'degraded';
          reason = `request ${requestId} timeout`;
          reject(new Error(`Utility request timeout: ${requestId}`));
        }, input.timeoutMs);
        pending.set(requestId, { accept, reject, timeout });
        try {
          input.port.postMessage({
            type: 'request',
            requestId,
            channel,
            payload,
          });
        } catch (error) {
          clearTimeout(timeout);
          pending.delete(requestId);
          onError(error);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      void result.catch(() => undefined);
      return result;
    },
    health() {
      return {
        status,
        pendingRequests: pending.size,
        ...(reason === undefined ? {} : { reason }),
      };
    },
    close(): void {
      input.port.off?.('message', onMessage);
      input.port.off?.('error', onError);
      input.port.off?.('close', onClose);
      input.port.off?.('exit', onClose);
      failAll(new Error('Utility transport closed'));
    },
  };
}
