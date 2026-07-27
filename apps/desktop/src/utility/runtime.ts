import { createDesktopUtilityComposition } from './composition.js';
import { runPackagedRuntimeSmoke } from './package-runtime-smoke.js';
import { createRuntimeDependencies } from './runtime-dependencies.js';

const utilityParentPort = process.parentPort;
if (utilityParentPort === undefined || utilityParentPort === null) {
  throw new Error('Utility runtime requires an Electron parent port');
}

interface RequestMessage {
  readonly type: 'request';
  readonly requestId: string;
  readonly channel: string;
  readonly payload: unknown;
}

interface ConfigureMessage {
  readonly type: 'configure';
  readonly senderId: number;
  readonly runtimeRoot: string;
}

function configureOf(value: unknown): ConfigureMessage | undefined {
  if (
    typeof value !== 'object'
    || value === null
    || Array.isArray(value)
    || Reflect.get(value, 'type') !== 'configure'
    || typeof Reflect.get(value, 'senderId') !== 'number'
    || typeof Reflect.get(value, 'runtimeRoot') !== 'string'
  ) {
    return undefined;
  }
  return value as unknown as ConfigureMessage;
}

function requestOf(value: unknown): RequestMessage | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  if (
    Reflect.get(value, 'type') !== 'request'
    || typeof Reflect.get(value, 'requestId') !== 'string'
    || typeof Reflect.get(value, 'channel') !== 'string'
  ) {
    return undefined;
  }
  return value as unknown as RequestMessage;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`package runtime smoke requires ${name}`);
  }
  return value;
}

async function runSmoke(): Promise<void> {
  const outputPath = process.env.MY_WORKFLOW_PACKAGE_RUNTIME_SMOKE_OUTPUT;
  if (outputPath === undefined) {
    utilityParentPort.postMessage({ type: 'package-smoke-result', ok: true });
    return;
  }
  await runPackagedRuntimeSmoke({
    outputPath,
    databasePath: requiredEnvironment('MY_WORKFLOW_PACKAGE_RUNTIME_DATABASE'),
    repository: requiredEnvironment('MY_WORKFLOW_PACKAGE_RUNTIME_REPOSITORY'),
    baseline: requiredEnvironment('MY_WORKFLOW_PACKAGE_RUNTIME_BASELINE'),
    worktreesRoot: requiredEnvironment('MY_WORKFLOW_PACKAGE_RUNTIME_WORKTREES'),
  });
  utilityParentPort.postMessage({ type: 'package-smoke-result', ok: true });
}

let senderId: number | undefined;
let composition: Promise<ReturnType<typeof createDesktopUtilityComposition>>
  | undefined;

if (process.env.MY_WORKFLOW_PACKAGE_SMOKE === '1') {
  void runSmoke().catch((error: unknown) => {
    utilityParentPort.postMessage({
      type: 'package-smoke-result',
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  });
} else {
  utilityParentPort.on('message', (event) => {
    const data = event.data;
    const configure = configureOf(data);
    if (configure !== undefined) {
      if (configure.runtimeRoot.length === 0) {
        throw new Error('Utility runtime root is required');
      }
      const { runtimeRoot } = configure;
      senderId = configure.senderId;
      composition = createRuntimeDependencies({
        runtimeRoot,
        senderPolicy: {
          isAllowed: (candidate) =>
            senderId !== undefined && candidate === senderId,
        },
      }).then(createDesktopUtilityComposition);
      return;
    }
    const request = requestOf(data);
    const currentSenderId = senderId;
    if (
      request === undefined
      || currentSenderId === undefined
      || composition === undefined
    ) {
      return;
    }
    void composition.then(async ({ handle }) => handle({
      senderId: currentSenderId,
      channel: request.channel,
      payload: request.payload,
    })).then(
      (value) => {
        utilityParentPort.postMessage({
          type: 'response',
          requestId: request.requestId,
          ok: true,
          value,
        });
      },
      (error: unknown) => {
        utilityParentPort.postMessage({
          type: 'response',
          requestId: request.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  });
}
