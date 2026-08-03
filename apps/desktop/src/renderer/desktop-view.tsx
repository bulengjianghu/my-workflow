import { useState } from 'react';

type JsonRecord = Readonly<Record<string, unknown>>;

interface DesktopApi {
  readonly validateDefinition?: (input: unknown) => Promise<unknown> | unknown;
  readonly createDefinitionRevision?: (input: unknown) => Promise<unknown> | unknown;
  readonly prepareRun?: (input: unknown) => Promise<unknown> | unknown;
  readonly previewPrompt?: (input: unknown) => Promise<unknown> | unknown;
  readonly startRun?: (input: unknown) => Promise<unknown> | unknown;
  readonly cancelRun?: (input: unknown) => Promise<unknown> | unknown;
  readonly submitHumanDecision?: (input: unknown) => Promise<unknown> | unknown;
  readonly getRunDetail?: (input: unknown) => Promise<unknown> | unknown;
  readonly exportRunMarkdown?: (input: unknown) => Promise<unknown> | unknown;
}

interface DesktopProps {
  readonly api: DesktopApi;
  readonly editor: {
    readonly nodes?: readonly JsonRecord[];
    readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
    readonly revision?: JsonRecord;
  };
  readonly run?: JsonRecord;
  readonly runDetail?: JsonRecord;
  readonly promptPreview?: JsonRecord;
  readonly exportResult?: JsonRecord;
  readonly runError?: string | null;
}

function text(value: unknown): string {
  if (value === undefined || value === null) return '—';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function records(value: unknown): readonly JsonRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is JsonRecord =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
}

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function invoke(
  operation: ((input: unknown) => Promise<unknown> | unknown) | undefined,
  input: unknown,
): void {
  if (operation !== undefined) void Promise.resolve(operation(input));
}

const defaultNode: JsonRecord = {
  id: 'test',
  type: 'agent',
  executorId: 'executor:test',
  inputIds: ['input:requirements'],
  gateIds: [],
  writeScope: ['tests/**'],
  failurePolicyId: 'failure:stop',
  commitPolicyId: 'commit:delivery',
  admissionPolicyId: 'admission:default',
  decisionPolicyIds: [],
};

function definitionFromNodes(
  base: JsonRecord,
  nodes: readonly JsonRecord[],
): JsonRecord {
  const linearOrder = nodes.map((node) => String(node.id ?? ''));
  const nextNodeById = Object.fromEntries(linearOrder.map((nodeId, index) => [
    nodeId,
    linearOrder[index + 1] ?? null,
  ]));
  return {
    ...base,
    schemaVersion: '1',
    nodes,
    linearOrder,
    nextNodeById,
    collaborationByRequester: record(base.collaborationByRequester),
  };
}

