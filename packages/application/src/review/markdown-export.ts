type JsonRecord = Readonly<Record<string, unknown>>;

export interface MarkdownExportDependencies {
  readonly queryRunDetail: (
    query: { readonly runId: string },
  ) => Promise<JsonRecord>;
  readonly safetyPort: {
    redactAndScan(content: string): Promise<{
      readonly safe: boolean;
      readonly content: string;
      readonly findings: readonly unknown[];
    }>;
  };
  readonly markdownExportPort: {
    writeAtomically(input: {
      readonly runId: string;
      readonly relativePath: string;
      readonly content: string;
    }): Promise<JsonRecord>;
  };
}

function asRecord(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function asRecords(value: unknown): readonly JsonRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is JsonRecord =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
}

function value(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function tableRows(records: readonly JsonRecord[], fields: readonly string[]): string {
  const header = `| ${fields.join(' | ')} |`;
  const separator = `| ${fields.map(() => '---').join(' | ')} |`;
  const rows = records.map((record) =>
    `| ${fields.map((field) =>
      value(record[field]).replaceAll('|', '\\|').replaceAll('\n', '<br>')).join(' | ')} |`);
  return [header, separator, ...rows].join('\n');
}

function renderRunMarkdown(detail: JsonRecord): string {
  const summary = asRecord(detail.summary);
  const timeline = asRecords(detail.timeline);
  const attempts = asRecords(detail.attempts);
  const gates = asRecords(detail.gates);
  const artifacts = asRecords(detail.artifacts);
  const gitDelivery = asRecord(detail.gitDelivery);
  const commits = asRecords(gitDelivery.commits);
  const commitEvidence = asRecords(gitDelivery.commitEvidence);
  return [
    `# Run ${value(detail.runId)}`,
    '',
    '## Frozen input',
    '',
    `- Definition revision: ${value(summary.definitionRevisionId)}`,
    `- Definition hash: ${value(summary.definitionContentHash)}`,
    `- Baseline: ${value(summary.baselineCommit)}`,
    `- Status: ${value(summary.status)}`,
    `- Current node: ${value(summary.currentNodeId)}`,
    `- Active activation: ${value(summary.activeActivationId)}`,
    `- Branch: ${value(summary.branch)}`,
    `- Worktree: ${value(summary.worktreeRealpath)}`,
    `- Final HEAD: ${value(summary.finalHead)}`,
    `- Inputs: ${value(summary.inputs)}`,
    '',
    '## Timeline',
    '',
    tableRows(timeline, ['sequence', 'source', 'type', 'body', 'traceRefs']),
    '',
    '## Attempts',
    '',
    tableRows(attempts, [
      'activationId',
      'attemptId',
      'executorId',
      'cli',
      'model',
      'sessionGeneration',
      'promptMode',
      'promptHash',
      'sessionRef',
      'fallback',
      'processFactRef',
      'exitCode',
      'signal',
      'timedOut',
      'cancelled',
      'errorCode',
      'errorMessage',
    ]),
    '',
    '## Errors and commit proposals',
    '',
    tableRows(timeline, [
      'sequence',
      'type',
      'errorCode',
      'errorMessage',
      'proposalId',
      'proposalMessage',
      'expectedPaths',
      'traceRefs',
    ]),
    '',
    '## Gates',
    '',
    tableRows(gates, ['gateId', 'status', 'commit', 'artifactRefs']),
    '',
    '## Artifacts',
    '',
    tableRows(artifacts, [
      'id',
      'ownerRunId',
      'contentHash',
      'sizeBytes',
    ]),
    '',
    '## Git delivery',
    '',
    `- Branch: ${value(gitDelivery.branch)}`,
    `- Final HEAD: ${value(gitDelivery.finalHead)}`,
    '',
    tableRows(commits, ['kind', 'commit']),
    '',
    '## Commit evidence',
    '',
    tableRows(commitEvidence, [
      'commit',
      'ownerRunId',
      'subject',
      'diffSummary',
    ]),
    '',
  ].join('\n');
}

function validDestination(destination: string): boolean {
  return destination === 'report.md';
}

export async function exportRunMarkdown(
  dependencies: MarkdownExportDependencies,
  command: {
    readonly runId: string;
    readonly destination: string;
  },
) {
  if (!validDestination(command.destination)) {
    throw new Error('Markdown destination must be the owned relative report.md path');
  }
  const detail = await dependencies.queryRunDetail({ runId: command.runId });
  const rendered = renderRunMarkdown(detail);
  const safety = await dependencies.safetyPort.redactAndScan(rendered);
  if (!safety.safe) {
    throw new Error('Markdown export still contains sensitive content after redaction');
  }
  const artifact = await dependencies.markdownExportPort.writeAtomically({
    runId: command.runId,
    relativePath: command.destination,
    content: safety.content,
  });
  const publicArtifact = Object.fromEntries(
    Object.entries(artifact).filter(([key]) => key !== 'path'),
  );
  return {
    schemaVersion: '1' as const,
    runId: command.runId,
    artifact: publicArtifact,
    redactionFindings: structuredClone(safety.findings),
  };
}
