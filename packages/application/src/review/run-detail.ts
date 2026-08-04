type JsonRecord = Readonly<Record<string, unknown>>;

type SourceKind = 'machine' | 'model' | 'human' | 'derived';

export interface RunDetailDependencies {
  readonly readRunPort: {
    readRunRecord(runId: string): Promise<{
      readonly snapshot: JsonRecord;
      readonly state: JsonRecord;
      readonly result?: JsonRecord | null;
      readonly records: readonly JsonRecord[];
      readonly control?: JsonRecord;
    } | undefined>;
  };
  readonly artifactReadPort: {
    getArtifactMetadata(id: string): Promise<JsonRecord | undefined>;
  };
  readonly commitReadPort: {
    getCommit(commit: string): Promise<JsonRecord | undefined>;
  };
}

function stringField(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function recordField(record: JsonRecord, key: string): JsonRecord | undefined {
  const value = record[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : undefined;
}

function stringArray(record: JsonRecord, key: string): readonly string[] {
  const value = record[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function sourceOf(record: JsonRecord): SourceKind {
  const source = record.source;
  if (
    source === 'machine'
    || source === 'model'
    || source === 'human'
    || source === 'derived'
  ) {
    return source;
  }
  return 'derived';
}

function traceRefs(record: JsonRecord): readonly string[] {
  const refs: string[] = [];
  const add = (value: string | undefined): void => {
    if (value !== undefined && !refs.includes(value)) refs.push(value);
  };
  add(stringField(record, 'activationId'));
  add(stringField(record, 'attemptId'));
  add(stringField(record, 'processFactId'));
  add(stringField(record, 'executorId'));
  add(stringField(record, 'decisionPointId'));
  add(stringField(record, 'frameId'));
  add(stringField(record, 'gateResultId'));
  for (const id of stringArray(record, 'artifactIds')) add(id);
  add(stringField(record, 'commit'));
  return refs;
}

function stableSequence(record: JsonRecord): number {
  return typeof record.sequence === 'number' && Number.isSafeInteger(record.sequence)
    ? record.sequence
    : Number.MAX_SAFE_INTEGER;
}

function assertOwned(
  kind: 'artifact' | 'commit',
  runId: string,
  value: JsonRecord | undefined,
): void {
  if (value === undefined) {
    throw new Error(`${kind} metadata is missing`);
  }
  const owner = stringField(value, 'runId') ?? stringField(value, 'ownerRunId');
  if (owner === undefined) {
    throw new Error(`${kind} owner is missing`);
  }
  if (owner !== runId) {
    throw new Error(`${kind} ownership does not match requested run`);
  }
}

export async function queryRunDetail(
  dependencies: RunDetailDependencies,
  query: { readonly runId: string },
) {
  const source = await dependencies.readRunPort.readRunRecord(query.runId);
  if (source === undefined) throw new Error('run record was not found');

  const snapshotRunId = stringField(source.snapshot, 'runId');
  if (snapshotRunId !== undefined && snapshotRunId !== query.runId) {
    throw new Error('run record ownership does not match requested run');
  }

  const result = source.result ?? undefined;
  const records = [...source.records].sort(
    (left, right) => stableSequence(left) - stableSequence(right),
  );
  const timeline = records.map((record) => ({
    ...structuredClone(record),
    source: sourceOf(record),
    traceRefs: traceRefs(record),
  }));

  const processResultByAttemptId = new Map<string, JsonRecord>();
  for (const record of records) {
    const attemptId = stringField(record, 'attemptId');
    if (attemptId !== undefined && record.kind === 'start_process') {
      processResultByAttemptId.set(attemptId, record);
    }
  }

  const attempts = records
    .filter(({ type }) => (
      type === 'AttemptFinished'
      || type === 'AttemptFailed'
      || type === 'AttemptStarted'
    ))
    .map((record) => {
      const attemptId = stringField(record, 'attemptId');
      const effectResult = attemptId === undefined
        ? undefined
        : processResultByAttemptId.get(attemptId);
      const process = recordField(effectResult ?? {}, 'process');
      const outcome = recordField(effectResult ?? {}, 'outcome');
      return {
        id: stringField(record, 'attemptId'),
        status: record.type === 'AttemptFailed'
          ? 'failed'
          : record.type === 'AttemptFinished'
            ? 'finished'
            : 'running',
        nodeId: stringField(record, 'nodeId'),
        activationId: stringField(record, 'activationId'),
        attemptId: stringField(record, 'attemptId'),
        executorId: stringField(record, 'executorId'),
        cli: stringField(record, 'cli'),
        model: stringField(record, 'model'),
        sessionGeneration: record.sessionGeneration,
        promptMode: stringField(record, 'promptMode'),
        promptHash: stringField(record, 'promptHash'),
        sessionRef: stringField(record, 'sessionRef'),
        fallback: stringField(record, 'fallback'),
        processFactRef: stringField(record, 'processFactId'),
        exitCode: record.exitCode,
        signal: record.signal ?? process?.signal,
        timedOut: record.timedOut ?? process?.timedOut,
        cancelled: record.cancelled ?? process?.cancelled,
        errorCode: stringField(record, 'errorCode') ?? stringField(outcome ?? {}, 'code'),
        errorMessage: stringField(record, 'errorMessage')
          ?? stringField(outcome ?? {}, 'message'),
      };
    });

  const gateRecords = records.filter(({ type }) => type === 'GateCompleted');
  const gates = gateRecords.map((record) => ({
    gateId: stringField(record, 'gateId'),
    gateResultRef: stringField(record, 'gateResultId'),
    commit: stringField(record, 'commit'),
    status: stringField(record, 'status'),
    artifactRefs: [...stringArray(record, 'artifactIds')],
  }));
  const artifactIds = [...new Set(gates.flatMap(({ artifactRefs }) => artifactRefs))];
  const artifacts = await Promise.all(artifactIds.map(async (id) => {
    const metadata = await dependencies.artifactReadPort.getArtifactMetadata(id);
    assertOwned('artifact', query.runId, metadata);
    return structuredClone(metadata);
  }));

  const commits = result !== undefined && Array.isArray(result.commits)
    ? result.commits.filter(
        (item): item is JsonRecord =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
  const gitDeliveryKinds = new Set([
    'checkpoint',
    'collaboration_delivery',
    'delivery',
  ]);
  const deliveryCommits = commits.filter((entry) => {
    const kind = stringField(entry, 'kind');
    return kind !== undefined && gitDeliveryKinds.has(kind);
  });
  const commitEvidence = await Promise.all(deliveryCommits.map(async (entry) => {
    const commit = stringField(entry, 'commit');
    if (commit === undefined) throw new Error('Git delivery contains an invalid commit');
    const metadata = await dependencies.commitReadPort.getCommit(commit);
    assertOwned('commit', query.runId, metadata);
    return structuredClone(metadata);
  }));

  const project = recordField(source.snapshot, 'project');
  const workspace = recordField(source.snapshot, 'workspace');
  const decisionPoint = source.control === undefined
    ? undefined
    : recordField(source.control, 'openDecisionPoint');
  return {
    schemaVersion: '1' as const,
    runId: query.runId,
    summary: {
      definitionRevisionId: stringField(source.snapshot, 'definitionRevisionId'),
      definitionContentHash: stringField(source.snapshot, 'definitionContentHash'),
      baselineCommit: project === undefined
        ? undefined
        : stringField(project, 'baselineCommit'),
      status: stringField(source.state, 'status'),
      currentNodeId: stringField(source.state, 'currentNodeId'),
      activeActivationId: source.state.activeActivationId === null
        ? null
        : stringField(source.state, 'activeActivationId'),
      branch: workspace === undefined ? undefined : stringField(workspace, 'branch'),
      worktreeRealpath: workspace === undefined
        ? undefined
        : stringField(workspace, 'worktreeRealpath'),
      finalHead: result === undefined ? undefined : stringField(result, 'finalHead'),
      inputs: structuredClone(recordField(source.snapshot, 'inputs') ?? {}),
    },
    timeline,
    attempts,
    gates,
    artifacts,
    gitDelivery: {
      branch: result === undefined ? undefined : stringField(result, 'branch'),
      finalHead: result === undefined ? undefined : stringField(result, 'finalHead'),
      commits: structuredClone(commits),
      commitEvidence,
    },
    ...(decisionPoint === undefined
      ? {}
      : { decisionPoint: structuredClone(decisionPoint) }),
  };
}
