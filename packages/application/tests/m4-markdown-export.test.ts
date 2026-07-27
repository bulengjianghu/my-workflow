import { describe, expect, test, vi } from 'vitest';

import * as application from '../src/index.js';

type ExportRunMarkdown = (
  dependencies: Readonly<Record<string, unknown>>,
  command: {
    readonly runId: string;
    readonly destination: string;
  },
) => Promise<Readonly<Record<string, unknown>>>;

const exportRunMarkdown = (application as unknown as {
  readonly exportRunMarkdown: ExportRunMarkdown;
}).exportRunMarkdown;

const secret = 'sk-live-m4-do-not-export';

function runDetail() {
  return {
    schemaVersion: '1',
    runId: 'run:m4-export',
    summary: {
      definitionRevisionId: 'revision:m4',
      status: 'Completed',
      baselineCommit: '1'.repeat(40),
      finalHead: '3'.repeat(40),
      inputs: { requirement: `token=${secret}` },
    },
    timeline: [
      {
        sequence: 1,
        source: 'machine',
        type: 'ActivationStarted',
        traceRefs: ['activation:test:1'],
      },
      {
        sequence: 2,
        source: 'model',
        type: 'ModelOutcomeAccepted',
        body: `accidental credential ${secret}`,
        traceRefs: ['attempt:test:1'],
      },
      {
        sequence: 3,
        source: 'human',
        type: 'HumanDecisionResolved',
        traceRefs: ['decision:continue'],
      },
    ],
    gates: [{
      gateId: 'gate:unit',
      status: 'passed',
      commit: '3'.repeat(40),
      artifactRefs: ['artifact:gate:stdout'],
    }],
    gitDelivery: {
      branch: 'my-workflow/run-m4-export',
      finalHead: '3'.repeat(40),
      commits: [
        { kind: 'checkpoint', commit: '2'.repeat(40) },
        { kind: 'delivery', commit: '3'.repeat(40) },
      ],
    },
  };
}

describe('M4.3 atomic and re-redacted Markdown export', () => {
  test('generates the core process and commit chain, redacts again, then performs one atomic write', async () => {
    const generated: string[] = [];
    const writeAtomically = vi.fn(async (input: {
      readonly runId: string;
      readonly relativePath: string;
      readonly content: string;
    }) => ({
      id: 'artifact:report',
      relativePath: input.relativePath,
      contentHash: `sha256:${'c'.repeat(64)}`,
      sizeBytes: Buffer.byteLength(input.content),
    }));
    const redactAndScan = vi.fn(async (content: string) => {
      generated.push(content);
      return {
        safe: true,
        content: content.replaceAll(secret, '[REDACTED]'),
        findings: [{ kind: 'credential', count: 2 }],
      };
    });

    const exported = await exportRunMarkdown({
      queryRunDetail: vi.fn(async () => runDetail()),
      safetyPort: { redactAndScan },
      markdownExportPort: { writeAtomically },
    }, {
      runId: 'run:m4-export',
      destination: 'report.md',
    });

    expect(redactAndScan).toHaveBeenCalledOnce();
    expect(generated[0]).toContain(secret);
    expect(writeAtomically).toHaveBeenCalledOnce();
    const write = writeAtomically.mock.calls[0]![0];
    expect(write).toMatchObject({
      runId: 'run:m4-export',
      relativePath: 'report.md',
    });
    expect(write.content).not.toContain(secret);
    expect(write.content).toContain('[REDACTED]');
    expect(write.content).toMatch(/revision:m4/u);
    expect(write.content).toMatch(/ActivationStarted/u);
    expect(write.content).toMatch(/gate:unit/u);
    expect(write.content).toMatch(new RegExp('2'.repeat(40), 'u'));
    expect(write.content).toMatch(new RegExp('3'.repeat(40), 'u'));
    expect(exported).toMatchObject({
      runId: 'run:m4-export',
      artifact: {
        id: 'artifact:report',
        relativePath: 'report.md',
      },
    });
  });

  test('does not write when the second safety scan still reports sensitive content', async () => {
    const writeAtomically = vi.fn();
    await expect(exportRunMarkdown({
      queryRunDetail: vi.fn(async () => runDetail()),
      safetyPort: {
        redactAndScan: vi.fn(async (content: string) => ({
          safe: false,
          content,
          findings: [{ kind: 'unredacted_credential', count: 1 }],
        })),
      },
      markdownExportPort: { writeAtomically },
    }, {
      runId: 'run:m4-export',
      destination: 'report.md',
    })).rejects.toThrow(/sensitive|redact|safe/i);
    expect(writeAtomically).not.toHaveBeenCalled();
  });

  test('leaves RunResult unchanged when rendering, safety, or the atomic file write fails', async () => {
    const originalResult = Object.freeze({
      schemaVersion: '1',
      runId: 'run:m4-export',
      status: 'Completed',
      finalHead: '3'.repeat(40),
    });
    const readResult = vi.fn(async () => structuredClone(originalResult));
    const runResultWrite = vi.fn();
    const writeAtomically = vi.fn(async () => {
      throw new Error('DISK_FULL');
    });

    await expect(exportRunMarkdown({
      queryRunDetail: vi.fn(async () => runDetail()),
      readRunPort: { readResult },
      runResultWrite,
      safetyPort: {
        redactAndScan: vi.fn(async (content: string) => ({
          safe: true,
          content: content.replaceAll(secret, '[REDACTED]'),
          findings: [],
        })),
      },
      markdownExportPort: { writeAtomically },
    }, {
      runId: 'run:m4-export',
      destination: 'report.md',
    })).rejects.toThrow('DISK_FULL');

    expect(runResultWrite).not.toHaveBeenCalled();
    expect(await readResult()).toEqual(originalResult);
  });

  test.each([
    '../report.md',
    '/tmp/report.md',
    'nested/../../report.md',
  ])('rejects an export path outside run-files ownership: %s', async (destination) => {
    const writeAtomically = vi.fn();
    await expect(exportRunMarkdown({
      queryRunDetail: vi.fn(async () => runDetail()),
      safetyPort: {
        redactAndScan: vi.fn(async (content: string) => ({
          safe: true,
          content,
          findings: [],
        })),
      },
      markdownExportPort: { writeAtomically },
    }, {
      runId: 'run:m4-export',
      destination,
    })).rejects.toThrow(/path|relative|owned|destination/i);
    expect(writeAtomically).not.toHaveBeenCalled();
  });
});
