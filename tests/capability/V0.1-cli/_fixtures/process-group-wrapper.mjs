import { spawn } from 'node:child_process';
import process from 'node:process';
import { setInterval } from 'node:timers';

const executable = process.argv[2];
const encodedArguments = process.argv[3];
if (executable === undefined || encodedArguments === undefined) {
  throw new Error('executable and JSON arguments are required');
}

const argumentsForCli = JSON.parse(encodedArguments);
if (!Array.isArray(argumentsForCli) || !argumentsForCli.every((value) => typeof value === 'string')) {
  throw new Error('arguments must be a JSON string array');
}

const cli = spawn(executable, argumentsForCli, {
  env: process.env,
  shell: false,
  stdio: 'ignore',
});
const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  env: process.env,
  shell: false,
  stdio: 'ignore',
});

process.stdout.write(
  `${JSON.stringify({ cliPid: cli.pid, sentinelPid: sentinel.pid, wrapperPid: process.pid })}\n`,
);
setInterval(() => {}, 1000);
