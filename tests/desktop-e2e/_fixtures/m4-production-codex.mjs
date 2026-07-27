#!/usr/bin/env node
/* global process, setInterval */

import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) stdin += chunk;

const args = process.argv.slice(2);
const outcomeIndex = args.indexOf('--output-last-message');
const outcomePath = outcomeIndex < 0 ? undefined : args[outcomeIndex + 1];
const mode = process.env.M4_PRODUCTION_CODEX_MODE ?? 'delivery';

process.stdout.write(`${JSON.stringify({
  type: 'thread.started',
  thread_id: '019faaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee',
})}\n`);

if (mode === 'long-running') {
  const child = spawn(process.execPath, [
    '-e',
    'setInterval(() => {}, 1000)',
  ], {
    detached: false,
    stdio: 'ignore',
  });
  if (process.env.M4_PRODUCTION_CHILD_PID_PATH !== undefined) {
    await writeFile(
      process.env.M4_PRODUCTION_CHILD_PID_PATH,
      String(child.pid),
    );
  }
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

if (outcomePath === undefined) {
  throw new Error('production Codex fixture requires --output-last-message');
}

await writeFile(
  join(process.cwd(), 'm4-e2e-output.txt'),
  `deterministic production execution\n${stdin.length}\n`,
);
await writeFile(outcomePath, JSON.stringify({
  schemaVersion: '1',
  type: 'completed',
  completed: {
    summary: 'Deterministic production Electron execution completed.',
    dataJson: '{}',
    commitProposalJson: JSON.stringify({
      schemaVersion: '1',
      subject: 'Record deterministic M4 E2E output',
      expectedPaths: ['m4-e2e-output.txt'],
    }),
  },
  collaborationRequested: null,
  waitingForUser: null,
  failed: null,
  cancelled: null,
}));
process.stdout.write(`${JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 1, output_tokens: 1 },
})}\n`);
