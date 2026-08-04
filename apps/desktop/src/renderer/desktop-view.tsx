import { useEffect, useState } from 'react';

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

export function createPrepareIdempotencyKey(revisionId: string): string {
  return `desktop:prepare:${revisionId}:${globalThis.crypto.randomUUID()}`;
}

const DESKTOP_DRAFT_STORAGE_KEY = 'my-workflow:desktop-draft:v5';
const requirementInput = '任务：在 h5player-demo 的自动化测试执行页中，在“停止”按钮后添加“重跑失败用例”按钮。必须遵循仓库 AGENT.md、CLAUDE.md 和 packages/auto_test/docs/plan 下的 TDD 规则。Test 角色只修改测试、测试工具和当天执行台账，先提交可复现的 RED 测试，不得修改生产实现或弱化断言。Impl 角色只修改 RunPanel.vue、ExecutionPage.vue 和当天执行台账，不得修改测试。验收契约：1. 单版本和双版本对比模式都在停止按钮后显示重跑按钮；2. 无历史批次、无失败用例、running 或 stopping 时禁用；3. 点击后只重跑当前批次中每个用例最新一次记录仍为 failed 的用例；4. 按原用例顺序串行，每个失败用例一次；5. 重跑追加新的 CaseRunRecord，不覆盖历史记录；6. 重跑成功后该用例不再被下一次一键重跑选中；7. 重跑过程可被停止；8. 保持已有 sticky-failed 批次统计契约。Test 完成前运行定向测试确认新增断言为 RED。Impl 完成后运行 RunPanel、ExecutionPage 定向测试、全部单元测试、type-check 和 build。Impl 如果发现测试与仓库既有契约冲突，必须返回结构化 collaboration_requested 问题单给 Test，不得直接修改测试。每个角色完成后追加 packages/auto_test/docs/plan/ledgers/2026-08-03.md。';

const defaultNodes: readonly JsonRecord[] = [
  {
    id: 'test', type: 'agent', executorId: 'executor:h5player-demo-test',
    inputIds: ['input:h5player-demo-rerun-failed'],
    gateIds: ['gate:h5player-demo-test-red'],
    writeScope: [
      'packages/auto_test/src/components/__tests__/RunPanel.spec.ts',
      'packages/auto_test/src/pages/__tests__/ExecutionPage.spec.ts',
      'packages/auto_test/src/test/**',
      'packages/auto_test/docs/plan/ledgers/2026-08-03.md',
    ],
    failurePolicyId: 'failure:stop', commitPolicyId: 'commit:delivery',
    admissionPolicyId: 'admission:default', decisionPolicyIds: [],
  },
  {
    id: 'impl', type: 'agent', executorId: 'executor:h5player-demo-impl',
    inputIds: ['input:h5player-demo-rerun-failed'], gateIds: [],
    writeScope: [
      'packages/auto_test/src/components/RunPanel.vue',
      'packages/auto_test/src/pages/ExecutionPage.vue',
      'packages/auto_test/docs/plan/ledgers/2026-08-03.md',
    ],
    failurePolicyId: 'failure:stop', commitPolicyId: 'commit:delivery',
    admissionPolicyId: 'admission:default', decisionPolicyIds: [],
  },
];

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

const defaultDefinition = definitionFromNodes({
  collaborationByRequester: {
    impl: {
      requesterNodeId: 'impl', collaboratorNodeId: 'test', maxRounds: 2,
      onLimit: 'wait_for_user',
    },
  },
}, defaultNodes);

const expectedRedTestIds = [
  'RunPanel 重跑失败用例 idle 且无历史批次时禁用',
  'RunPanel 重跑失败用例 批次全部通过、无失败用例时禁用',
  'RunPanel 重跑失败用例 running 状态下禁用',
  'RunPanel 重跑失败用例 stopping 状态下禁用',
  'RunPanel 重跑失败用例 有失败用例时启用；点击后按原用例顺序串行重跑"最新记录仍为 failed"的用例，追加新记录不覆盖历史，重跑成功后不再被下一次一键重跑选中，sticky-failed 聚合状态契约保持不变',
  'RunPanel 重跑失败用例 重跑失败用例过程中点击"停止"：中断队列中尚未开始的用例',
  'RunPanel 重跑失败用例按钮位置 渲染在停止按钮之后',
  'ExecutionPage 重跑失败用例按钮 单版本模式：停止按钮之后渲染重跑失败用例按钮，无历史批次时禁用',
  'ExecutionPage 重跑失败用例按钮 双版本对比模式：共享控制栏在停止按钮之后渲染唯一的重跑失败用例按钮，默认禁用',
  'ExecutionPage 重跑失败用例按钮 fake 模式执行全部通过后，重跑失败用例仍禁用（无失败用例可选）',
];

