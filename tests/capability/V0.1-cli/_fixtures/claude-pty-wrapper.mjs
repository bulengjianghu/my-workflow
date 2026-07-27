import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';

const executable = process.argv[2];
const encodedArguments = process.argv[3];
if (executable === undefined || encodedArguments === undefined) {
  throw new Error('Claude executable and JSON arguments are required');
}
const argumentsForClaude = JSON.parse(encodedArguments);
if (!Array.isArray(argumentsForClaude) || !argumentsForClaude.every((value) => typeof value === 'string')) {
  throw new Error('Claude arguments must be a JSON string array');
}

const noEcho = spawnSync('/bin/stty', ['-echo'], { shell: false, stdio: 'inherit' });
if (noEcho.status !== 0) throw new Error('Unable to disable PTY echo');
process.stdout.write('\u001b[?2026h');

const claude = spawn(executable, argumentsForClaude, {
  env: process.env,
  shell: false,
  stdio: ['pipe', 'inherit', 'inherit'],
});

process.stdin.pipe(claude.stdin);
const signalHandlers = new Map();
let receivedSignal = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  const handler = () => {
    receivedSignal ??= signal;
    claude.kill(signal);
  };
  signalHandlers.set(signal, handler);
  process.on(signal, handler);
}
claude.once('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
claude.once('exit', (exitCode, signal) => {
  for (const [forwardedSignal, handler] of signalHandlers) {
    process.removeListener(forwardedSignal, handler);
  }
  const terminationSignal = signal ?? receivedSignal;
  spawnSync('/bin/stty', ['echo'], { shell: false, stdio: 'inherit' });
  if (terminationSignal !== null) {
    process.kill(process.pid, terminationSignal);
    return;
  }
  process.exitCode = exitCode ?? 1;
});
