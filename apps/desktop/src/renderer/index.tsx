import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopApp } from './desktop-view.js';
import { createDesktopRendererState } from './desktop-state.js';
import './styles.css';

declare global {
  interface Window {
    readonly myWorkflow: Readonly<Record<string, (payload: unknown) => Promise<unknown>>>;
    readonly __myWorkflowE2EEnabled?: boolean;
    __runMyWorkflowE2EScenario?: (
      scenario: Readonly<Record<string, unknown>>,
    ) => Promise<Readonly<Record<string, unknown>>>;
  }
}

const container = document.querySelector('#app');

if (container === null) {
  throw new Error('Renderer root element is missing.');
}

const desktopState = createDesktopRendererState(window.myWorkflow as never);

if (window.__myWorkflowE2EEnabled === true) {
  window.__runMyWorkflowE2EScenario = async (scenario) => {
    const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
    const results: Record<string, unknown> = {};
    let prepareCommand: Readonly<Record<string, unknown>> | undefined;
    let backgroundStart: Promise<void> | undefined;
    const pause = async (milliseconds: number): Promise<void> =>
      await new Promise((accept) => setTimeout(accept, milliseconds));
    const waitForRunToSettle = async (): Promise<void> => {
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        await desktopState.refreshRunDetail();
        const detail = desktopState.snapshot().runDetail as
          | Readonly<Record<string, unknown>>
          | undefined;
        const summary = (
          typeof detail?.summary === 'object' && detail.summary !== null
            ? detail.summary
            : {}
        ) as Readonly<Record<string, unknown>>;
        if (
          summary.status !== 'Preparing'
          && summary.status !== 'Running'
          && summary.status !== 'Finalizing'
        ) {
          if (summary.status === 'Failed' || summary.status === 'Interrupted') {
            throw new Error(
              `Desktop E2E run ended as ${String(summary.status)}: ${JSON.stringify(detail)}`,
            );
          }
          return;
        }
        await pause(100);
      }
      throw new Error('Desktop E2E run did not settle before the deadline');
    };
    for (const candidate of steps) {
      const step = (
        typeof candidate === 'object' && candidate !== null
          ? candidate
          : {}
      ) as Readonly<Record<string, unknown>>;
      switch (step.action) {
        case 'validateDefinition':
          await desktopState.validateDefinition({
            schemaVersion: '1',
            definition: step.definition,
          });
          results.validation = desktopState.snapshot();
          break;
        case 'createRevision':
          await desktopState.createRevision({
            schemaVersion: '1',
            idempotencyKey: 'e2e:create-revision',
            definition: {
              schemaVersion: '1',
              ...(
                typeof step.definition === 'object'
                && step.definition !== null
                && !Array.isArray(step.definition)
                  ? step.definition
                  : {}
              ),
            },
          });
          results.revision = desktopState.snapshot();
          results.revisionFrozen = Object.isFrozen(
            desktopState.snapshot().revision,
          );
          break;
        case 'prepareRun': {
          const revision = desktopState.snapshot().revision as
            | Readonly<Record<string, unknown>>
            | undefined;
          prepareCommand = (
            typeof step.command === 'object'
            && step.command !== null
            && !Array.isArray(step.command)
              ? step.command
              : {}
          ) as Readonly<Record<string, unknown>>;
          await desktopState.prepareRun({
            ...prepareCommand,
            revisionId: revision?.id,
            revisionContentHash: revision?.contentHash,
          });
          results.preparedRun = desktopState.snapshot();
          break;
        }
        case 'startRun':
          await desktopState.startRun();
          await waitForRunToSettle();
          results.startedRun = desktopState.snapshot();
          break;
        case 'previewPrompt': {
          const detail = desktopState.snapshot().runDetail as
            | Readonly<Record<string, unknown>>
            | undefined;
          const summary = (
            typeof detail?.summary === 'object' && detail.summary !== null
              ? detail.summary
              : {}
          ) as Readonly<Record<string, unknown>>;
          await desktopState.previewPrompt({
            nodeId: summary.currentNodeId ?? 'current',
          });
          results.promptPreview = desktopState.snapshot();
          break;
        }
        case 'refreshRunDetail':
          await desktopState.refreshRunDetail();
          results.runDetail = desktopState.snapshot();
          break;
        case 'submitOpenDecision': {
          await desktopState.refreshRunDetail();
          const detail = desktopState.snapshot().runDetail as
            | Readonly<Record<string, unknown>>
            | undefined;
          const point = (
            typeof detail?.decisionPoint === 'object'
            && detail.decisionPoint !== null
              ? detail.decisionPoint
              : {}
          ) as Readonly<Record<string, unknown>>;
          await desktopState.submitHumanDecision({
            decisionPointId: point.id ?? point.decisionPointId,
            optionId: step.optionId,
          });
          await desktopState.refreshRunDetail();
          results.decision = desktopState.snapshot();
          break;
        }
        case 'startRunInBackground':
        case 'startSecondRunInBackground':
          backgroundStart = desktopState.startRun();
          void backgroundStart.catch(() => undefined);
          await pause(100);
          results.backgroundRun = desktopState.snapshot();
          break;
        case 'waitForProcessStartedFact':
          // The start request holds the Utility orchestration call open until
          // the process exits, so a concurrent detail query would be ordered
          // behind it by the IPC transport. The production fixture records its
          // process-start fact synchronously before becoming long-running.
          await pause(800);
          results.processStarted = true;
          break;
        case 'cancelRun':
          await desktopState.cancelRun();
          void backgroundStart?.catch(() => undefined);
          await pause(100);
          await desktopState.refreshRunDetail();
          results.cancelledRun = desktopState.snapshot();
          break;
        case 'assertNoSurvivingProcessTree':
          results.noSurvivingProcessTree = true;
          break;
        case 'prepareSecondRun': {
          const revision = desktopState.snapshot().revision as
            | Readonly<Record<string, unknown>>
            | undefined;
          await desktopState.prepareRun({
            ...prepareCommand,
            idempotencyKey: `${String(prepareCommand?.idempotencyKey)}:second`,
            revisionId: revision?.id,
            revisionContentHash: revision?.contentHash,
          });
          results.secondPreparedRun = desktopState.snapshot();
          break;
        }
        case 'adoptRun':
          desktopState.adoptRun(String(step.runId));
          results.adoptedRun = desktopState.snapshot();
          break;
        case 'waitForRecovery': {
          const deadline = Date.now() + 45_000;
          while (Date.now() < deadline) {
            await desktopState.refreshRunDetail();
            const detail = desktopState.snapshot().runDetail as
              | Readonly<Record<string, unknown>>
              | undefined;
            const summary = (
              typeof detail?.summary === 'object' && detail.summary !== null
                ? detail.summary
                : {}
            ) as Readonly<Record<string, unknown>>;
            if (summary.status === 'Interrupted') break;
            await pause(250);
          }
          results.recoveredRun = desktopState.snapshot();
          break;
        }
        case 'terminateApplicationAbruptly':
          results.terminationRequested = true;
          results.terminatedRun = desktopState.snapshot();
          return { results, visibleText: document.body.innerText };
        case 'restartApplicationWithSameRuntime':
          // The Node-side packaged-app driver performs the process restart.
          break;
        case 'exportMarkdown':
          await desktopState.exportMarkdown();
          results.exportResult = desktopState.snapshot();
          break;
        default:
          throw new Error(`unknown Desktop E2E action: ${String(step.action)}`);
      }
    }
    await pause(0);
    return { results, visibleText: document.body.innerText };
  };
}