export const defaultDesktopDraft = {
  definitionText: JSON.stringify(defaultDefinition, null, 2),
  projectId: 'project:h5player-demo-rerun-failed',
  projectRoot: '/Users/techbosch/Documents/work2/h5player-demo',
  baselineCommit: '400528dc01a7f889d44d8df262ef35b63321b1f9',
  securityPolicyId: 'security:default',
  executionConfigsText: JSON.stringify({
    'executor:h5player-demo-test': {
      executorId: 'executor:h5player-demo-test', modelConfigId: 'model:claude-primary',
      writeScope: defaultNodes[0]!.writeScope,
    },
    'executor:h5player-demo-impl': {
      executorId: 'executor:h5player-demo-impl', modelConfigId: 'model:codex-primary',
      writeScope: defaultNodes[1]!.writeScope,
    },
  }, null, 2),
  inputsText: JSON.stringify({
    'input:h5player-demo-rerun-failed': `${requirementInput}\nTest 角色新增的 RED 断言必须恰好形成以下 10 个 Vitest fullName（不得增加其他 RED 断言，也不得改写字符）：\n${expectedRedTestIds.map((id) => `- ${id}`).join('\n')}`,
  }, null, 2),
  contextText: '[]',
  gateDefinitionsText: JSON.stringify({
    'gate:h5player-demo-test-red': {
      schemaVersion: '1',
      id: 'gate:h5player-demo-test-red',
      required: true,
      executable: 'npm',
      args: [
        '--prefix', 'packages/auto_test', 'test', '--',
        '--reporter=json',
        'src/components/__tests__/RunPanel.spec.ts',
        'src/pages/__tests__/ExecutionPage.spec.ts',
      ],
      timeoutMs: 300_000,
      onFailure: 'fail',
      expectation: {
        type: 'dual_baseline',
        clean: { outcome: 'green', failingTestIds: [], allowedSkips: [] },
        wip: {
          outcome: 'red', failingTestIds: expectedRedTestIds, allowedSkips: [],
        },
        forbiddenSkipIds: expectedRedTestIds,
      },
    },
  }, null, 2),
  bootstrapDefinitionsText: JSON.stringify({
    'bootstrap:h5player-demo-auto-test': {
      schemaVersion: '1',
      id: 'bootstrap:h5player-demo-auto-test',
      executable: 'npm',
      args: [
        'ci', '--include=optional', '--cpu=arm64', '--prefix', 'packages/auto_test',
      ],
      cwd: '.',
      timeoutMs: 600_000,
      environmentRefs: ['HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'],
      configHash:
        'sha256:7ca407512cdcf97c070707712fc033e8a5c9f4a30c1489014b65b63704195e3d',
    },
  }, null, 2),
  bootstrapDefinitionId: 'bootstrap:h5player-demo-auto-test',
};

