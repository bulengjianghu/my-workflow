#!/usr/bin/env node

import { appendFile } from 'node:fs/promises';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const capturePath = process.env.M2_CLAUDE_CAPTURE_PATH;
if (capturePath === undefined) {
  throw new Error('M2_CLAUDE_CAPTURE_PATH is required');
}

process.stdin.setEncoding('utf8');
let stdin = '';
let completed = false;
let idle;

async function complete() {
  if (completed) return;
  completed = true;
  clearTimeout(idle);
  const prompt = stdin.replaceAll('\x04', '').replace(/\r?\n$/u, '');
  await appendFile(capturePath, `${JSON.stringify({
    args: process.argv.slice(2),
    stdin: prompt,
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
  })}\n`);
  process.stdout.write(`${JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: 'claude-session-fixture',
  })}\n`);
  process.stdout.write(`${JSON.stringify({
    type: 'assistant',
    message: {
      content: [{ type: 'text', text: 'fixture assistant output' }],
    },
  })}\n`);
  process.stdout.write(`${JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    structured_output: {
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'claude fixture completed',
        dataJson: '{}',
        commitProposalJson: null,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    },
  })}\n`, () => process.exit(0));
}

process.stdin.on('data', (chunk) => {
  stdin += chunk;
  if (process.env.M2_CLAUDE_REQUIRE_EOF !== '1') {
    clearTimeout(idle);
    idle = setTimeout(() => void complete(), 100);
  }
});
process.stdin.once('end', () => void complete());
