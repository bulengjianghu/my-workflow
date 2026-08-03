#!/usr/bin/env node
/* global process, console, URL */

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { Socket } from 'node:net';
import path from 'node:path';

const REQUIRED_PROXY_HOST = '127.0.0.1';
const REQUIRED_PROXY_PORT = '7897';
const PORT_CHECK_TIMEOUT_MS = 3000;

function fail(message) {
  console.error(`[run-h5player-phase6-scenario] ${message}`);
  process.exit(1);
}

function requireNonEmptyEnv(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    fail(`Missing required environment variable: ${name}`);
  }
  return value;
}

function requireProxyPointsToLocalPort(name, value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(`Environment variable ${name} is not a valid URL`);
  }
  if (parsed.hostname !== REQUIRED_PROXY_HOST || parsed.port !== REQUIRED_PROXY_PORT) {
    fail(`Environment variable ${name} must resolve to ${REQUIRED_PROXY_HOST}:${REQUIRED_PROXY_PORT}`);
  }
}

function checkPortIsListening(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = new Socket();
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));

    socket.connect(Number(port), host);
  });
}

async function requireAccessibleGitDir(repositoryPath) {
  const gitPath = path.join(repositoryPath, '.git');
  try {
    await fs.stat(gitPath);
  } catch {
    fail(`Unable to access .git at ${gitPath}`);
  }
}

function forwardSignalsToChild(child) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }
}

async function main() {
  const repository = requireNonEmptyEnv('H5PLAYER_REPOSITORY');
  const httpProxy = requireNonEmptyEnv('HTTP_PROXY');
  const httpsProxy = requireNonEmptyEnv('HTTPS_PROXY');
  const allProxy = requireNonEmptyEnv('ALL_PROXY');

  requireProxyPointsToLocalPort('HTTP_PROXY', httpProxy);
  requireProxyPointsToLocalPort('HTTPS_PROXY', httpsProxy);
  requireProxyPointsToLocalPort('ALL_PROXY', allProxy);

  const portIsListening = await checkPortIsListening(
    REQUIRED_PROXY_HOST,
    REQUIRED_PROXY_PORT,
    PORT_CHECK_TIMEOUT_MS,
  );
  if (!portIsListening) {
    fail(`No listener detected on ${REQUIRED_PROXY_HOST}:${REQUIRED_PROXY_PORT} within ${PORT_CHECK_TIMEOUT_MS}ms`);
  }

  let repositoryRealPath;
  try {
    repositoryRealPath = await fs.realpath(repository);
  } catch {
    fail(`Unable to resolve realpath for H5PLAYER_REPOSITORY: ${repository}`);
  }

  await requireAccessibleGitDir(repositoryRealPath);

  const child = spawn(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.e2e.config.ts', 'tests/scenarios/h5player-phase6/run-scenario.test.ts'],
    {
      cwd: process.cwd(),
      env: { ...process.env, H5PLAYER_REPOSITORY: repositoryRealPath },
      shell: false,
      stdio: 'inherit',
    },
  );

  forwardSignalsToChild(child);

  child.on('error', (error) => {
    fail(`Failed to start child process: ${error.message}`);
  });

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

main();
