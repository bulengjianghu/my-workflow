#!/usr/bin/env node
/* global process */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version')) {
  process.stdout.write('codex-cli 0.143.0\n');
  process.exit(0);
}

const isResume = argv.includes('resume');

function readOptionValue(flag) {
  const index = argv.indexOf(flag);
  if (index === -1 || index + 1 >= argv.length) {
    return undefined;
  }
  return argv[index + 1];
}

const cwd = isResume ? process.cwd() : readOptionValue('-C') ?? process.cwd();
const outputLastMessagePath = readOptionValue('--output-last-message');
const threadId = 'm5-codex-thread';

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

const prompt = readStdin();

const headMatch = /HEAD=([0-9a-f]{40})/u.exec(prompt);
if (!headMatch) {
  throw new Error('m5-codex-writer: missing HEAD in prompt');
}
const head = headMatch[1];

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

emit({ type: 'thread.started', thread_id: threadId });

emit({
  type: 'item.completed',
  item: {
    type: 'agent_message',
    text: isResume ? 'm5-codex resume agent message' : 'm5-codex start agent message',
  },
});

if (!outputLastMessagePath) {
  emit({ type: 'turn.completed' });
  process.exit(0);
}

if (!isResume) {
  writeFileSync(join(cwd, 'm5-impl-output.txt'), 'm5-codex-writer implementation output\n');

  const issueJson = JSON.stringify({
    schemaVersion: '1',
    classification: 'test_fixture_defect',
    reproduction: {
      steps: ['Run the frozen M5 regression case.'],
    },
    expected: 'The test contract remains valid.',
    actual: 'The implementation requires a historical test clarification.',
    evidence: [],
    workspace: {
      startHead: head,
      currentHead: head,
    },
    requestedAction: 'Re-run the historical test node and return a scoped delivery.',
  });

  writeFileSync(
    outputLastMessagePath,
    JSON.stringify({
      schemaVersion: '1',
      type: 'collaboration_requested',
      completed: null,
      collaborationRequested: {
        issueJson,
      },
      waitingForUser: null,
      failed: null,
      cancelled: null,
    }),
  );
} else {
  writeFileSync(join(cwd, 'm5-impl-output.txt'), 'resumed\n');

  const dataJson = JSON.stringify({
    threadId,
    cwd,
  });

  const commitProposalJson = JSON.stringify({
    schemaVersion: '1',
    subject: 'Complete M5 implementation after collaboration',
    expectedPaths: ['m5-impl-output.txt'],
  });

  writeFileSync(
    outputLastMessagePath,
    JSON.stringify({
      schemaVersion: '1',
      type: 'completed',
      completed: {
        summary: 'm5-codex-writer resumed and completed the requested work',
        dataJson,
        commitProposalJson,
      },
      collaborationRequested: null,
      waitingForUser: null,
      failed: null,
      cancelled: null,
    }),
  );
}

emit({ type: 'turn.completed' });
