/* global Buffer, process, setImmediate, setInterval, setTimeout */

import { spawn } from 'node:child_process';

const mode = process.argv[2];

if (mode === 'stream') {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  process.stdout.write(Buffer.from('你', 'utf8').subarray(0, 2));
  setTimeout(() => {
    process.stdout.write(Buffer.from('你', 'utf8').subarray(2));
    process.stdout.write(`:${input}:${'x'.repeat(256 * 1024)}`);
    process.stderr.write('diagnostic\n');
  }, 10);
} else if (mode === 'tree') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  process.stdout.write(`${child.pid}\n`);
  setInterval(() => {}, 1000);
} else if (mode === 'wait') {
  setInterval(() => {}, 1000);
} else if (mode === 'spawn-during-grace') {
  process.stdout.write('ready\n');
  process.on('SIGTERM', () => {
    const lateChild = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore' },
    );
    process.stdout.write(`late-child:${lateChild.pid}\n`);
  });
  setInterval(() => {}, 1000);
} else if (mode === 'many-small') {
  for (let index = 0; index < 1000; index += 1) {
    process.stdout.write(`line-${index}\n`);
    await new Promise((resolve) => setImmediate(resolve));
  }
} else if (mode === 'close-stdin') {
  process.stdin.destroy();
  process.exit(0);
} else {
  process.exitCode = 2;
}
