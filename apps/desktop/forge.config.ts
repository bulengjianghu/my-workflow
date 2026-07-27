import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { rebuild } from '@electron/rebuild';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspaceNodeModules = fileURLToPath(
  new URL('../../node_modules/', import.meta.url),
);

const nativeRuntimeModules = [
  'better-sqlite3',
  'bindings',
  'file-uri-to-path',
  'node-pty',
] as const;

const config: ForgeConfig = {
  packagerConfig: {
    asar: {
      unpack: '**/*.node',
    },
    afterCopy: [
      (buildPath, _electronVersion, _platform, _arch, callback) => {
        const destination = join(buildPath, 'node_modules');
        void mkdir(destination, { recursive: true }).then(async () => {
          await Promise.all(nativeRuntimeModules.map(async (moduleName) => {
            await cp(
              join(workspaceNodeModules, moduleName),
              join(destination, moduleName),
              { recursive: true },
            );
          }));
          await rebuild({
            buildPath,
            electronVersion: _electronVersion,
            platform: (
              _platform === 'mas' ? 'darwin' : _platform
            ) as NodeJS.Platform,
            arch: _arch,
            force: true,
            onlyModules: ['better-sqlite3', 'node-pty'],
          });
        }).then(
          () => callback(),
          (error: unknown) => callback(
            error instanceof Error ? error : new Error(String(error)),
          ),
        );
      },
    ],
  },
  makers: [],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main/index.ts',
          config: 'vite.main.config.ts',
        },
        {
          entry: 'src/preload/index.ts',
          config: 'vite.preload.config.ts',
        },
        {
          entry: 'src/utility/runtime.ts',
          config: 'vite.utility.config.ts',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
      concurrent: false,
    }),
  ],
};

export default config;