export function DesktopApp({
  api,
  editor,
  run = {},
  runDetail = {},
  promptPreview = {},
  exportResult = {},
  runError = null,
}: DesktopProps) {
  const seedNodes = editor.nodes !== undefined && editor.nodes.length > 0
    ? editor.nodes
    : [defaultNode];
  const initialDefinition = {
    schemaVersion: '1',
    ...definitionFromNodes({}, seedNodes),
    collaborationByRequester: {},
  };
  const [definitionText, setDefinitionText] = useState(
    JSON.stringify(initialDefinition, null, 2),
  );
  const [draftNodes, setDraftNodes] = useState<readonly JsonRecord[]>(seedNodes);
  const [projectId, setProjectId] = useState('project:local');
  const [projectRoot, setProjectRoot] = useState('');
  const [baselineCommit, setBaselineCommit] = useState('');
  const [securityPolicyId, setSecurityPolicyId] = useState('security:default');
  const [executionConfigsText, setExecutionConfigsText] = useState(JSON.stringify({
    'executor:test': {
      executorId: 'executor:test',
      modelConfigId: 'model:codex',
      writeScope: ['tests/**'],
    },
  }, null, 2));
  const [inputsText, setInputsText] = useState(JSON.stringify({
    'input:requirements': '',
  }, null, 2));
  const [contextText, setContextText] = useState('[]');
  const [gateDefinitionsText, setGateDefinitionsText] = useState('{}');
  const [decisionInput, setDecisionInput] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const parseJson = (label: string, source: string): unknown => {
    try {
      return JSON.parse(source);
    } catch (error) {
      throw new Error(
        `${label} JSON is invalid: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };
  const executeDraftAction = (action: () => void): void => {
    try {
      setDraftError(null);
      action();
    } catch (error) {
      setDraftError(error instanceof Error ? error.message : String(error));
    }
  };
  const setStructuredNodes = (
    nodes: readonly JsonRecord[],
    base?: JsonRecord,
  ): void => {
    const definition = definitionFromNodes(
      base ?? record(parseJson('Definition', definitionText)),
      nodes,
    );
    setDraftNodes(nodes);
    setDefinitionText(JSON.stringify(definition, null, 2));
  };
  const addNode = (): void => {
    let suffix = draftNodes.length + 1;
    while (draftNodes.some(({ id }) => id === `node-${suffix}`)) suffix += 1;
    setStructuredNodes([
      ...draftNodes,
      {
        ...defaultNode,
        id: `node-${suffix}`,
        executorId: 'executor:test',
      },
    ]);
  };
  const removeNode = (index: number): void => {
    setStructuredNodes(draftNodes.filter((_, nodeIndex) => nodeIndex !== index));
  };
  const moveNode = (index: number, offset: -1 | 1): void => {
    const target = index + offset;
    if (target < 0 || target >= draftNodes.length) return;
    const next = [...draftNodes];
    [next[index], next[target]] = [next[target]!, next[index]!];
    setStructuredNodes(next);
  };
  const updateNode = (
    index: number,
    field: string,
    value: unknown,
  ): void => {
    const next = draftNodes.map((node, nodeIndex) => nodeIndex === index
      ? {
          ...node,
          [field]: value,
          ...(field === 'type' && value === 'command'
            ? { commandId: node.commandId ?? 'command:test', executorId: undefined }
            : {}),
          ...(field === 'type' && value === 'agent'
            ? { executorId: node.executorId ?? 'executor:test', commandId: undefined }
            : {}),
        }
      : node);
    setStructuredNodes(next);
  };
  const structuredDefinition = (): JsonRecord => definitionFromNodes(
    record(parseJson('Definition', definitionText)),
    draftNodes,
  );
  const runId = typeof run.runId === 'string'
    ? run.runId
    : typeof runDetail.runId === 'string'
      ? runDetail.runId
      : '';
  const revision = editor.revision ?? {};
  const decisionPoint = Object.keys(record(run.decisionPoint)).length > 0
    ? record(run.decisionPoint)
    : record(runDetail.decisionPoint);
  const options = records(decisionPoint.options);
  const summary = record(runDetail.summary);
  const timeline = records(runDetail.timeline);
  const attempts = records(runDetail.attempts);
  const gates = records(runDetail.gates);
  const artifacts = records(runDetail.artifacts);
  const gitDelivery = record(runDetail.gitDelivery);
  return (
    <div className="desktop-shell">
      <header className="hero">
        <p className="eyebrow">Local AI workflow runner</p>
        <h1>my-workflow</h1>
        <p>Freeze the workflow, run it safely, and review every machine fact.</p>
      </header>

      <main className="workspace">
        <section className="panel">
          <div className="section-heading">
            <h2>Workflow</h2>
            <span>{draftNodes.length} structured nodes</span>
          </div>
          <button type="button" onClick={() => executeDraftAction(addNode)}>
            Add node
          </button>
          <ol className="node-list">
            {draftNodes.map((node, index) => (
              <li key={String(node.id ?? index)} className="node-card">
                <span className="node-index">{index + 1}</span>
                <div className="node-configuration">
                  <label>
                    Node ID
                    <input
                      aria-label={`Node ID ${index + 1}`}
                      value={String(node.id ?? '')}
                      onChange={(event) => executeDraftAction(() =>
                        updateNode(index, 'id', event.target.value))}
                    />
                  </label>
                  <label>
                    Node type
                    <select
                      aria-label={`Node type ${index + 1}`}
                      value={String(node.type ?? 'agent')}
                      onChange={(event) => executeDraftAction(() =>
                        updateNode(index, 'type', event.target.value))}
                    >
                      <option value="agent">Agent</option>
                      <option value="command">Command</option>
                    </select>
                  </label>
                  <label>
                    {node.type === 'command' ? 'Command ID' : 'Executor ID'}
                    <input
                      aria-label={`${node.type === 'command' ? 'Command' : 'Executor'} ID ${index + 1}`}
                      value={String(
                        node.type === 'command' ? node.commandId ?? '' : node.executorId ?? '',
                      )}
                      onChange={(event) => executeDraftAction(() =>
                        updateNode(
                          index,
                          node.type === 'command' ? 'commandId' : 'executorId',
                          event.target.value,
                        ))}
                    />
                  </label>
                  <label>
                    Write scope
                    <input
                      aria-label={`Write scope ${index + 1}`}
                      value={(Array.isArray(node.writeScope)
                        ? node.writeScope.map(String)
                        : []).join(', ')}
                      onChange={(event) => executeDraftAction(() =>
                        updateNode(
                          index,
                          'writeScope',
                          event.target.value.split(',')
                            .map((value) => value.trim())
                            .filter(Boolean),
                        ))}
                    />
                  </label>
                  <div className="node-actions">
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => executeDraftAction(() => moveNode(index, -1))}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      disabled={index === draftNodes.length - 1}
                      onClick={() => executeDraftAction(() => moveNode(index, 1))}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => executeDraftAction(() => removeNode(index))}
                    >
                      Remove node
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <label className="definition-editor">
            Definition JSON
            <textarea
              aria-label="Definition JSON"
              rows={10}
              value={definitionText}
              onChange={(event) => {
                const value = event.target.value;
                setDefinitionText(value);
                try {
                  const parsed = record(JSON.parse(value));
                  if (Array.isArray(parsed.nodes)) {
                    setDraftNodes(records(parsed.nodes));
                    setDraftError(null);
                  }
                } catch {
                  // Keep an incomplete advanced JSON edit local until an action
                  // requests validation and can surface a field-level error.
                }
              }}
            />
          </label>
          <div className="button-grid">
            <button onClick={() => executeDraftAction(() => invoke(
              api.validateDefinition,
              {
                schemaVersion: '1',
                definition: structuredDefinition(),
              },
            ))}
            >
              Validate definition
            </button>
            <button onClick={() => executeDraftAction(() => invoke(
              api.createDefinitionRevision,
              {
                schemaVersion: '1',
                idempotencyKey: `desktop:revision:${Date.now()}`,
                definition: structuredDefinition(),
              },
            ))}
            >
              Freeze revision
            </button>
          </div>
          {draftError === null ? null : (
            <p className="field-error" role="alert">{draftError}</p>
          )}
          {Object.entries(editor.fieldErrors ?? {}).map(([path, messages]) => (
            <div className="field-error" key={path}>
              <code>{path}</code>
              {messages.map((message) => <span key={message}>{message}</span>)}
            </div>
          ))}
          <div className="revision-card">
            <h3>Immutable revision</h3>
            <dl>
              <dt>ID</dt><dd>{text(revision.id)}</dd>
              <dt>Hash</dt><dd>{text(revision.contentHash)}</dd>
              <dt>Created</dt><dd>{text(revision.createdAt)}</dd>
            </dl>
          </div>
        </section>

        <section className="panel control-panel">
          <div className="section-heading">
            <h2>Run control</h2>
            <span className="status">{text(run.status ?? summary.status)}</span>
          </div>
          <div className="configuration-grid">
            <label>
              Project ID
              <input
                aria-label="Project ID"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              />
            </label>
            <label>
              Repository realpath
              <input
                aria-label="Repository realpath"
                placeholder="/absolute/path/to/repository"
                value={projectRoot}
                onChange={(event) => setProjectRoot(event.target.value)}
              />
            </label>
            <label>
              Baseline commit
              <input
                aria-label="Baseline commit"
                placeholder="Optional: 40-character Git SHA (defaults to branch HEAD)"
                value={baselineCommit}
                onChange={(event) => setBaselineCommit(event.target.value)}
              />
            </label>
            <label>
              Security policy
              <input
                aria-label="Security policy"
                value={securityPolicyId}
                onChange={(event) => setSecurityPolicyId(event.target.value)}
              />
            </label>
          </div>
          {[
            ['Execution configs', executionConfigsText, setExecutionConfigsText],
            ['Inputs', inputsText, setInputsText],
            ['Context artifacts', contextText, setContextText],
            ['Gate definitions', gateDefinitionsText, setGateDefinitionsText],
          ].map(([label, value, setValue]) => (
            <label className="definition-editor" key={String(label)}>
              {String(label)} JSON
              <textarea
                aria-label={`${String(label)} JSON`}
                rows={String(label) === 'Execution configs' ? 8 : 4}
                value={String(value)}
                onChange={(event) => (
                  setValue as React.Dispatch<React.SetStateAction<string>>
                )(event.target.value)}
              />
            </label>
          ))}
          <div className="button-grid">
            <button onClick={() => executeDraftAction(() => {
              if (
                typeof revision.id !== 'string'
                || typeof revision.contentHash !== 'string'
              ) {
                throw new Error('Freeze a valid definition revision before preparing');
              }
              if (projectRoot.length === 0) {
                throw new Error('Repository realpath is required');
              }
              if (baselineCommit.length !== 0 && baselineCommit.length !== 40) {
                throw new Error(
                  'Baseline commit must be empty (use branch HEAD) or a 40-character Git SHA',
                );
              }
              invoke(api.prepareRun, {
                schemaVersion: '1',
                idempotencyKey: `desktop:prepare:${revision.id}:${baselineCommit.length === 40 ? baselineCommit : `head-${Date.now()}`}`,
                revisionId: revision.id,
                revisionContentHash: revision.contentHash,
                project: {
                  id: projectId,
                  rootRealpath: projectRoot,
                  baselineCommit,
                },
                executionConfigs: parseJson(
                  'Execution configs',
                  executionConfigsText,
                ),
                inputs: parseJson('Inputs', inputsText),
                context: parseJson('Context artifacts', contextText),
                securityPolicyId,
                gateDefinitions: parseJson(
                  'Gate definitions',
                  gateDefinitionsText,
                ),
              });
            })}
            >
              Prepare
            </button>
            <button onClick={() => invoke(api.previewPrompt, {
              runId,
              nodeId: summary.currentNodeId ?? run.currentNodeId ?? 'current',
            })}
            >
              Prompt preview
            </button>
            <button onClick={() => invoke(api.startRun, { runId })}>Start</button>
            <button className="danger" onClick={() => invoke(api.cancelRun, { runId })}>
              Cancel
            </button>
          </div>
          {runError === null ? null : (
            <p className="field-error" role="alert">{runError}</p>
          )}
          {Object.keys(promptPreview).length === 0 ? null : (
            <section data-testid="prompt-preview">
              <p>
                Prompt: {text(promptPreview.mode)}
                {' · HEAD '}{text(promptPreview.currentHead)}
                {' · promptHash '}{text(promptPreview.promptHash)}
                {' · configHash '}{text(promptPreview.configHash)}
              </p>
              <ul>
                {records(promptPreview.sections).map((section, index) => (
                  <li key={`${text(section.name)}:${index}`}>
                    {text(section.name)} · {text(section.source)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {options.map((option) => (
            <button
              key={String(option.id)}
              onClick={() => invoke(api.submitHumanDecision, {
                runId,
                decisionPointId: decisionPoint.id,
                optionId: option.id,
                ...(decisionInput.length === 0 ? {} : { input: decisionInput }),
              })}
            >
              {text(option.label ?? option.id)}
            </button>
          ))}
          {options.length === 0 ? null : (
            <label className="decision-input">
              Optional decision input
              <input
                aria-label="Optional decision input"
                value={decisionInput}
                onChange={(event) => setDecisionInput(event.target.value)}
              />
            </label>
          )}
        </section>

        <section className="panel review-panel">
          <div className="section-heading">
            <h2>Run detail</h2>
            <div className="button-grid">
              <button onClick={() => invoke(api.getRunDetail, { runId })}>
                Refresh detail
              </button>
              <button onClick={() => invoke(api.exportRunMarkdown, {
                runId,
                destination: 'report.md',
              })}
              >
                Export Markdown
              </button>
            </div>
          </div>
          <dl className="summary-grid">
            <dt>Run</dt><dd>{text(runId)}</dd>
            <dt>Status</dt><dd>{text(summary.status)}</dd>
            <dt>Current node</dt><dd>{text(summary.currentNodeId)}</dd>
            <dt>Final HEAD</dt><dd>{text(summary.finalHead)}</dd>
            <dt>Branch</dt><dd>{text(gitDelivery.branch)}</dd>
            <dt>Delivery HEAD</dt><dd>{text(gitDelivery.finalHead)}</dd>
          </dl>
          <div className="timeline">
            {timeline.map((item, index) => (
              <article key={`${String(item.sequence)}-${index}`} className="timeline-item">
                <span className={`source source-${text(item.source)}`}>
                  {text(item.source)}
                </span>
                <strong>{text(item.type)}</strong>
                <div className="trace-links">
                  {(Array.isArray(item.traceRefs) ? item.traceRefs : []).map((trace) => (
                    <a
                      href={String(trace)}
                      data-trace-ref={String(trace)}
                      key={String(trace)}
                    >
                      {String(trace)}
                    </a>
                  ))}
                </div>
              </article>
            ))}
          </div>
          {gates.map((gate, index) => (
            <div className="gate-card" key={`${String(gate.gateId)}-${index}`}>
              <strong>{text(gate.gateId)}</strong>
              <span>{text(gate.status)}</span>
              <span>{text(gate.artifactRefs)}</span>
            </div>
          ))}
          <div className="evidence-grid">
            <section>
              <h3>Attempts</h3>
              {attempts.map((attempt, index) => (
                <div className="evidence-card" key={`${String(attempt.id)}-${index}`}>
                  <strong>{text(attempt.id)}</strong>
                  <span>{text(attempt.status)}</span>
                  <span>{text(attempt.executorId)}</span>
                </div>
              ))}
            </section>
            <section>
              <h3>Artifacts</h3>
              {artifacts.map((artifact, index) => (
                <div className="evidence-card" key={`${String(artifact.id)}-${index}`}>
                  <strong>{text(artifact.id)}</strong>
                  <span>{text(artifact.contentHash)}</span>
                  <span>{text(artifact.relativePath)}</span>
                </div>
              ))}
            </section>
          </div>
          {Object.keys(exportResult).length === 0 ? null : (
            <p data-testid="export-result">
              Exported: {text(record(exportResult.artifact).relativePath)}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
