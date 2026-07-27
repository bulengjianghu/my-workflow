interface WindowPort {
  readonly webContents: { readonly id: number };
  on(event: 'closed', listener: () => void): unknown;
}

interface UtilityPort {
  kill(): unknown;
}

interface TransportPort {
  request(channel: string, payload: unknown): Promise<unknown>;
  close(): void;
  health(): Readonly<Record<string, unknown>>;
}

interface DesktopLifecycleDependencies {
  readonly createWindow: () => WindowPort;
  readonly spawnUtility: () => UtilityPort;
  readonly createTransport: (input: {
    readonly window: WindowPort;
    readonly utility: UtilityPort;
  }) => TransportPort;
  readonly ipc: {
    register(channel: string, input: {
      readonly window: WindowPort;
      readonly transport: TransportPort;
    }): void;
    remove(channel: string): void;
  };
  readonly channels: readonly string[];
}

export function createDesktopLifecycle(
  dependencies: DesktopLifecycleDependencies,
) {
  let active: {
    readonly window: WindowPort;
    readonly utility: UtilityPort;
    readonly transport: TransportPort;
  } | undefined;

  const stop = (): void => {
    const current = active;
    if (current === undefined) return;
    active = undefined;
    for (const channel of dependencies.channels) dependencies.ipc.remove(channel);
    current.transport.close();
    current.utility.kill();
  };

  const openWindow = (): WindowPort => {
    if (active !== undefined) return active.window;
    const window = dependencies.createWindow();
    const utility = dependencies.spawnUtility();
    const transport = dependencies.createTransport({ window, utility });
    active = { window, utility, transport };
    for (const channel of dependencies.channels) {
      dependencies.ipc.register(channel, { window, transport });
    }
    window.on('closed', () => {
      if (active?.window === window) stop();
    });
    return window;
  };

  return {
    openWindow,
    activate: openWindow,
    dispose: stop,
    health(): Readonly<Record<string, unknown>> {
      return active === undefined
        ? {
            status: 'stopped',
            windowOpen: false,
            utilityRunning: false,
          }
        : {
            ...active.transport.health(),
            windowOpen: true,
            utilityRunning: true,
          };
    },
  };
}
