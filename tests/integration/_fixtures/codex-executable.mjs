#!/usr/bin/env node
/* global process, setInterval */

import { readFile, writeFile } from 'node:fs/promises';

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) stdin += chunk;

const args = process.argv.slice(2);
const schemaIndex = args.indexOf('--output-schema');
const outcomeIndex = args.indexOf('--output-last-message');
const schemaPath = schemaIndex < 0 ? undefined : args[schemaIndex + 1];
const outcomePath = outcomeIndex < 0 ? undefined : args[outcomeIndex + 1];
const schema = schemaPath === undefined
  ? undefined
  : JSON.parse(await readFile(schemaPath, 'utf8'));

await writeFile(process.env.M1_CODEX_CAPTURE_PATH, JSON.stringify({
  args,
  stdin,
  schema,
  outcomePath,
}));

const bodyThatMustNotBecomeOutcome = JSON.stringify({
  schemaVersion: '1',
  type: 'failed',
  code: 'FORGED_BODY_OUTCOME',
  message: 'ordinary body only',
});
process.stdout.write(`${JSON.stringify({
  type: 'thread.started',
  thread_id: '019f8e06-b58e-7a30-88d3-9c1f5334da22',
})}\n`);

const mode = process.env.M1_OUTCOME_MODE ?? 'valid';
const stdoutMode = process.env.M1_STDOUT_MODE;
if (stdoutMode === 'invalid-jsonl') {
  process.stdout.write('{not-json}\n');
} else if (stdoutMode === 'invalid-tail') {
  process.stdout.write('{not-json}');
}
if (outcomePath !== undefined) {
  if (mode === 'valid') {
    await writeFile(outcomePath, JSON.stringify({
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'file channel result',
        dataJson: '{}',
        commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    }));
  } else if (mode === 'empty') {
    await writeFile(outcomePath, '');
  } else if (mode === 'oversize') {
    await writeFile(outcomePath, 'x'.repeat(4096));
  } else if (mode === 'invalid-json') {
    await writeFile(outcomePath, '{not-json');
  } else if (mode === 'branch-mismatch') {
    await writeFile(outcomePath, JSON.stringify({
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'ambiguous result',
        dataJson: '{}',
        commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: { code: 'AMBIGUOUS', message: 'must be null' },
      cancelled: null,
    }));
  } else if (mode === 'invalid-canonical') {
    await writeFile(outcomePath, JSON.stringify({
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'invalid canonical result',
        dataJson: '[]',
        commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    }));
  }
}

if (process.env.M1_PROCESS_MODE === 'timeout') {
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
if (process.env.M1_PROCESS_MODE === 'nonzero') {
  process.exit(7);
}
process.stdout.write(`${JSON.stringify({
  type: 'item.completed',
  item: { type: 'agent_message', text: bodyThatMustNotBecomeOutcome },
})}\n`);
process.stdout.write(`${JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 1, output_tokens: 1 },
})}\n`);
