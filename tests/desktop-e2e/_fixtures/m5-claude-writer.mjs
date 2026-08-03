#!/usr/bin/env node
/* global process */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

if (args[0] === '--version') {
  process.stdout.write('2.1.0 (Claude Code)\n');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(`${JSON.stringify({ loggedIn: true })}\n`);
  process.exit(0);
}

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) stdin += chunk;

const sessionIndex = args.indexOf('--session-id');
const resumeIndex = args.indexOf('--resume');
const sessionId = sessionIndex >= 0
  ? args[sessionIndex + 1]
  : resumeIndex >= 0
    ? args[resumeIndex + 1]
    : 'm5-claude-fallback-session';

const binDirectory = dirname(fileURLToPath(import.meta.url));
const stateDirectory = join(binDirectory, '..', 'm5-state');
mkdirSync(stateDirectory, { recursive: true });
const counterPath = join(stateDirectory, 'test-round.txt');
let round = 1;
try {
  round = Number(readFileSync(counterPath, 'utf8').trim()) + 1;
} catch {
  round = 1;
}
writeFileSync(counterPath, String(round));

writeFileSync(
  join(process.cwd(), 'm5-test-output.txt'),
  round === 1 ? `red:${stdin.length}\n` : `green:${stdin.length}\n`,
);

function emit(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

emit({ type: 'system', subtype: 'init', session_id: sessionId });
emit({
  type: 'result',
  structured_output: {
    schemaVersion: '1',
    type: 'completed',
    completed: {
      summary: round === 1
        ? 'Delivered the failing M5 regression test.'
        : 'Repaired the M5 regression test fixture for the collaboration return.',
      dataJson: '{}',
      commitProposalJson: JSON.stringify({
        schemaVersion: '1',
        subject: round === 1
          ? 'Add failing M5 regression test'
          : 'Repair M5 regression test fixture',
        expectedPaths: ['m5-test-output.txt'],
      }),
    },
    collaborationRequested: null,
    waitingForUser: null,
    failed: null,
    cancelled: null,
  },
});