function loadDesktopDraft(): typeof defaultDesktopDraft {
  if (typeof window === 'undefined') return defaultDesktopDraft;
  try {
    const stored = window.localStorage.getItem(DESKTOP_DRAFT_STORAGE_KEY);
    if (stored === null) return defaultDesktopDraft;
    const persisted = record(JSON.parse(stored));
    const draft = {
      ...defaultDesktopDraft,
      ...persisted,
    } as typeof defaultDesktopDraft;
    if (
      draft.projectId !== defaultDesktopDraft.projectId
      || String(persisted.gateDefinitionsText ?? '').trim() !== '{}'
    ) return draft;
    const definition = record(JSON.parse(draft.definitionText));
    const migratedNodes = records(definition.nodes).map((node) =>
      node.id === 'test'
        ? { ...node, gateIds: ['gate:h5player-demo-test-red'] }
        : node);
    return {
      ...draft,
      definitionText: JSON.stringify(
        definitionFromNodes(definition, migratedNodes),
        null,
        2,
      ),
      gateDefinitionsText: defaultDesktopDraft.gateDefinitionsText,
      bootstrapDefinitionsText: defaultDesktopDraft.bootstrapDefinitionsText,
      bootstrapDefinitionId: defaultDesktopDraft.bootstrapDefinitionId,
    };
  } catch {
    return defaultDesktopDraft;
  }
}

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
  const [initialDraft] = useState(loadDesktopDraft);
  const storedDefinition = record(JSON.parse(initialDraft.definitionText));
  const hasProvidedNodes = editor.nodes !== undefined && editor.nodes.length > 0;
  const seedNodes = hasProvidedNodes ? editor.nodes! : records(storedDefinition.nodes);
  const initialDefinition = hasProvidedNodes
    ? definitionFromNodes({}, seedNodes)
    : storedDefinition;
  const [definitionText, setDefinitionText] = useState(
    JSON.stringify(initialDefinition, null, 2),
  );
  const [draftNodes, setDraftNodes] = useState<readonly JsonRecord[]>(seedNodes);
  const [projectId, setProjectId] = useState(initialDraft.projectId);
  const [projectRoot, setProjectRoot] = useState(initialDraft.projectRoot);
  const [baselineCommit, setBaselineCommit] = useState(initialDraft.baselineCommit);
  const [securityPolicyId, setSecurityPolicyId] = useState(initialDraft.securityPolicyId);
  const [executionConfigsText, setExecutionConfigsText] = useState(
    initialDraft.executionConfigsText,
  );
  const [inputsText, setInputsText] = useState(initialDraft.inputsText);
  const [contextText, setContextText] = useState(initialDraft.contextText);
  const [gateDefinitionsText, setGateDefinitionsText] = useState(
    initialDraft.gateDefinitionsText,
  );
  const [bootstrapDefinitionsText, setBootstrapDefinitionsText] = useState(
    initialDraft.bootstrapDefinitionsText,
  );
  const [bootstrapDefinitionId, setBootstrapDefinitionId] = useState(
    initialDraft.bootstrapDefinitionId,
  );
  const [decisionInput, setDecisionInput] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  useEffect(() => {
    window.localStorage.setItem(DESKTOP_DRAFT_STORAGE_KEY, JSON.stringify({
      definitionText, projectId, projectRoot, baselineCommit, securityPolicyId,
      executionConfigsText, inputsText, contextText, gateDefinitionsText,
      bootstrapDefinitionsText, bootstrapDefinitionId,
    }));
  }, [
    definitionText, projectId, projectRoot, baselineCommit, securityPolicyId,
    executionConfigsText, inputsText, contextText, gateDefinitionsText,
    bootstrapDefinitionsText, bootstrapDefinitionId,
  ]);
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
            <label>
              Bootstrap definition
              <input
                aria-label="Bootstrap definition"
                value={bootstrapDefinitionId}
                onChange={(event) => setBootstrapDefinitionId(event.target.value)}
              />
            </label>
          </div>
          {[
            ['Execution configs', executionConfigsText, setExecutionConfigsText],
            ['Inputs', inputsText, setInputsText],
            ['Context artifacts', contextText, setContextText],
            ['Gate definitions', gateDefinitionsText, setGateDefinitionsText],
            [
              'Bootstrap definitions',
              bootstrapDefinitionsText,
              setBootstrapDefinitionsText,
            ],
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
                idempotencyKey: createPrepareIdempotencyKey(revision.id),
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
                bootstrapDefinitions: parseJson(
                  'Bootstrap definitions',
                  bootstrapDefinitionsText,
                ),
                bootstrapDefinitionId,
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
            <dt>Active activation</dt><dd>{text(summary.activeActivationId)}</dd>
            <dt>Worktree</dt><dd>{text(summary.worktreeRealpath)}</dd>
            <dt>Final HEAD</dt><dd>{text(summary.finalHead)}</dd>
            <dt>Branch</dt><dd>{text(summary.branch ?? gitDelivery.branch)}</dd>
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
                  <span>{text(attempt.nodeId)}</span>
                  <span>{text(attempt.executorId)}</span>
                  <span>{text(attempt.errorCode)}</span>
                  <span>{text(attempt.errorMessage)}</span>
                  <span>{attempt.timedOut === true ? 'Timed out' : text(attempt.signal)}</span>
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