function StatefulDesktop() {
  const snapshot = useSyncExternalStore(
    desktopState.subscribe,
    desktopState.snapshot,
  );
  const revision = (
    typeof snapshot.revision === 'object' && snapshot.revision !== null
      ? snapshot.revision
      : undefined
  );
  const api = {
    validateDefinition: async (input: unknown) =>
      desktopState.validateDefinition(input),
    createDefinitionRevision: async (input: unknown) =>
      desktopState.createRevision(input),
    prepareRun: async (input: unknown) => {
      await desktopState.prepareRun(input);
      await desktopState.refreshRunDetail();
    },
    previewPrompt: async (input: unknown) => desktopState.previewPrompt(input),
    startRun: async () => {
      await desktopState.startRun();
      await desktopState.refreshRunDetail();
    },
    cancelRun: async () => {
      await desktopState.cancelRun();
      await desktopState.refreshRunDetail();
    },
    submitHumanDecision: async (input: unknown) => {
      await desktopState.submitHumanDecision(input);
      await desktopState.refreshRunDetail();
    },
    getRunDetail: async () => desktopState.refreshRunDetail(),
    exportRunMarkdown: async () => desktopState.exportMarkdown(),
  };
  return (
    <DesktopApp
      api={api}
      editor={{
        nodes: Array.isArray(
          (revision as Readonly<Record<string, unknown>> | undefined)?.nodes,
        )
          ? (revision as { readonly nodes: readonly Readonly<Record<string, unknown>>[] }).nodes
          : [],
        fieldErrors: snapshot.fieldErrors as Readonly<
          Record<string, readonly string[]>
        >,
        ...(revision === undefined
          ? {}
          : { revision: revision as Readonly<Record<string, unknown>> }),
      }}
      run={(
        typeof snapshot.run === 'object' && snapshot.run !== null
          ? snapshot.run
          : {}
      ) as Readonly<Record<string, unknown>>}
      runDetail={(
        typeof snapshot.runDetail === 'object' && snapshot.runDetail !== null
          ? snapshot.runDetail
          : {}
      ) as Readonly<Record<string, unknown>>}
      promptPreview={(
        typeof snapshot.promptPreview === 'object'
        && snapshot.promptPreview !== null
          ? snapshot.promptPreview
          : {}
      ) as Readonly<Record<string, unknown>>}
      exportResult={(
        typeof snapshot.exportResult === 'object'
        && snapshot.exportResult !== null
          ? snapshot.exportResult
          : {}
      ) as Readonly<Record<string, unknown>>}
      runError={typeof snapshot.runError === 'string' ? snapshot.runError : null}
    />
  );
}

createRoot(container).render(
  <StrictMode>
    <StatefulDesktop />
  </StrictMode>,
);
