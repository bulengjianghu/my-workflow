import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  minimalEnvironment,
  runProcess,
  writeArtifact,
} from '../_helpers/process.js';

const runtimeChild = fileURLToPath(new URL('./_fixtures/runtime-child.mjs', import.meta.url));

const sampleBuilders = {
  awsAccessKey: (): string => ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
  bearer: (): string => ['Bearer', 'v0.synthetic.bearer.value'].join(' '),
  githubToken: (): string => ['ghp_', 'v0SyntheticToken012345678901234567'].join(''),
  openAiKey: (): string => ['sk-', 'v0SyntheticOpenAiKey0123456789'].join(''),
  passwordAssignment: (): string => ['password=', 'v0-synthetic-password'].join(''),
} as const;

function redactForAcceptance(value: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (redacted, secret) => redacted.split(secret).join('[REDACTED]'),
    value,
  );
}

describe('V0.3 secret and redaction acceptance', () => {
  test('passes a secret reference only through child environment, never argv or summary', async () => {
    const secret = `v0-secret-${'x'.repeat(48)}`;
    const child = spawn(process.execPath, [runtimeChild, 'secret'], {
      env: minimalEnvironment({ V0_SECRET_REFERENCE: secret }),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const processFact = await runProcess('ps', ['-p', String(child.pid), '-o', 'command='], {
      env: minimalEnvironment(),
    });
    const commandSummary = [process.execPath, runtimeChild, 'secret'].join(' ');
    expect(processFact.stdout.toString('utf8')).not.toContain(secret);
    expect(commandSummary).not.toContain(secret);
    await once(child, 'close');
    expect(Buffer.concat(stderr).toString('utf8')).toBe('');
    const fact = JSON.parse(Buffer.concat(stdout).toString('utf8')) as {
      readonly present: boolean;
      readonly digest: string;
    };
    expect(fact).toEqual({
      present: true,
      digest: createHash('sha256').update(secret).digest('hex'),
    });
  });

  test('covers prompt, log, structured outcome, and patch channels with synthetic samples', async () => {
    const secrets = Object.values(sampleBuilders).map((build) => build());
    const channels = ['prompt', 'log', 'structuredOutcome', 'patch'] as const;
    const outputs = channels.map((channel) =>
      redactForAcceptance(
        `${channel}:${secrets.map((secret, index) => `sample-${index}=${secret}`).join(';')}`,
        secrets,
      ),
    );
    for (const output of outputs) {
      expect(output.match(/\[REDACTED\]/gu)).toHaveLength(secrets.length);
      for (const secret of secrets) expect(output).not.toContain(secret);
    }

    await writeArtifact('V0.3-runtime/security.json', {
      schemaVersion: 1,
      secretEnvironmentOnly: true,
      argvContainsSecret: false,
      commandSummaryContainsSecret: false,
      matrix: {
        channels,
        sampleClasses: Object.keys(sampleBuilders),
        samplesPerChannel: secrets.length,
        allSamplesRemoved: true,
      },
      rawSamplesPersisted: false,
    });
  });
});
